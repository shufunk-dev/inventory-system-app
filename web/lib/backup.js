import fs from 'fs';
import fsp from 'fs/promises';
import path from 'path';
import os from 'os';
import JSZip from 'jszip';
import Database from 'better-sqlite3';
import { getDataPath, closeLocalConnections, getMasterDb, getStoreDb } from './db.js';
import { closeAllConnections, getTenantDbPath, getTenantDb } from './dbManager.js';
import { decryptJsonSetting, encryptJsonSetting } from './crypto.js';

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
  appVersion = '2.0.01'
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
 * Safely extracts all entries under `uploads/` from a loaded JSZip archive into `dataPath/uploads`.
 */
async function extractUploadsFromZip(loadedZip, dataPath) {
  const uploadsDir = path.resolve(dataPath, 'uploads');
  await fsp.mkdir(uploadsDir, { recursive: true });
  let count = 0;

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
    count++;
  }

  return count;
}

const TRANSIENT_SETTING_KEYS = new Set(['last_reset_date', 'siteground_demo']);

/**
 * Creates a lightweight ZIP containing only system_settings (API keys, store/mall config,
 * payment/printer/SMTP settings), store_profiles, categories, and any store logo file.
 */
export async function createSettingsBackupZipStream({
  dataPath = getDataPath(),
  saasTenantId = null,
  appVersion = '2.0.01'
} = {}) {
  const zip = new JSZip();
  const uploadsFolder = zip.folder('uploads');

  const primaryDb = saasTenantId ? getTenantDb(saasTenantId) : getMasterDb();

  let systemSettings = [];
  try {
    systemSettings = primaryDb
      .prepare('SELECT key, value FROM system_settings')
      .all()
      .filter(r => !TRANSIENT_SETTING_KEYS.has(r.key));
  } catch (e) {}

  // Ensure API keys and SMTP settings defined in process.env (.env.local) are also captured
  const settingsMap = new Map(systemSettings.map(r => [r.key, r.value]));
  let parsedApiKeys = {};
  try {
    if (settingsMap.has('api_keys')) {
      parsedApiKeys = decryptJsonSetting(settingsMap.get('api_keys'), {}) || {};
    }
  } catch (e) {}

  const envApiFallbacks = {
    googleVisionKey: process.env.GOOGLE_VISION_API_KEY,
    googleBooksKey: process.env.GOOGLE_BOOKS_API_KEY,
    serpApiKey: process.env.SERPAPI_KEY || process.env.SERP_API_KEY,
    priceChartingKey: process.env.PRICECHARTING_API_KEY,
    searxngUrl: process.env.SEARXNG_URL,
    discogsApiKey: process.env.DISCOGS_API_KEY,
    ebayClientId: process.env.EBAY_CLIENT_ID,
    ebayClientSecret: process.env.EBAY_CLIENT_SECRET,
    ebayMarketplaceId: process.env.EBAY_MARKETPLACE_ID,
    ebayVerificationToken: process.env.EBAY_VERIFICATION_TOKEN,
    discordWebhookUrl: process.env.DISCORD_WEBHOOK_URL
  };

  let apiKeysChanged = false;
  for (const [field, envVal] of Object.entries(envApiFallbacks)) {
    if (!parsedApiKeys[field] && envVal) {
      parsedApiKeys[field] = envVal;
      apiKeysChanged = true;
    }
  }
  if (apiKeysChanged || settingsMap.has('api_keys')) {
    settingsMap.set('api_keys', encryptJsonSetting(parsedApiKeys));
  }

  let parsedSmtp = {};
  try {
    if (settingsMap.has('smtp_config')) {
      parsedSmtp = decryptJsonSetting(settingsMap.get('smtp_config'), {}) || {};
    }
  } catch (e) {}
  const envSmtpFallbacks = {
    host: process.env.SMTP_HOST,
    port: process.env.SMTP_PORT,
    user: process.env.SMTP_USER,
    pass: process.env.SMTP_PASS,
    from: process.env.SMTP_FROM
  };
  let smtpChanged = false;
  for (const [field, envVal] of Object.entries(envSmtpFallbacks)) {
    if (!parsedSmtp[field] && envVal) {
      parsedSmtp[field] = envVal;
      smtpChanged = true;
    }
  }
  if (smtpChanged || settingsMap.has('smtp_config')) {
    settingsMap.set('smtp_config', encryptJsonSetting(parsedSmtp));
  }

  systemSettings = Array.from(settingsMap.entries()).map(([key, value]) => ({ key, value }));

  let categories = [];
  try {
    categories = primaryDb.prepare('SELECT id, name, parentId, userId, createdAt FROM categories').all();
  } catch (e) {}

  const storeProfiles = [];
  if (!saasTenantId) {
    try {
      const profiles = primaryDb.prepare('SELECT id, name, boothNumber, createdAt FROM store_profiles').all();
      for (const profile of profiles) {
        let storeSettings = [];
        let storeCategories = [];
        try {
          const sDb = getStoreDb(profile.id);
          storeSettings = sDb.prepare('SELECT key, value FROM system_settings').all();
          storeCategories = sDb.prepare('SELECT id, name, parentId, userId, createdAt FROM categories').all();
        } catch (e) {}
        storeProfiles.push({
          ...profile,
          systemSettings: storeSettings,
          categories: storeCategories
        });
      }
    } catch (e) {}
  }

  // Include store logo(s) if present in uploads/
  let logoCount = 0;
  const uploadsDir = path.resolve(dataPath, 'uploads');
  if (fs.existsSync(uploadsDir)) {
    const files = await fsp.readdir(uploadsDir).catch(() => []);
    for (const file of files) {
      if (file.startsWith('store_logo_')) {
        const fullPath = path.resolve(uploadsDir, file);
        const stat = await fsp.stat(fullPath).catch(() => null);
        if (stat && stat.isFile()) {
          uploadsFolder.file(file, fs.createReadStream(fullPath), { compression: 'STORE' });
          logoCount++;
        }
      }
    }
  }

  const settingsPayload = {
    systemSettings,
    categories,
    storeProfiles
  };

  const manifest = {
    format: 'inventory-system-settings-backup',
    formatVersion: 1,
    appVersion,
    exportedAt: new Date().toISOString(),
    sourceMode: saasTenantId ? 'saas' : 'local',
    settingsCount: systemSettings.length,
    storesCount: storeProfiles.length,
    categoriesCount: categories.length,
    logoCount
  };

  zip.file('manifest.json', JSON.stringify(manifest, null, 2), { compression: 'DEFLATE' });
  zip.file('settings.json', JSON.stringify(settingsPayload, null, 2), { compression: 'DEFLATE' });

  const stream = zip.generateNodeStream({
    type: 'nodebuffer',
    streamFiles: true
  });

  return { stream, manifest };
}

