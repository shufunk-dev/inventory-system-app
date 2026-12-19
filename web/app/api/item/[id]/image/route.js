import { NextResponse } from 'next/server';
import fs from 'fs/promises';
import path from 'path';
import { getDb } from '@/lib/db';
import { getUser } from '@/lib/auth';

const ALLOWED_IMAGE_EXTS = new Set(['jpg', 'jpeg', 'png', 'webp']);

export async function POST(request, { params }) {
  try {
    const user = await getUser();
    if (!user) {
      return NextResponse.json({ error: 'Unauthorized' }, { status: 401 });
    }

    const { id } = await params;
    const formData = await request.formData();
    const file = formData.get('file');

    if (!file) {
      return NextResponse.json({ error: 'No file uploaded' }, { status: 400 });
    }

    const rawExt = (file.name?.split('.').pop() || '').toLowerCase().trim();
    if (!ALLOWED_IMAGE_EXTS.has(rawExt)) {
      return NextResponse.json(
        { error: 'Invalid file type. Allowed extensions: jpg, jpeg, png, webp.' },
        { status: 400 }
      );
    }

    const arrayBuffer = await file.arrayBuffer();
    const buffer = Buffer.from(arrayBuffer);

    const uploadsDir = path.resolve(process.env.USER_DATA_PATH || process.cwd(), 'uploads');
    await fs.mkdir(uploadsDir, { recursive: true });

    // Generate a unique filename
    const finalFilename = `${id}_manual_${Date.now()}.${rawExt}`;
    
    await fs.writeFile(path.join(uploadsDir, finalFilename), buffer);
    const imagePath = `/api/file/${finalFilename}`;

    const db = await getDb();
    db.prepare('UPDATE items SET imagePath = ? WHERE id = ?').run(imagePath, id);

    return NextResponse.json({ success: true, imagePath });
  } catch (error) {
    console.error('Image Upload Error:', error);
    return NextResponse.json({ error: 'Failed to upload image: ' + error.message }, { status: 500 });
  }
}
