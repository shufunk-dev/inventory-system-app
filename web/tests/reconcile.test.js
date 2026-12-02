import test from 'node:test';
import assert from 'node:assert/strict';
import Database from 'better-sqlite3';
import path from 'path';
import fs from 'fs';

const masterPath = path.resolve(process.cwd(), 'test_reconcile_master.sqlite');
const booth1Path = path.resolve(process.cwd(), 'test_reconcile_booth1.sqlite');
const booth2Path = path.resolve(process.cwd(), 'test_reconcile_booth2.sqlite');

for (const p of [masterPath, booth1Path, booth2Path]) {
  if (fs.existsSync(p)) fs.unlinkSync(p);
}

const masterDb = new Database(masterPath);
const booth1Db = new Database(booth1Path);
const booth2Db = new Database(booth2Path);

const itemsSchema = `
  CREATE TABLE IF NOT EXISTS items (
    id TEXT PRIMARY KEY,
    userId TEXT NOT NULL,
    name TEXT,
    barcode TEXT,
    retailPrice REAL,
    valueAvg REAL,
    isSold INTEGER DEFAULT 0,
    soldAt INTEGER
  );
`;

masterDb.exec(`
  ${itemsSchema}
  CREATE TABLE IF NOT EXISTS pos_items (
    itemNum TEXT PRIMARY KEY,
    name TEXT,
    price REAL,
    amount REAL,
    numSold REAL,
    userId TEXT
  );
`);
booth1Db.exec(itemsSchema);
booth2Db.exec(itemsSchema);

// Seed Booth 1 & Booth 2 items
booth1Db.prepare('INSERT INTO items (id, userId, name, barcode, retailPrice) VALUES (?, ?, ?, ?, ?)')
  .run('item-b1-001', 'u1', 'Vintage SNES Console', 'SNES-101', 85.00);
booth2Db.prepare('INSERT INTO items (id, userId, name, barcode, retailPrice) VALUES (?, ?, ?, ?, ?)')
  .run('item-b2-001', 'u2', 'Charizard Holo Card', 'POKE-999', 150.00);

test('End-of-Day Reconciliation - Cross-Booth Lookup, Mark Sold, and Undo', () => {
  const contexts = [
    { storeId: 'default', storeName: 'Default Catalog', db: masterDb },
    { storeId: 'booth-101', storeName: 'Pixel & Cartridge', db: booth1Db },
    { storeId: 'booth-102', storeName: 'Vault Cards', db: booth2Db }
  ];

  const findItem = (code) => {
    for (const ctx of contexts) {
      const item = ctx.db.prepare('SELECT * FROM items WHERE id = ? OR TRIM(barcode) = ? LIMIT 1').get(code, code);
      if (item) return { ...ctx, item };
    }
    return null;
  };

  // 1. Scan unsorted pile: Booth 2 barcode first, then Booth 1 UUID
  const match1 = findItem('POKE-999');
  assert.ok(match1);
  assert.equal(match1.storeId, 'booth-102');
  assert.equal(match1.item.isSold, 0);

  const now = Date.now();
  match1.db.prepare('UPDATE items SET isSold = 1, soldAt = ? WHERE id = ?').run(now, match1.item.id);
  masterDb.prepare(`
    INSERT INTO pos_items (itemNum, name, price, amount, numSold, userId)
    VALUES (?, ?, ?, ?, 1, ?)
    ON CONFLICT(itemNum) DO UPDATE SET
      numSold = COALESCE(numSold, 0) + 1,
      amount = COALESCE(amount, 0) + excluded.amount
  `).run(match1.item.id, match1.item.name, 150.00, 150.00, 'admin');

  const match2 = findItem('item-b1-001');
  assert.ok(match2);
  assert.equal(match2.storeId, 'booth-101');
  match2.db.prepare('UPDATE items SET isSold = 1, soldAt = ? WHERE id = ?').run(now, match2.item.id);
  masterDb.prepare(`
    INSERT INTO pos_items (itemNum, name, price, amount, numSold, userId)
    VALUES (?, ?, ?, ?, 1, ?)
    ON CONFLICT(itemNum) DO UPDATE SET
      numSold = COALESCE(numSold, 0) + 1,
      amount = COALESCE(amount, 0) + excluded.amount
  `).run(match2.item.id, match2.item.name, 85.00, 85.00, 'admin');

  // Verify both marked sold and logged in pos_items
  assert.equal(booth2Db.prepare('SELECT isSold FROM items WHERE id = ?').get('item-b2-001').isSold, 1);
  assert.equal(booth1Db.prepare('SELECT isSold FROM items WHERE id = ?').get('item-b1-001').isSold, 1);
  assert.equal(masterDb.prepare('SELECT amount, numSold FROM pos_items WHERE itemNum = ?').get('item-b2-001').amount, 150.00);
  assert.equal(masterDb.prepare('SELECT amount, numSold FROM pos_items WHERE itemNum = ?').get('item-b1-001').amount, 85.00);

  // 2. Re-scan check detects already sold
  const duplicateCheck = findItem('POKE-999');
  assert.equal(duplicateCheck.item.isSold, 1);

  // 3. Undo Booth 1 scan
  booth1Db.prepare('UPDATE items SET isSold = 0, soldAt = NULL WHERE id = ?').run('item-b1-001');
  masterDb.prepare('DELETE FROM pos_items WHERE itemNum = ?').run('item-b1-001');

  assert.equal(booth1Db.prepare('SELECT isSold FROM items WHERE id = ?').get('item-b1-001').isSold, 0);
  assert.equal(masterDb.prepare('SELECT * FROM pos_items WHERE itemNum = ?').get('item-b1-001'), undefined);
});

test.after(() => {
  masterDb.close();
  booth1Db.close();
  booth2Db.close();
  for (const p of [masterPath, booth1Path, booth2Path]) {
    if (fs.existsSync(p)) fs.unlinkSync(p);
  }
});
