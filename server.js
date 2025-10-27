const express = require('express');
const multer = require('multer');
const fs = require('fs-extra');
const path = require('path');
const crypto = require('crypto');
const cors = require('cors');

const app = express();
const PORT = process.env.PORT || 3000;

// Configuration
const UPLOAD_DIR = '/app/uploads';
const TEMP_DIR = '/app/temp';
const MAX_FILE_SIZE = 10 * 1024 * 1024 * 1024; // 10GB
const CHUNK_SIZE = 1024 * 1024; // 1MB chunks

// Ensure directories exist
fs.ensureDirSync(UPLOAD_DIR);
fs.ensureDirSync(TEMP_DIR);

// Middleware
app.use(cors());
app.use(express.json());
app.use(express.static('public'));

// Configure multer for handling file uploads
const storage = multer.diskStorage({
  destination: (req, file, cb) => {
    cb(null, TEMP_DIR);
  },
  filename: (req, file, cb) => {
    const uploadId = req.body.uploadId || crypto.randomUUID();
    cb(null, `${uploadId}_${file.originalname}`);
  }
});

const upload = multer({
  storage: storage,
  limits: {
    fileSize: MAX_FILE_SIZE
  }
});

// Store upload sessions
const uploadSessions = new Map();

// Generate unique upload ID
app.post('/api/upload/init', async (req, res) => {
  try {
    const { filename, fileSize, chunkSize = CHUNK_SIZE } = req.body;
    
    if (!filename || !fileSize) {
      return res.status(400).json({ error: 'Filename and fileSize are required' });
    }

    if (fileSize > MAX_FILE_SIZE) {
      return res.status(400).json({ error: `File size exceeds maximum limit of ${MAX_FILE_SIZE / (1024 * 1024 * 1024)}GB` });
    }

    const uploadId = crypto.randomUUID();
    const tempPath = path.join(TEMP_DIR, `${uploadId}_${filename}`);
    
    const session = {
      uploadId,
      filename,
      fileSize,
      chunkSize,
      tempPath,
      finalPath: path.join(UPLOAD_DIR, filename),
      uploadedBytes: 0,
      chunks: [],
      startTime: Date.now(),
      lastActivity: Date.now()
    };

    // Check if partial file exists (resume scenario)
    if (await fs.pathExists(tempPath)) {
      const stats = await fs.stat(tempPath);
      session.uploadedBytes = stats.size;
    }

    uploadSessions.set(uploadId, session);

    res.json({
      uploadId,
      uploadedBytes: session.uploadedBytes,
      chunkSize
    });
  } catch (error) {
    console.error('Error initializing upload:', error);
    res.status(500).json({ error: 'Failed to initialize upload' });
  }
});

// Upload chunk
app.post('/api/upload/chunk', upload.single('chunk'), async (req, res) => {
  try {
    const { uploadId, chunkIndex, chunkSize } = req.body;
    const session = uploadSessions.get(uploadId);

    if (!session) {
      return res.status(404).json({ error: 'Upload session not found' });
    }

    if (!req.file) {
      return res.status(400).json({ error: 'No chunk data received' });
    }

    // Append chunk to temp file
    const chunkData = await fs.readFile(req.file.path);
    await fs.appendFile(session.tempPath, chunkData);
    
    // Clean up temp chunk file
    await fs.remove(req.file.path);

    // Update session
    session.uploadedBytes += chunkData.length;
    session.lastActivity = Date.now();
    session.chunks.push({
      index: parseInt(chunkIndex),
      size: chunkData.length,
      timestamp: Date.now()
    });

    const progress = (session.uploadedBytes / session.fileSize) * 100;
    const elapsed = (Date.now() - session.startTime) / 1000;
    const speed = session.uploadedBytes / elapsed; // bytes per second

    res.json({
      uploadedBytes: session.uploadedBytes,
      progress: Math.round(progress * 100) / 100,
      speed: Math.round(speed),
      isComplete: session.uploadedBytes >= session.fileSize
    });

    // If upload is complete, move file to final location
    if (session.uploadedBytes >= session.fileSize) {
      await fs.move(session.tempPath, session.finalPath);
      console.log(`Upload completed: ${session.filename} (${session.fileSize} bytes)`);
    }

  } catch (error) {
    console.error('Error uploading chunk:', error);
    res.status(500).json({ error: 'Failed to upload chunk' });
  }
});

