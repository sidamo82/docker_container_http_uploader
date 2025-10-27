class ResumableUploader {
    constructor() {
        this.currentFile = null;
        this.uploadId = null;
        this.uploadedBytes = 0;
        this.totalBytes = 0;
        this.chunkSize = 1024 * 1024; // 1MB
        this.isUploading = false;
        this.isPaused = false;
        this.startTime = null;
        this.speedSamples = [];
        this.maxSpeedSamples = 10;

        this.initializeElements();
        this.attachEventListeners();
        this.loadUploadedFiles();
    }

    initializeElements() {
        this.fileInput = document.getElementById('fileInput');
        this.fileInputDisplay = document.getElementById('fileInputDisplay');
        this.fileInfo = document.getElementById('fileInfo');
        this.fileName = document.getElementById('fileName');
        this.fileSize = document.getElementById('fileSize');
        this.uploadBtn = document.getElementById('uploadBtn');
        this.pauseBtn = document.getElementById('pauseBtn');
        this.resumeBtn = document.getElementById('resumeBtn');
        this.cancelBtn = document.getElementById('cancelBtn');
        this.progressSection = document.getElementById('progressSection');
        this.progressBar = document.getElementById('progressBar');
        this.progressPercent = document.getElementById('progressPercent');
        this.uploadSpeed = document.getElementById('uploadSpeed');
        this.uploadedSize = document.getElementById('uploadedSize');
        this.remainingTime = document.getElementById('remainingTime');
        this.alerts = document.getElementById('alerts');
        this.filesList = document.getElementById('filesList');
    }

    attachEventListeners() {
        this.fileInput.addEventListener('change', (e) => this.handleFileSelect(e));
        this.fileInputDisplay.addEventListener('dragover', (e) => this.handleDragOver(e));
        this.fileInputDisplay.addEventListener('dragleave', (e) => this.handleDragLeave(e));
        this.fileInputDisplay.addEventListener('drop', (e) => this.handleDrop(e));
        
        this.uploadBtn.addEventListener('click', () => this.startUpload());
        this.pauseBtn.addEventListener('click', () => this.pauseUpload());
        this.resumeBtn.addEventListener('click', () => this.resumeUpload());
        this.cancelBtn.addEventListener('click', () => this.cancelUpload());
    }

    handleFileSelect(event) {
        const file = event.target.files[0];
        if (file) {
            this.selectFile(file);
        }
    }

    handleDragOver(event) {
        event.preventDefault();
        this.fileInputDisplay.classList.add('dragover');
    }

    handleDragLeave(event) {
        event.preventDefault();
        this.fileInputDisplay.classList.remove('dragover');
    }

    handleDrop(event) {
        event.preventDefault();
        this.fileInputDisplay.classList.remove('dragover');
        
        const files = event.dataTransfer.files;
        if (files.length > 0) {
            this.selectFile(files[0]);
        }
    }

    selectFile(file) {
        const maxSize = 10 * 1024 * 1024 * 1024; // 10GB
        
        if (file.size > maxSize) {
            this.showAlert('File size exceeds the maximum limit of 10GB', 'error');
            return;
        }

        this.currentFile = file;
        this.totalBytes = file.size;
        this.uploadedBytes = 0;

        this.fileName.textContent = file.name;
        this.fileSize.textContent = this.formatBytes(file.size);
        this.fileInfo.style.display = 'block';
        this.uploadBtn.disabled = false;

        this.resetProgress();
    }

    async startUpload() {
        if (!this.currentFile) return;

        try {
            this.isUploading = true;
            this.isPaused = false;
            this.startTime = Date.now();
            this.speedSamples = [];

            this.updateButtonStates();
            this.progressSection.style.display = 'block';

            // Initialize upload session
            const initResponse = await fetch('/api/upload/init', {
                method: 'POST',
                headers: {
                    'Content-Type': 'application/json'
                },
                body: JSON.stringify({
                    filename: this.currentFile.name,
                    fileSize: this.currentFile.size,
                    chunkSize: this.chunkSize
                })
            });

            if (!initResponse.ok) {
                throw new Error('Failed to initialize upload');
            }

            const initData = await initResponse.json();
            this.uploadId = initData.uploadId;
            this.uploadedBytes = initData.uploadedBytes || 0;

            if (this.uploadedBytes > 0) {
                this.showAlert(`Resuming upload from ${this.formatBytes(this.uploadedBytes)}`, 'info');
            }

            await this.uploadChunks();

        } catch (error) {
            console.error('Upload error:', error);
            this.showAlert(`Upload failed: ${error.message}`, 'error');
            this.resetUpload();
        }
    }

    async uploadChunks() {
        const totalChunks = Math.ceil(this.totalBytes / this.chunkSize);
        let currentChunk = Math.floor(this.uploadedBytes / this.chunkSize);

        while (currentChunk < totalChunks && this.isUploading && !this.isPaused) {
            const start = currentChunk * this.chunkSize;
            const end = Math.min(start + this.chunkSize, this.totalBytes);
            const chunk = this.currentFile.slice(start, end);

            const chunkStartTime = Date.now();

            const formData = new FormData();
            formData.append('chunk', chunk);
            formData.append('uploadId', this.uploadId);
            formData.append('chunkIndex', currentChunk);
            formData.append('chunkSize', chunk.size);

            try {
                const response = await fetch('/api/upload/chunk', {
                    method: 'POST',
                    body: formData
                });

                if (!response.ok) {
                    throw new Error(`HTTP ${response.status}: ${response.statusText}`);
                }

                const result = await response.json();
                
                // Calculate speed for this chunk
                const chunkTime = (Date.now() - chunkStartTime) / 1000;
                const chunkSpeed = chunk.size / chunkTime;
                this.updateSpeedSample(chunkSpeed);

                this.uploadedBytes = result.uploadedBytes;
                this.updateProgress(result);

                if (result.isComplete) {
                    this.completeUpload();
                    return;
                }

                currentChunk++;

            } catch (error) {
                console.error('Chunk upload error:', error);
                this.showAlert(`Upload error: ${error.message}`, 'error');
                this.pauseUpload();
                return;
            }
        }
    }

    pauseUpload() {
        this.isPaused = true;
        this.isUploading = false;
        this.updateButtonStates();
        this.showAlert('Upload paused', 'info');
    }

    resumeUpload() {
        if (this.uploadId) {
            this.isPaused = false;
            this.startTime = Date.now() - (this.uploadedBytes / this.getAverageSpeed() * 1000);
            this.uploadChunks();
            this.updateButtonStates();
            this.showAlert('Upload resumed', 'info');
        }
    }

    cancelUpload() {
        this.isUploading = false;
        this.isPaused = false;
        this.resetUpload();
        this.showAlert('Upload cancelled', 'info');
    }

    completeUpload() {
        this.isUploading = false;
        this.isPaused = false;
        this.updateButtonStates();
        this.showAlert(`Upload completed: ${this.currentFile.name}`, 'success');
        this.loadUploadedFiles();
        this.resetUpload();
    }

    resetUpload() {
        this.currentFile = null;
        this.uploadId = null;
        this.uploadedBytes = 0;
        this.totalBytes = 0;
        this.fileInput.value = '';
        this.fileInfo.style.display = 'none';
        this.progressSection.style.display = 'none';
        this.updateButtonStates();
        this.resetProgress();
    }

    resetProgress() {
        this.progressBar.style.width = '0%';
        this.progressPercent.textContent = '0%';
        this.uploadSpeed.textContent = '0 MB/s';
        this.uploadedSize.textContent = '0 MB';
        this.remainingTime.textContent = '--';
    }

    updateProgress(result) {
        const progress = result.progress;
        const speed = this.getAverageSpeed();
        const remainingBytes = this.totalBytes - this.uploadedBytes;
        const remainingTime = speed > 0 ? remainingBytes / speed : 0;

        this.progressBar.style.width = `${progress}%`;
        this.progressPercent.textContent = `${progress}%`;
        this.uploadSpeed.textContent = this.formatSpeed(speed);
        this.uploadedSize.textContent = this.formatBytes(this.uploadedBytes);
        this.remainingTime.textContent = this.formatTime(remainingTime);
    }

    updateSpeedSample(speed) {
        this.speedSamples.push(speed);
        if (this.speedSamples.length > this.maxSpeedSamples) {
            this.speedSamples.shift();
        }
    }

    getAverageSpeed() {
        if (this.speedSamples.length === 0) return 0;
        const sum = this.speedSamples.reduce((a, b) => a + b, 0);
        return sum / this.speedSamples.length;
    }

    updateButtonStates() {
        this.uploadBtn.disabled = !this.currentFile || this.isUploading;
        this.pauseBtn.disabled = !this.isUploading;
        this.resumeBtn.disabled = !this.isPaused || !this.uploadId;
        this.cancelBtn.disabled = !this.isUploading && !this.isPaused;
    }

    async loadUploadedFiles() {
        try {
            const response = await fetch('/api/files');
            const files = await response.json();

            if (files.length === 0) {
                this.filesList.innerHTML = `
                    <div class="file-item">
                        <div class="file-details">
                            <small>No files uploaded yet</small>
                        </div>
                    </div>
                `;
                return;
            }

            this.filesList.innerHTML = files.map(file => `
                <div class="file-item">
                    <div class="file-details">
                        <h4>${file.filename}</h4>
                        <small>${this.formatBytes(file.size)} • ${new Date(file.uploadDate).toLocaleString()}</small>
                    </div>
                    <a href="/api/download/${encodeURIComponent(file.filename)}" class="btn btn-secondary" style="text-decoration: none;">
                        💾 Download
                    </a>
                </div>
            `).join('');

        } catch (error) {
            console.error('Error loading files:', error);
        }
    }

    showAlert(message, type = 'info') {
        const alertDiv = document.createElement('div');
        alertDiv.className = `alert alert-${type}`;
        alertDiv.textContent = message;
        
        this.alerts.appendChild(alertDiv);
        
        setTimeout(() => {
            alertDiv.remove();
        }, 5000);
    }

    formatBytes(bytes) {
        if (bytes === 0) return '0 Bytes';
        const k = 1024;
        const sizes = ['Bytes', 'KB', 'MB', 'GB', 'TB'];
        const i = Math.floor(Math.log(bytes) / Math.log(k));
        return parseFloat((bytes / Math.pow(k, i)).toFixed(2)) + ' ' + sizes[i];
    }

    formatSpeed(bytesPerSecond) {
        return this.formatBytes(bytesPerSecond) + '/s';
    }

    formatTime(seconds) {
        if (seconds === 0 || !isFinite(seconds)) return '--';
        
        const hours = Math.floor(seconds / 3600);
        const minutes = Math.floor((seconds % 3600) / 60);
        const secs = Math.floor(seconds % 60);
        
        if (hours > 0) {
            return `${hours}h ${minutes}m ${secs}s`;
        } else if (minutes > 0) {
            return `${minutes}m ${secs}s`;
        } else {
            return `${secs}s`;
        }
    }
}

// Initialize the uploader when the page loads
document.addEventListener('DOMContentLoaded', () => {
    new ResumableUploader();
});