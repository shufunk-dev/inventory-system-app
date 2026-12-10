import { NextResponse } from 'next/server';
import { getDb } from '@/lib/db';
import { getUser } from '@/lib/auth';
import fs from 'fs/promises';
import path from 'path';

/**
 * Deletes all items and their uploaded image files from the active store,
 * while preserving all settings (store name, API keys, license), categories,
 * users, store profiles, and sales history.
 */
export async function DELETE(request) {
  try {
    const user = await getUser();
    if (!user) {
      return NextResponse.json({ error: 'Unauthorized' }, { status: 401 });
    }
    if (!user.isAdmin && user.isRoot !== 1) {
      return NextResponse.json({ error: 'Admin access required' }, { status: 403 });
    }

    const body = await request.json().catch(() => ({}));
    if (body?.confirm !== 'DELETE ALL') {
      return NextResponse.json(
        { error: 'Confirmation text "DELETE ALL" is required.' },
        { status: 400 }
      );
    }

    const db = await getDb();
    const uploadsDir = path.resolve(process.env.USER_DATA_PATH || process.cwd(), 'uploads');

    const items = db.prepare('SELECT imagePath, imagePathBack FROM items').all();
    let deletedImages = 0;

    for (const item of items) {
      for (const imgPath of [item.imagePath, item.imagePathBack]) {
        if (!imgPath) continue;
        let filename = null;
        if (imgPath.startsWith('/api/file/')) {
          filename = imgPath.substring('/api/file/'.length);
        } else if (imgPath.startsWith('/uploads/')) {
          filename = imgPath.substring('/uploads/'.length);
        }
        if (filename) {
          const safeName = path.basename(filename);
          const filePath = path.join(uploadsDir, safeName);
          try {
            await fs.unlink(filePath);
            deletedImages++;
          } catch {
            // File may already be missing; ignore
          }
        }
      }
    }

    const info = db.prepare('DELETE FROM items').run();
    globalThis.__marketValueStatusCache?.delete(db.name || 'default');

    return NextResponse.json({
      success: true,
      deletedCount: info.changes,
      deletedImages,
    });
  } catch (error) {
    console.error('Clear all items error:', error);
    return NextResponse.json(
      { error: 'Failed to clear items: ' + error.message },
      { status: 500 }
    );
  }
}
