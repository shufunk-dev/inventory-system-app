import fs from 'fs';
import fsp from 'fs/promises';
import path from 'path';
import os from 'os';
import JSZip from 'jszip';
import Database from 'better-sqlite3';
import { getDataPath, closeLocalConnections, getMasterDb, getStoreDb } from './db.js';
import { closeAllConnections, getTenantDbPath } from './dbManager.js';

const SQLITE_HEADER = Buffer.from('SQLite format 3\0');

/**
 * Validates that a buffer starts with the SQLite 3 magic header.
 */
function isValidSqliteBuffer(buf) {
  return Buffer.isBuffer(buf) && buf.length >= 16 && buf.subarray(0, 16).equals(SQLITE_HEADER);
}

/**
 * Removes stale SQLite WAL/SHM/Journal sidecar files before replacing a database file.
 */
async function removeSqliteSidecars(dbFilePath) {
  for (const suffix of ['-wal', '-shm', '-journal']) {
    await fsp.unlink(`${dbFilePath}${suffix}`).catch(() => {});
  }
}

/**
 * Computes live stats for databases and uploads on disk.
 */
export async function getBackupStats({ dataPath = getDataPath(), saasTenantId = null } = {}) {
  const uploadsDir = path.resolve(dataPath, 'uploads');
  let databaseCount = 0;
  let databaseBytes = 0;
  let photoCount = 0;
  let photoBytes = 0;
  const databases = [];

  if (saasTenantId) {
    const tenantPath = getTenantDbPath(saasTenantId);
    if (fs.existsSync(tenantPath)) {
      const stat = await fsp.stat(tenantPath);
      databaseCount = 1;
      databaseBytes = stat.size;
      databases.push(path.basename(tenantPath));
    }
  } else {
    const entries = await fsp.readdir(dataPath).catch(() => []);
    for (const name of entries) {
      if (name === 'inventory.db' || (name.startsWith('store_') && name.endsWith('.sqlite'))) {
        const fullPath = path.resolve(dataPath, name);
        const stat = await fsp.stat(fullPath).catch(() => null);
        if (stat && stat.isFile()) {
          databaseCount++;
          databaseBytes += stat.size;
          databases.push(name);
        }
      }
    }
  }

  if (fs.existsSync(uploadsDir)) {
    const uploadFiles = await fsp.readdir(uploadsDir).catch(() => []);
    for (const file of uploadFiles) {
      if (file === 'debug_latest.zip') continue;
      const fullPath = path.resolve(uploadsDir, file);
      const stat = await fsp.stat(fullPath).catch(() => null);
      if (stat && stat.isFile()) {
        photoCount++;
        photoBytes += stat.size;
      }
    }
  }

  return {
    databaseCount,
    databaseBytes,
    photoCount,
    photoBytes,
    totalBytes: databaseBytes + photoBytes,
    databases
  };
}

/**
 * Creates a streaming ZIP backup containing crash-consistent SQLite snapshots,
 * all uploaded media files, and a portability manifest.
 */
export async function createBackupZipStream({
  dataPath = getDataPath(),
  saasTenantId = null,
  appVersion = '2.0.0'
} = {}) {
  const tempDir = await fsp.mkdtemp(path.join(os.tmpdir(), 'inv-backup-'));
  const zip = new JSZip();
  const dbFolder = zip.folder('databases');
  const uploadsFolder = zip.folder('uploads');

  const backedUpDatabases = [];
  let photoCount = 0;

  try {
    if (saasTenantId) {
      const tenantPath = getTenantDbPath(saasTenantId);
      if (fs.existsSync(tenantPath)) {
        const snapPath = path.join(tempDir, 'inventory.db');
        const srcDb = new Database(tenantPath, { readonly: true });
        await srcDb.backup(snapPath);
        srcDb.close();
        dbFolder.file('inventory.db', fs.createReadStream(snapPath), { compression: 'DEFLATE' });
        backedUpDatabases.push('inventory.db');
      }
    } else {
      const masterPath = path.resolve(dataPath, 'inventory.db');
      if (fs.existsSync(masterPath)) {
        const snapPath = path.join(tempDir, 'inventory.db');
        const masterConn = getMasterDb();
        await masterConn.backup(snapPath);
        dbFolder.file('inventory.db', fs.createReadStream(snapPath), { compression: 'DEFLATE' });
        backedUpDatabases.push('inventory.db');
      }

      const entries = await fsp.readdir(dataPath).catch(() => []);
      for (const name of entries) {
        if (name.startsWith('store_') && name.endsWith('.sqlite')) {
          const storeId = name.slice('store_'.length, -'.sqlite'.length);
          const snapPath = path.join(tempDir, name);
          const storeConn = getStoreDb(storeId);
          await storeConn.backup(snapPath);
          dbFolder.file(name, fs.createReadStream(snapPath), { compression: 'DEFLATE' });
          backedUpDatabases.push(name);
        }
      }
    }

    // Stream uploads with STORE (no compression) for high speed and low RAM usage on massive photo sets
    const uploadsDir = path.resolve(dataPath, 'uploads');
    if (fs.existsSync(uploadsDir)) {
      const uploadFiles = await fsp.readdir(uploadsDir).catch(() => []);
      for (const file of uploadFiles) {
        if (file === 'debug_latest.zip') continue;
        const fullPath = path.resolve(uploadsDir, file);
        const stat = await fsp.stat(fullPath).catch(() => null);
        if (stat && stat.isFile()) {
          uploadsFolder.file(file, fs.createReadStream(fullPath), { compression: 'STORE' });
          photoCount++;
        }
      }
    }

    const manifest = {
      format: 'inventory-system-full-backup',
      formatVersion: 1,
      appVersion,
      exportedAt: new Date().toISOString(),
      sourceMode: saasTenantId ? 'saas' : 'local',
      databases: backedUpDatabases,
      photoCount
    };

    zip.file('manifest.json', JSON.stringify(manifest, null, 2), { compression: 'DEFLATE' });

    const nodeStream = zip.generateNodeStream({
      type: 'nodebuffer',
      streamFiles: true
    });

    const cleanup = () => {
      fsp.rm(tempDir, { recursive: true, force: true }).catch(() => {});
    };
    nodeStream.on('end', cleanup);
    nodeStream.on('error', cleanup);

    return { stream: nodeStream, manifest };
  } catch (err) {
    await fsp.rm(tempDir, { recursive: true, force: true }).catch(() => {});
    throw err;
  }
}

