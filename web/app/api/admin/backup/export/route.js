import { NextResponse } from 'next/server';
import { Readable } from 'stream';
import { getUser } from '@/lib/auth';
import { createBackupZipStream } from '@/lib/backup';

export const dynamic = 'force-dynamic';

export async function GET() {
  try {
    const user = await getUser();
    if (!user || (!user.isAdmin && !user.isRoot)) {
      return NextResponse.json({ error: 'Forbidden: Admin access required.' }, { status: 403 });
    }

    const saasTenantId = process.env.SAAS_MODE === 'true' ? user.tenantId || null : null;
    const { stream } = await createBackupZipStream({ saasTenantId });

    const timestamp = new Date().toISOString().replace(/[:.]/g, '-').slice(0, 19);
    const filename = `inventory-backup-${timestamp}.zip`;

    const webStream = Readable.toWeb(stream);

    return new NextResponse(webStream, {
      status: 200,
      headers: {
        'Content-Type': 'application/zip',
        'Content-Disposition': `attachment; filename="${filename}"`,
        'Cache-Control': 'no-store'
      }
    });
  } catch (error) {
    console.error('[Backup Export] Error:', error);
    return NextResponse.json({ error: 'Failed to generate backup archive: ' + error.message }, { status: 500 });
  }
}
