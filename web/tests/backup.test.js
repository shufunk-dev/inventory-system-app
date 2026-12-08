import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'fs';
import fsp from 'fs/promises';
import path from 'path';
import os from 'os';
import Database from 'better-sqlite3';
import { getBackupStats, createBackupZipStream, restoreFromBackupZip } from '../lib/backup.js';
import { closeLocalConnections } from '../lib/db.js';

function streamToBuffer(stream) {
  return new Promise((resolve, reject) => {
    const chunks = [];
    stream.on('data', chunk => chunks.push(chunk));
    stream.on('end', () => resolve(Buffer.concat(chunks)));
    stream.on('error', reject);
  });
}

test('Full System Backup & Restore - Local Snapshot, Streaming ZIP, and Migration', async () => {
  const prevDataPath = process.env.USER_DATA_PATH;
  const srcDir = await fsp.mkdtemp(path.join(os.tmpdir(), 'inv-bak-src-'));
  const destDir = await fsp.mkdtemp(path.join(os.tmpdir(), 'inv-bak-dest-'));

  try {
    process.env.USER_DATA_PATH = srcDir;
    closeLocalConnections();

    // 1. Seed source master DB + custom store DB + uploads
    const masterDb = new Database(path.join(srcDir, 'inventory.db'));
    masterDb.exec(`
      CREATE TABLE IF NOT EXISTS users (id TEXT PRIMARY KEY, email TEXT UNIQUE, isRoot INTEGER DEFAULT 0);
      CREATE TABLE IF NOT EXISTS store_profiles (id TEXT PRIMARY KEY, name TEXT UNIQUE, boothNumber TEXT, createdAt INTEGER);
      CREATE TABLE IF NOT EXISTS system_settings (key TEXT PRIMARY KEY, value TEXT);
      INSERT INTO users (id, email, isRoot) VALUES ('u1', 'owner@shop.com', 1);
      INSERT INTO store_profiles (id, name, boothNumber, createdAt) VALUES ('custom-books', 'Rare Books', '001', 1000);
      INSERT INTO system_settings (key, value) VALUES ('mall_name', 'Grand Collector Mall');
    `);
    masterDb.close();

    const storeDb = new Database(path.join(srcDir, 'store_custom-books.sqlite'));
    storeDb.exec(`
      CREATE TABLE IF NOT EXISTS items (id TEXT PRIMARY KEY, userId TEXT NOT NULL, name TEXT, retailPrice REAL, imagePath TEXT);
      INSERT INTO items (id, userId, name, retailPrice, imagePath) VALUES ('b1', 'u1', 'Dune 1st Edition', 120.00, '/api/file/dune.jpg');
    `);
    storeDb.close();

    await fsp.mkdir(path.join(srcDir, 'uploads'), { recursive: true });
    await fsp.writeFile(path.join(srcDir, 'uploads', 'dune.jpg'), Buffer.from('FAKE_JPEG_DATA_12345'));
    await fsp.writeFile(path.join(srcDir, 'uploads', 'store_logo_1.png'), Buffer.from('FAKE_PNG_LOGO'));

    // 2. Check stats
    const stats = await getBackupStats({ dataPath: srcDir });
    assert.equal(stats.databaseCount, 2);
    assert.equal(stats.photoCount, 2);

    // 3. Export streaming ZIP
    const { stream, manifest } = await createBackupZipStream({ dataPath: srcDir });
    assert.equal(manifest.databases.length, 2);
    assert.equal(manifest.photoCount, 2);

    const zipBuffer = await streamToBuffer(stream);
    assert.ok(zipBuffer.length > 100);

    // 4. Restore onto clean destination directory (simulating new cloud server)
    process.env.USER_DATA_PATH = destDir;
    closeLocalConnections();

    const restoreResult = await restoreFromBackupZip(zipBuffer, { dataPath: destDir });
    assert.equal(restoreResult.success, true);
    assert.equal(restoreResult.restoredDatabases.length, 2);
    assert.equal(restoreResult.restoredPhotos, 2);

    // 5. Verify restored databases & photos on destination
    const restoredMaster = new Database(path.join(destDir, 'inventory.db'));
    const settingRow = restoredMaster.prepare("SELECT value FROM system_settings WHERE key = 'mall_name'").get();
    assert.equal(settingRow.value, 'Grand Collector Mall');
    restoredMaster.close();

    const restoredStore = new Database(path.join(destDir, 'store_custom-books.sqlite'));
    const bookRow = restoredStore.prepare('SELECT name, retailPrice FROM items WHERE id = ?').get('b1');
    assert.equal(bookRow.name, 'Dune 1st Edition');
    assert.equal(bookRow.retailPrice, 120.00);
    restoredStore.close();

    const restoredPhoto = await fsp.readFile(path.join(destDir, 'uploads', 'dune.jpg'));
    assert.equal(restoredPhoto.toString(), 'FAKE_JPEG_DATA_12345');

    // 6. Invalid ZIP should reject cleanly
    await assert.rejects(
      () => restoreFromBackupZip(Buffer.from('NOT_A_ZIP'), { dataPath: destDir })
    );
  } finally {
    closeLocalConnections();
    if (prevDataPath === undefined) {
      delete process.env.USER_DATA_PATH;
    } else {
      process.env.USER_DATA_PATH = prevDataPath;
    }
    await fsp.rm(srcDir, { recursive: true, force: true }).catch(() => {});
    await fsp.rm(destDir, { recursive: true, force: true }).catch(() => {});
  }
});