// Get upload status
app.get('/api/upload/status/:uploadId', (req, res) => {
  const { uploadId } = req.params;
  const session = uploadSessions.get(uploadId);

  if (!session) {
    return res.status(404).json({ error: 'Upload session not found' });
  }

  const progress = (session.uploadedBytes / session.fileSize) * 100;
  const elapsed = (Date.now() - session.startTime) / 1000;
  const speed = session.uploadedBytes / elapsed;

  res.json({
    uploadId: session.uploadId,
    filename: session.filename,
    fileSize: session.fileSize,
    uploadedBytes: session.uploadedBytes,
    progress: Math.round(progress * 100) / 100,
    speed: Math.round(speed),
    isComplete: session.uploadedBytes >= session.fileSize,
    chunksReceived: session.chunks.length
  });
});

// Resume upload - get the current state
app.get('/api/upload/resume/:uploadId', async (req, res) => {
  const { uploadId } = req.params;
  const session = uploadSessions.get(uploadId);

  if (!session) {
    return res.status(404).json({ error: 'Upload session not found' });
  }

  // Check actual file size on disk
  let actualUploadedBytes = 0;
  if (await fs.pathExists(session.tempPath)) {
    const stats = await fs.stat(session.tempPath);
    actualUploadedBytes = stats.size;
    session.uploadedBytes = actualUploadedBytes;
  }

  res.json({
    uploadId: session.uploadId,
    filename: session.filename,
    fileSize: session.fileSize,
    uploadedBytes: actualUploadedBytes,
    nextChunkIndex: Math.floor(actualUploadedBytes / session.chunkSize)
  });
});

// List uploaded files
app.get('/api/files', async (req, res) => {
  try {
    const files = await fs.readdir(UPLOAD_DIR);
    const fileList = [];

    for (const filename of files) {
      const filePath = path.join(UPLOAD_DIR, filename);
      const stats = await fs.stat(filePath);
      fileList.push({
        filename,
        size: stats.size,
        uploadDate: stats.mtime
      });
    }

    res.json(fileList);
  } catch (error) {
    console.error('Error listing files:', error);
    res.status(500).json({ error: 'Failed to list files' });
  }
});

// Download file
app.get('/api/download/:filename', (req, res) => {
  const { filename } = req.params;
  const filePath = path.join(UPLOAD_DIR, filename);
  
  if (!fs.existsSync(filePath)) {
    return res.status(404).json({ error: 'File not found' });
  }

  res.download(filePath);
});

// Clean up old sessions (every 1 hour)
setInterval(() => {
  const now = Date.now();
  const maxAge = 60 * 60 * 1000; // 1 hour

  for (const [uploadId, session] of uploadSessions.entries()) {
    if (now - session.lastActivity > maxAge) {
      // Clean up temp file if exists
      fs.remove(session.tempPath).catch(console.error);
      uploadSessions.delete(uploadId);
      console.log(`Cleaned up expired session: ${uploadId}`);
    }
  }
}, 60 * 60 * 1000); // Run every hour

// Configure express for long timeouts
app.use((req, res, next) => {
  // Set long timeout for upload requests (1 hour)
  req.setTimeout(60 * 60 * 1000);
  res.setTimeout(60 * 60 * 1000);
  next();
});

app.listen(PORT, '0.0.0.0', () => {
  console.log(`Upload server running on port ${PORT}`);
  console.log(`Upload directory: ${UPLOAD_DIR}`);
  console.log(`Maximum file size: ${MAX_FILE_SIZE / (1024 * 1024 * 1024)}GB`);
});