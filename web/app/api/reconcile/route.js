import { NextResponse } from 'next/server';
import { getMasterDb, getStoreDb } from '@/lib/db';
import { getUser } from '@/lib/auth';
import { evaluateItemPromotion } from '@/lib/promotions';

/**
 * Resolves all active store contexts: Default Catalog + every registered booth/store.
 */
function getAllStoreContexts(masterDb) {
  const stores = masterDb.prepare('SELECT id, name, boothNumber FROM store_profiles ORDER BY boothNumber ASC, name ASC').all();
  const contexts = [
    {
      storeId: 'default',
      storeName: 'Default Catalog',
      boothNumber: null,
      db: masterDb
    }
  ];

  for (const store of stores) {
    try {
      const storeDb = getStoreDb(store.id);
      contexts.push({
        storeId: store.id,
        storeName: store.name,
        boothNumber: store.boothNumber,
        db: storeDb
      });
    } catch (err) {
      console.error(`[Reconcile] Failed to open store DB ${store.id}:`, err);
    }
  }

  return contexts;
}

/**
 * Searches all store databases for an item matching the scanned barcode or item UUID.
 */
function findItemByBarcodeAcrossStores(masterDb, scannedCode) {
  const code = String(scannedCode || '').trim();
  if (!code) return null;

  const contexts = getAllStoreContexts(masterDb);
  for (const ctx of contexts) {
    try {
      const item = ctx.db.prepare(
        'SELECT * FROM items WHERE id = ? OR TRIM(barcode) = ? LIMIT 1'
      ).get(code, code);

      if (item) {
        return { ...ctx, item };
      }
    } catch (err) {
      console.error(`[Reconcile] Query failed in store ${ctx.storeId}:`, err);
    }
  }

  return null;
}

/**
 * GET /api/reconcile
 * Returns items marked sold today across all stores and a per-booth summary.
 */
export async function GET() {
  try {
    const user = await getUser();
    if (!user) {
      return NextResponse.json({ error: 'Unauthorized' }, { status: 401 });
    }

    const masterDb = getMasterDb();
    const contexts = getAllStoreContexts(masterDb);

    const startOfToday = new Date();
    startOfToday.setHours(0, 0, 0, 0);
    const todayTimestamp = startOfToday.getTime();

    const soldItems = [];
    const storeSummaryMap = new Map();

    for (const ctx of contexts) {
      try {
        const rows = ctx.db.prepare(
          'SELECT id, name, barcode, retailPrice, valueAvg, imagePath, isSold, soldAt FROM items WHERE isSold = 1 AND soldAt >= ? ORDER BY soldAt DESC'
        ).all(todayTimestamp);

        for (const row of rows) {
          const price = parseFloat(row.retailPrice ?? row.valueAvg ?? 0) || 0;
          soldItems.push({
            id: row.id,
            name: row.name || 'Unnamed Item',
            barcode: row.barcode || row.id,
            storeId: ctx.storeId,
            storeName: ctx.storeName,
            boothNumber: ctx.boothNumber,
            finalPrice: price,
            originalPrice: price,
            imagePath: row.imagePath || null,
            soldAt: row.soldAt
          });

          if (!storeSummaryMap.has(ctx.storeId)) {
            storeSummaryMap.set(ctx.storeId, {
              storeId: ctx.storeId,
              storeName: ctx.storeName,
              boothNumber: ctx.boothNumber,
              count: 0,
              totalAmount: 0
            });
          }
          const summary = storeSummaryMap.get(ctx.storeId);
          summary.count += 1;
          summary.totalAmount = parseFloat((summary.totalAmount + price).toFixed(2));
        }
      } catch (err) {
        // Store might not have items table or columns yet
      }
    }

    soldItems.sort((a, b) => (b.soldAt || 0) - (a.soldAt || 0));

    return NextResponse.json({
      soldItems,
      storeSummary: Array.from(storeSummaryMap.values())
    });
  } catch (error) {
    console.error('[Reconcile GET] Error:', error);
    return NextResponse.json({ error: 'Failed to load reconciliation data.' }, { status: 500 });
  }
}

/**
 * POST /api/reconcile
 * Scans a barcode across all booths, marks the item as sold, and logs it into pos_items.
 */
