export const CHUNK_THRESHOLD_BYTES = 15 * 1024 * 1024; // 15 MB
export const CHUNK_SIZE_BYTES = 5 * 1024 * 1024; // 5 MB per request

/**
 * Splits a large File into 5 MB chunks and uploads them sequentially to /api/upload/chunk.
 * Returns the assembled uploadId.
 */
export async function uploadFileInChunks(file, onProgress) {
  const totalChunks = Math.max(1, Math.ceil(file.size / CHUNK_SIZE_BYTES));
  const uploadId = `up_${Date.now()}_${Math.random().toString(36).slice(2, 10)}`;

  for (let i = 0; i < totalChunks; i++) {
    const start = i * CHUNK_SIZE_BYTES;
    const end = Math.min(file.size, start + CHUNK_SIZE_BYTES);
    const slice = file.slice(start, end);

    const formData = new FormData();
    formData.append('uploadId', uploadId);
    formData.append('chunkIndex', String(i));
    formData.append('totalChunks', String(totalChunks));
    formData.append('chunk', slice, file.name);

    const res = await fetch('/api/upload/chunk', {
      method: 'POST',
      body: formData
    });

    if (!res.ok) {
      let msg = `Chunk ${i + 1}/${totalChunks} failed (HTTP ${res.status})`;
      try {
        const errData = await res.json();
        if (errData?.error) msg = errData.error;
      } catch (e) {}
      throw new Error(msg);
    }

    if (typeof onProgress === 'function') {
      const pct = Math.round(((i + 1) / totalChunks) * 100);
      onProgress(pct, i + 1, totalChunks);
    }
  }

  return uploadId;
}
