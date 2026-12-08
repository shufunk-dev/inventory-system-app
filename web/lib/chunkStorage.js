import fs from 'fs';
import fsp from 'fs/promises';
import path from 'path';
import { getDataPath } from './db.js';

const SAFE_ID_REGEX = /^[a-zA-Z0-9_-]{8,64}$/;

export function validateUploadId(uploadId) {
  if (!uploadId || typeof uploadId !== 'string' || !SAFE_ID_REGEX.test(uploadId)) {
    throw new Error('Invalid uploadId.');
  }
  return uploadId;
}

export function getChunkRootDir(dataPath = getDataPath()) {
  return path.resolve(dataPath, 'scratch', 'chunks');
}

export function getAssembledFilePath(uploadId, dataPath = getDataPath()) {
  validateUploadId(uploadId);
  return path.resolve(getChunkRootDir(dataPath), `${uploadId}.zip`);
}

/**
 * Stores a single chunk and assembles the final file once the last chunk arrives.
 */
export async function saveChunk({
  uploadId,
  chunkIndex,
  totalChunks,
  buffer,
  dataPath = getDataPath()
}) {
  validateUploadId(uploadId);
  const idx = parseInt(chunkIndex, 10);
  const total = parseInt(totalChunks, 10);

  if (!Number.isInteger(idx) || idx < 0 || !Number.isInteger(total) || total < 1 || idx >= total) {
    throw new Error('Invalid chunkIndex or totalChunks.');
  }

  const chunkRoot = getChunkRootDir(dataPath);
  const partsDir = path.join(chunkRoot, uploadId);
  await fsp.mkdir(partsDir, { recursive: true });

  const partPath = path.join(partsDir, `part_${idx}`);
  await fsp.writeFile(partPath, buffer);

  if (idx < total - 1) {
    return { ready: false, uploadId, chunkIndex: idx };
  }

  // Verify all parts exist and concatenate sequentially using streams
  const assembledPath = getAssembledFilePath(uploadId, dataPath);
  const writeStream = fs.createWriteStream(assembledPath);

  try {
    for (let i = 0; i < total; i++) {
      const p = path.join(partsDir, `part_${i}`);
      if (!fs.existsSync(p)) {
        throw new Error(`Missing chunk part_${i}`);
      }
      await new Promise((resolve, reject) => {
        const rs = fs.createReadStream(p);
        rs.on('error', reject);
        rs.on('end', resolve);
        rs.pipe(writeStream, { end: false });
      });
    }
    await new Promise((resolve, reject) => {
      writeStream.on('error', reject);
      writeStream.end(resolve);
    });
  } catch (err) {
    writeStream.destroy();
    await fsp.unlink(assembledPath).catch(() => {});
    throw err;
  } finally {
    await fsp.rm(partsDir, { recursive: true, force: true }).catch(() => {});
  }

  return { ready: true, uploadId, assembledPath };
}

/**
 * Reads an assembled upload into a Buffer and deletes the temporary file.
 */
export async function consumeAssembledUpload(uploadId, dataPath = getDataPath()) {
  const assembledPath = getAssembledFilePath(uploadId, dataPath);
  if (!fs.existsSync(assembledPath)) {
    throw new Error('Assembled upload file not found or expired.');
  }
  try {
    return await fsp.readFile(assembledPath);
  } finally {
    await fsp.unlink(assembledPath).catch(() => {});
  }
}
