import { NextResponse } from 'next/server';
import { getUser } from '@/lib/auth';

export async function GET() {
  const user = await getUser();
  if (!user) {
    return NextResponse.json({ error: 'Unauthorized' }, { status: 401 });
  }
  if (!user.isAdmin && user.isRoot !== 1) {
    return NextResponse.json({ error: 'Forbidden' }, { status: 403 });
  }

  try {
    const res = await fetch('http://127.0.0.1:3001/status', { cache: 'no-store' });
    if (!res.ok) throw new Error('Electron IPC server returned error');
    const data = await res.json();
    return NextResponse.json(data);
  } catch (error) {
    // Expected on web/SiteGround deployments where Electron IPC is not running
    return NextResponse.json({ status: 'up-to-date', message: 'Not running in packaged app environment.', version: '' });
  }
}

export async function POST(req) {
  const user = await getUser();
  if (!user) {
    return NextResponse.json({ error: 'Unauthorized' }, { status: 401 });
  }
  if (!user.isAdmin && user.isRoot !== 1) {
    return NextResponse.json({ error: 'Forbidden' }, { status: 403 });
  }

  try {
    const { action } = await req.json();
    
    if (action === 'check') {
      const res = await fetch('http://127.0.0.1:3001/check', { method: 'POST' });
      const data = await res.json();
      return NextResponse.json(data);
    } else if (action === 'install') {
      const res = await fetch('http://127.0.0.1:3001/install', { method: 'POST' });
      const data = await res.json();
      return NextResponse.json(data);
    }
    
    return NextResponse.json({ error: 'Invalid action' }, { status: 400 });
  } catch (error) {
    console.error('Failed to communicate with Electron IPC:', error);
    return NextResponse.json({ error: 'Not running in packaged app environment.' }, { status: 500 });
  }
}
