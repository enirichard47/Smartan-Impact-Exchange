import { NextResponse } from 'next/server';
import { runDaily } from '@/lib/automation';
import { env } from '@/lib/env';

export const dynamic = 'force-dynamic';
export const maxDuration = 60;

// Vercel Hobby runs each cron once per day, so the evening check has its own
// route and daily schedule. Both checks use the same authenticated workflow.
export async function GET(req: Request) {
  if (!env.cronSecret || req.headers.get('authorization') !== `Bearer ${env.cronSecret}`) {
    return NextResponse.json({ error: 'not allowed' }, { status: 401 });
  }
  const run = await runDaily('schedule');
  return NextResponse.json(run, { status: run.ok ? 200 : 500 });
}
