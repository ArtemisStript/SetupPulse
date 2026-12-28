import { NextRequest, NextResponse } from 'next/server';
import { computeShadowStats } from '@/server/shadowEvaluator';
import {
  clearShadowSignals,
  getShadowDb,
  listShadowSignals,
} from '@/server/shadowJournalDb';
import {
  ensureShadowWorkerStarted,
  getShadowWorkerStatus,
  pauseShadowWorker,
  resumeShadowWorker,
  runShadowWorkerTick,
} from '@/server/shadowWorker';
import { Timeframe } from '@/types/setup';

export const dynamic = 'force-dynamic';

export async function GET(req: NextRequest) {
  ensureShadowWorkerStarted();
  const db = getShadowDb();
  const { searchParams } = new URL(req.url);
  const symbol = searchParams.get('symbol') || 'ALL';
  const timeframe = (searchParams.get('timeframe') || 'ALL') as Timeframe | 'ALL';
  const status = (searchParams.get('status') || 'ALL') as 'ALL' | 'OPEN' | 'CLOSED';

  const allRecords = listShadowSignals({}, db);
  const filteredRecords = listShadowSignals({ symbol, timeframe, status }, db);

  return NextResponse.json({
    controlsAvailable: process.env.SETUPPULSE_PUBLIC_DEPLOY !== '1',
    worker: getShadowWorkerStatus(),
    stats: computeShadowStats(allRecords),
    records: filteredRecords,
  });
}

export async function POST(req: NextRequest) {
  ensureShadowWorkerStarted();
  const body = (await req.json().catch(() => ({}))) as { action?: string };
  const adminToken = process.env.SHADOW_ADMIN_TOKEN;
  if (process.env.SETUPPULSE_PUBLIC_DEPLOY === '1' &&
      (!adminToken || req.headers.get('x-admin-token') !== adminToken)) {
    return NextResponse.json({ error: 'Действие доступно только администратору' }, { status: 403 });
  }
  if (body.action === 'tick') {
    await runShadowWorkerTick();
  } else if (body.action === 'pause') {
    pauseShadowWorker();
  } else if (body.action === 'resume') {
    resumeShadowWorker();
  } else if (body.action === 'clear') {
    // Стирание журнала разрешено только администратору (SHADOW_ADMIN_TOKEN + заголовок x-admin-token).
    // Без токена в окружении очистка отключена полностью: журнал — доказательная база forward-теста.
    const given = req.headers.get('x-admin-token');
    if (!adminToken || given !== adminToken) {
      return NextResponse.json(
        { error: 'Очистка журнала отключена: нужен SHADOW_ADMIN_TOKEN и заголовок x-admin-token' },
        { status: 403 }
      );
    }
    clearShadowSignals(getShadowDb());
  }

  const allRecords = listShadowSignals({}, getShadowDb());
  return NextResponse.json({
    controlsAvailable: process.env.SETUPPULSE_PUBLIC_DEPLOY !== '1',
    worker: getShadowWorkerStatus(),
    stats: computeShadowStats(allRecords),
    records: allRecords,
  });
}