/**
 * Restores a full-system backup ZIP into either Local mode or a SaaS tenant.
 */
export async function restoreFromBackupZip(zipBuffer, {
  dataPath = getDataPath(),
  saasTenantId = null
} = {}) {
  const loadedZip = await JSZip.loadAsync(zipBuffer);

  // 1. Validate manifest.json
  const manifestFile = loadedZip.file('manifest.json');
  if (!manifestFile) {
    throw new Error('Invalid backup archive: missing manifest.json.');
  }

  let manifest;
  try {
    manifest = JSON.parse(await manifestFile.async('string'));
  } catch (e) {
    throw new Error('Invalid backup archive: corrupted manifest.json.');
  }

  if (manifest.format !== 'inventory-system-full-backup') {
    throw new Error('Unsupported backup format.');
  }

  // 2. Collect and validate database payloads before touching live files
  const dbEntries = [];
  for (const [entryPath, zipObj] of Object.entries(loadedZip.files)) {
    if (zipObj.dir) continue;
    const normalized = entryPath.replace(/\\/g, '/');
    if (!normalized.startsWith('databases/')) continue;

    const baseName = path.basename(normalized);
    if (baseName !== 'inventory.db' && !(baseName.startsWith('store_') && baseName.endsWith('.sqlite'))) {
      continue;
    }

    const buf = await zipObj.async('nodebuffer');
    if (!isValidSqliteBuffer(buf)) {
      throw new Error(`Invalid SQLite database file in backup: ${baseName}`);
    }
    dbEntries.push({ baseName, buf });
  }

  if (dbEntries.length === 0) {
    throw new Error('Backup archive contains no valid SQLite databases.');
  }

  // 3. Close all active SQLite connections before overwriting files
  closeLocalConnections();
  closeAllConnections();

  const restoredDatabases = [];
  let restoredPhotos = 0;

  // 4. Write restored databases
  if (saasTenantId) {
    const tenantDbPath = getTenantDbPath(saasTenantId);
    await fsp.mkdir(path.dirname(tenantDbPath), { recursive: true });
    const primary = dbEntries.find(e => e.baseName === 'inventory.db') || dbEntries[0];
    await removeSqliteSidecars(tenantDbPath);
    await fsp.writeFile(tenantDbPath, primary.buf);
    restoredDatabases.push(path.basename(tenantDbPath));
  } else {
    await fsp.mkdir(dataPath, { recursive: true });

    // Remove existing store_*.sqlite files that aren't in the backup? No—keep or overwrite cleanly:
    for (const entry of dbEntries) {
      const targetPath = path.resolve(dataPath, entry.baseName);
      await removeSqliteSidecars(targetPath);
      await fsp.writeFile(targetPath, entry.buf);
      restoredDatabases.push(entry.baseName);
    }
  }

  // 5. Extract all uploaded media files safely
  const uploadsDir = path.resolve(dataPath, 'uploads');
  await fsp.mkdir(uploadsDir, { recursive: true });

  for (const [entryPath, zipObj] of Object.entries(loadedZip.files)) {
    if (zipObj.dir) continue;
    const normalized = entryPath.replace(/\\/g, '/');
    if (!normalized.startsWith('uploads/')) continue;

    const relFile = normalized.slice('uploads/'.length);
    const safeName = path.basename(relFile);
    if (!safeName || safeName === '.' || safeName === '..' || safeName === 'debug_latest.zip') {
      continue;
    }

    const destPath = path.resolve(uploadsDir, safeName);
    if (!destPath.startsWith(uploadsDir + path.sep)) continue;

    const fileBuf = await zipObj.async('nodebuffer');
    await fsp.writeFile(destPath, fileBuf);
    restoredPhotos++;
  }

  // 6. Re-initialize schema & auto-link any store_*.sqlite files
  if (!saasTenantId) {
    getMasterDb();
  }

  return {
    success: true,
    manifest,
    restoredDatabases,
    restoredPhotos
  };
}
