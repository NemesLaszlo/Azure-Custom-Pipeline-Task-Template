import fs = require('fs');
import path = require('path');
import { ApiClient } from './apiClient';

/** Shape of the response returned by the upload initialisation endpoint. */
export interface UploadInitResponse {
    fileId: string;
}

/**
 * Uploads a file in fixed-size chunks:
 *   1. GET  /api/file-upload/initialize            -> { fileId }
 *   2. POST /api/file-upload/{fileId}/append        (one call per chunk, raw bytes)
 *
 * Every chunk is streamed from the disk, so its size does not matter for the memory.
 * Returns the server-side file id so the caller can reference the upload.
 */
export async function uploadFileInChunks(client: ApiClient, filePath: string, chunkSizeBytes: number): Promise<string> {
    if (!fs.existsSync(filePath)) {
        throw new Error(`File not found: ${filePath}`);
    }
    const stats = fs.statSync(filePath);
    if (!stats.isFile()) {
        throw new Error(`Path is not a file: ${filePath}`);
    }
    if (stats.size === 0) {
        throw new Error(`File is empty: ${filePath}`);
    }

    console.log(`Starting file upload of ${path.basename(filePath)} from: ${filePath}.`);
    const init = await client.get<UploadInitResponse>('/api/file-upload/initialize');
    if (!init?.fileId) {
        throw new Error('Upload initialisation did not return a file id.');
    }

    const chunkCount = Math.ceil(stats.size / chunkSizeBytes);
    console.log(`Uploading ${stats.size} bytes in ${chunkCount} chunks. File id: ${init.fileId}`);

    for (let index = 0; index < chunkCount; index++) {
        const start = index * chunkSizeBytes;
        const length = Math.min(chunkSizeBytes, stats.size - start);
        const end = start + length - 1; // inclusive

        console.log(`Uploading chunk ${index + 1} of ${chunkCount}: Start=${start}, End=${end}, Length=${length}`);
        await client.sendBinary(
            `/api/file-upload/${encodeURIComponent(init.fileId)}/append`,
            fs.createReadStream(filePath, { start, end }),
            length,
        );
    }

    console.log(`File upload complete for ${filePath}`);
    return init.fileId;
}