/**
 * Restores a settings-only backup ZIP into the active installation without wiping items or users.
 */
async function restoreSettingsFromZip(loadedZip, manifest, { dataPath, saasTenantId }) {
  const settingsFile = loadedZip.file('settings.json');
  if (!settingsFile) {
    throw new Error('Invalid settings backup: missing settings.json.');
  }

  let payload;
  try {
    payload = JSON.parse(await settingsFile.async('string'));
  } catch (e) {
    throw new Error('Invalid settings backup: corrupted settings.json.');
  }

  const primaryDb = saasTenantId ? getTenantDb(saasTenantId) : getMasterDb();

  let restoredSettingsCount = 0;
  let restoredStoresCount = 0;
  let restoredCategoriesCount = 0;

  if (Array.isArray(payload.systemSettings)) {
    const upsertSetting = primaryDb.prepare('INSERT OR REPLACE INTO system_settings (key, value) VALUES (?, ?)');
    const tx = primaryDb.transaction((rows) => {
      for (const row of rows) {
        if (!row || !row.key || TRANSIENT_SETTING_KEYS.has(row.key)) continue;
        upsertSetting.run(row.key, row.value ?? '');
        restoredSettingsCount++;
      }
    });
    tx(payload.systemSettings);
  }

  if (Array.isArray(payload.categories)) {
    const upsertCat = primaryDb.prepare(
      'INSERT OR IGNORE INTO categories (id, name, parentId, userId, createdAt) VALUES (?, ?, ?, ?, ?)'
    );
    const tx = primaryDb.transaction((rows) => {
      for (const c of rows) {
        if (!c || !c.id || !c.name) continue;
        upsertCat.run(c.id, c.name, c.parentId || null, c.userId || null, c.createdAt || Date.now());
        restoredCategoriesCount++;
      }
    });
    tx(payload.categories);
  }

  if (!saasTenantId && Array.isArray(payload.storeProfiles)) {
    const upsertStore = primaryDb.prepare(
      'INSERT OR REPLACE INTO store_profiles (id, name, boothNumber, createdAt) VALUES (?, ?, ?, ?)'
    );
    for (const store of payload.storeProfiles) {
      if (!store || !store.id || !store.name) continue;
      upsertStore.run(store.id, store.name, store.boothNumber || null, store.createdAt || Date.now());
      restoredStoresCount++;

      const sDb = getStoreDb(store.id);
      if (Array.isArray(store.systemSettings)) {
        const upsertStoreSetting = sDb.prepare('INSERT OR REPLACE INTO system_settings (key, value) VALUES (?, ?)');
        for (const row of store.systemSettings) {
          if (row && row.key) upsertStoreSetting.run(row.key, row.value ?? '');
        }
      }
      if (Array.isArray(store.categories)) {
        const upsertStoreCat = sDb.prepare(
          'INSERT OR IGNORE INTO categories (id, name, parentId, userId, createdAt) VALUES (?, ?, ?, ?, ?)'
        );
        for (const c of store.categories) {
          if (c && c.id && c.name) {
            upsertStoreCat.run(c.id, c.name, c.parentId || null, c.userId || null, c.createdAt || Date.now());
          }
        }
      }
    }
  }

  const restoredPhotos = await extractUploadsFromZip(loadedZip, dataPath);

  return {
    success: true,
    restoreType: 'settings',
    manifest,
    restoredSettingsCount,
    restoredStoresCount,
    restoredCategoriesCount,
    restoredPhotos
  };
}

/**
 * Restores a full-system or settings-only backup ZIP into either Local mode or a SaaS tenant.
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

  if (manifest.format === 'inventory-system-settings-backup') {
    return await restoreSettingsFromZip(loadedZip, manifest, { dataPath, saasTenantId });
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
  const restoredPhotos = await extractUploadsFromZip(loadedZip, dataPath);

  // 6. Re-initialize schema & auto-link any store_*.sqlite files
  if (!saasTenantId) {
    getMasterDb();
  }

  return {
    success: true,
    restoreType: 'full',
    manifest,
    restoredDatabases,
    restoredPhotos
  };
}
