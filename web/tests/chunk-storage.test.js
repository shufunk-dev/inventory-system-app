import test from 'node:test';
import assert from 'node:assert/strict';
import fsp from 'fs/promises';
import fs from 'fs';
import path from 'path';
import os from 'os';
import { saveChunk, consumeAssembledUpload } from '../lib/chunkStorage.js';

test('Chunked Upload - Save, Assemble, Consume, and Path Validation', async () => {
  const tempRoot = await fsp.mkdtemp(path.join(os.tmpdir(), 'inv-chunk-test-'));

  try {
    const uploadId = 'up_test_12345678';
    const part0 = Buffer.from('HELLO_');
    const part1 = Buffer.from('SITEGROUND_');
    const part2 = Buffer.from('WORLD!');

    const r0 = await saveChunk({ uploadId, chunkIndex: 0, totalChunks: 3, buffer: part0, dataPath: tempRoot });
    assert.equal(r0.ready, false);

    const r1 = await saveChunk({ uploadId, chunkIndex: 1, totalChunks: 3, buffer: part1, dataPath: tempRoot });
    assert.equal(r1.ready, false);

    const r2 = await saveChunk({ uploadId, chunkIndex: 2, totalChunks: 3, buffer: part2, dataPath: tempRoot });
    assert.equal(r2.ready, true);
    assert.equal(fs.existsSync(r2.assembledPath), true);

    const assembled = await consumeAssembledUpload(uploadId, tempRoot);
    assert.equal(assembled.toString(), 'HELLO_SITEGROUND_WORLD!');
    assert.equal(fs.existsSync(r2.assembledPath), false, 'Consumed temp file must be deleted');

    // Reject path traversal uploadId
    await assert.rejects(() =>
      saveChunk({ uploadId: '../evil', chunkIndex: 0, totalChunks: 1, buffer: part0, dataPath: tempRoot })
    );
  } finally {
    await fsp.rm(tempRoot, { recursive: true, force: true }).catch(() => {});
  }
});
