import { getDb } from '../../../../../lib/db.js';
import { getUser } from '../../../../../lib/auth.js';
import { isWorkerActive, triggerWorker } from '../../../../../lib/worker.js';
import { createRequire } from 'module';

const require = createRequire(import.meta.url);
const { NextResponse } = require('next/server');

export const dynamic = 'force-dynamic';

const STATUS_CACHE_TTL_MS = 3000;
const statusCache =
  globalThis.__marketValueStatusCache ||
  (globalThis.__marketValueStatusCache = new Map());

export async function GET() {
  try {
    const admin = await getUser();
    if (!admin || !admin.isAdmin) {
      return NextResponse.json({ error: 'Unauthorized' }, { status: 401 });
    }

    const db = await getDb();
    const cacheKey = db.name || 'default';
    const cached = statusCache.get(cacheKey);

    if (cached && Date.now() - cached.ts < STATUS_CACHE_TTL_MS) {
      return NextResponse.json(
        { ...cached.counts, workerRunning: isWorkerActive() },
        {
          headers: {
            'Cache-Control': 'no-store, no-cache, must-revalidate, proxy-revalidate'
          }
        }
      );
    }
    
    // Get counts grouped by syncStatus
    const rows = db.prepare(`
      SELECT syncStatus, COUNT(*) as count 
      FROM items 
      GROUP BY syncStatus
    `).all();

    const counts = {
      pending: 0,
      pending_price_refresh: 0,
      success: 0,
      failed: 0,
      rate_limited: 0
    };

    rows.forEach(row => {
      const status = row.syncStatus || 'pending';
      if (status in counts) {
        counts[status] = row.count;
      }
    });

    // Get total items count
    const totalRow = db.prepare('SELECT COUNT(*) as total FROM items').get();
    counts.total = totalRow ? totalRow.total : 0;

    // Get count of unknown/unidentified items
    const unknownRow = db.prepare(`
      SELECT COUNT(*) as count 
      FROM items 
      WHERE name IS NULL OR name = '' OR name = 'Unknown Item' OR name = 'Unknown Item (Needs Review)' OR syncStatus IN ('failed', 'rate_limited')
    `).get();
    counts.unknownCount = unknownRow ? unknownRow.count : 0;

    // Auto-resume worker if pending items exist and AUTO_RESUME_WORKER is not disabled
    if (
      process.env.AUTO_RESUME_WORKER !== 'false' &&
      !isWorkerActive() &&
      (counts.pending > 0 || counts.pending_price_refresh > 0)
    ) {
      triggerWorker();
    }
    counts.workerRunning = isWorkerActive();
    statusCache.set(cacheKey, { counts: { ...counts }, ts: Date.now() });

    return NextResponse.json(counts, {
      headers: {
        'Cache-Control': 'no-store, no-cache, must-revalidate, proxy-revalidate'
      }
    });
  } catch (error) {
    console.error('Market value status API error:', error);
    return NextResponse.json({ error: 'Internal Server Error' }, { status: 500 });
  }
}
