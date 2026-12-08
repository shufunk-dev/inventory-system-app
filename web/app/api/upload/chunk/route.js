import { NextResponse } from 'next/server';
import { getUser } from '@/lib/auth';
import { saveChunk } from '@/lib/chunkStorage';

export async function POST(request) {
  try {
    const user = await getUser();
    if (!user) {
      return NextResponse.json({ error: 'Unauthorized' }, { status: 401 });
    }

    const formData = await request.formData();
    const chunk = formData.get('chunk');
    const uploadId = formData.get('uploadId');
    const chunkIndex = formData.get('chunkIndex');
    const totalChunks = formData.get('totalChunks');

    if (!chunk || typeof chunk.arrayBuffer !== 'function') {
      return NextResponse.json({ error: 'Chunk payload is required.' }, { status: 400 });
    }

    const buffer = Buffer.from(await chunk.arrayBuffer());
    const result = await saveChunk({
      uploadId,
      chunkIndex,
      totalChunks,
      buffer
    });

    return NextResponse.json({
      success: true,
      ready: result.ready,
      uploadId: result.uploadId
    });
  } catch (error) {
    console.error('[Chunk Upload] Error:', error);
    return NextResponse.json({ error: error.message || 'Chunk upload failed.' }, { status: 500 });
  }
}