export async function POST(request) {
  try {
    const user = await getUser();
    if (!user) {
      return NextResponse.json({ error: 'Unauthorized' }, { status: 401 });
    }

    const body = await request.json();
    const { barcode, allowAlreadySold = false } = body;

    const cleanCode = String(barcode || '').trim();
    if (!cleanCode) {
      return NextResponse.json({ error: 'Barcode is required.' }, { status: 400 });
    }

    const masterDb = getMasterDb();
    const match = findItemByBarcodeAcrossStores(masterDb, cleanCode);

    if (!match) {
      return NextResponse.json(
        { error: `Barcode "${cleanCode}" not found in any booth catalog.`, barcode: cleanCode },
        { status: 404 }
      );
    }

    const { storeId, storeName, boothNumber, db, item } = match;

    // Evaluate active store promotions for accurate sale pricing
    let activePromotions = [];
    try {
      activePromotions = db.prepare('SELECT * FROM promotions WHERE isActive = 1').all();
    } catch (e) {
      activePromotions = [];
    }

    const basePrice = parseFloat(item.retailPrice ?? item.valueAvg ?? 0) || 0;
    const evaluation = evaluateItemPromotion(
      { ...item, retailPrice: basePrice, storeId },
      activePromotions,
      new Date()
    );

    const finalPrice = evaluation.hasSale ? evaluation.salePrice : basePrice;

    // Prevent accidental double-scan unless explicitly confirmed
    if (item.isSold === 1 && !allowAlreadySold) {
      return NextResponse.json({
        status: 'already_sold',
        item: {
          id: item.id,
          name: item.name || 'Unnamed Item',
          barcode: item.barcode || item.id,
          storeId,
          storeName,
          boothNumber,
          originalPrice: basePrice,
          finalPrice,
          hasSale: evaluation.hasSale,
          promotionName: evaluation.hasSale ? evaluation.promotionName : null,
          imagePath: item.imagePath || null,
          soldAt: item.soldAt
        }
      });
    }

    const now = Date.now();

    // 1. Mark item as sold in its own store database
    db.prepare('UPDATE items SET isSold = 1, soldAt = ? WHERE id = ?').run(now, item.id);

    // 2. Record sale in master pos_items so Admin & Vendor Sales Reports update automatically
    masterDb.prepare(`
      INSERT INTO pos_items (itemNum, name, price, amount, numSold, userId)
      VALUES (?, ?, ?, ?, 1, ?)
      ON CONFLICT(itemNum) DO UPDATE SET
        numSold = COALESCE(numSold, 0) + 1,
        amount = COALESCE(amount, 0) + excluded.amount
    `).run(item.id, item.name || 'Unnamed Item', finalPrice, finalPrice, user.id);

    return NextResponse.json({
      status: 'marked_sold',
      item: {
        id: item.id,
        name: item.name || 'Unnamed Item',
        barcode: item.barcode || item.id,
        storeId,
        storeName,
        boothNumber,
        originalPrice: basePrice,
        finalPrice,
        hasSale: evaluation.hasSale,
        promotionName: evaluation.hasSale ? evaluation.promotionName : null,
        imagePath: item.imagePath || null,
        soldAt: now
      }
    });
  } catch (error) {
    console.error('[Reconcile POST] Error:', error);
    return NextResponse.json({ error: 'Failed to process scanned barcode.' }, { status: 500 });
  }
}

/**
 * DELETE /api/reconcile
 * Undoes a scanned sale: reverts isSold = 0 and decrements pos_items.
 */
export async function DELETE(request) {
  try {
    const user = await getUser();
    if (!user) {
      return NextResponse.json({ error: 'Unauthorized' }, { status: 401 });
    }

    const body = await request.json();
    const { itemId, storeId, price } = body;

    if (!itemId || !storeId) {
      return NextResponse.json({ error: 'itemId and storeId are required.' }, { status: 400 });
    }

    const masterDb = getMasterDb();
    const targetDb = storeId === 'default' ? masterDb : getStoreDb(storeId);

    // 1. Revert item sold status
    targetDb.prepare('UPDATE items SET isSold = 0, soldAt = NULL WHERE id = ?').run(itemId);

    // 2. Decrement or remove pos_items entry
    const existingPos = masterDb.prepare('SELECT numSold, amount, price FROM pos_items WHERE itemNum = ?').get(itemId);
    if (existingPos) {
      const nextCount = (existingPos.numSold || 0) - 1;
      if (nextCount <= 0) {
        masterDb.prepare('DELETE FROM pos_items WHERE itemNum = ?').run(itemId);
      } else {
        const deductAmount = parseFloat(price ?? existingPos.price ?? 0) || 0;
        const nextAmount = Math.max(0, parseFloat(((existingPos.amount || 0) - deductAmount).toFixed(2)));
        masterDb.prepare('UPDATE pos_items SET numSold = ?, amount = ? WHERE itemNum = ?').run(nextCount, nextAmount, itemId);
      }
    }

    return NextResponse.json({ success: true });
  } catch (error) {
    console.error('[Reconcile DELETE] Error:', error);
    return NextResponse.json({ error: 'Failed to undo scan.' }, { status: 500 });
  }
}
