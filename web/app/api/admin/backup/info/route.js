import { NextResponse } from 'next/server';
import { getUser } from '@/lib/auth';
import { getBackupStats } from '@/lib/backup';

export async function GET() {
  try {
    const user = await getUser();
    if (!user || (!user.isAdmin && !user.isRoot)) {
      return NextResponse.json({ error: 'Forbidden: Admin access required.' }, { status: 403 });
    }

    const saasTenantId = process.env.SAAS_MODE === 'true' ? user.tenantId || null : null;
    const stats = await getBackupStats({ saasTenantId });

    return NextResponse.json(stats);
  } catch (error) {
    console.error('[Backup Info] Error:', error);
    return NextResponse.json({ error: 'Failed to inspect backup size.' }, { status: 500 });
  }
}
