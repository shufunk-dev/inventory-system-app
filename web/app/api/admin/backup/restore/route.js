import { NextResponse } from 'next/server';
import { getUser } from '@/lib/auth';
import { restoreFromBackupZip } from '@/lib/backup';
import { consumeAssembledUpload } from '@/lib/chunkStorage';

export const maxDuration = 300;

export async function POST(request) {
  try {
    const user = await getUser();
    if (!user || (!user.isAdmin && !user.isRoot)) {
      return NextResponse.json({ error: 'Forbidden: Admin access required.' }, { status: 403 });
    }

    let buffer;
    const contentType = request.headers.get('content-type') || '';

    if (contentType.includes('application/json')) {
      const body = await request.json();
      if (!body.chunkUploadId) {
        return NextResponse.json({ error: 'chunkUploadId is required.' }, { status: 400 });
      }
      buffer = await consumeAssembledUpload(body.chunkUploadId);
    } else {
      const formData = await request.formData();
      const file = formData.get('file');

      if (!file || typeof file.arrayBuffer !== 'function') {
        return NextResponse.json({ error: 'Please upload a valid .zip backup file.' }, { status: 400 });
      }

      if (!file.name.toLowerCase().endsWith('.zip')) {
        return NextResponse.json({ error: 'Backup file must be a .zip archive.' }, { status: 400 });
      }

      buffer = Buffer.from(await file.arrayBuffer());
    }

    const saasTenantId = process.env.SAAS_MODE === 'true' ? user.tenantId || null : null;

    const result = await restoreFromBackupZip(buffer, { saasTenantId });

    return NextResponse.json(result);
  } catch (error) {
    console.error('[Backup Restore] Error:', error);
    return NextResponse.json({ error: error.message || 'Failed to restore backup archive.' }, { status: 500 });
  }
}
