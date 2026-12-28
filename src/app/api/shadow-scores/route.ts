import { NextRequest, NextResponse } from 'next/server';
import { candleScoresToCsv, listCandleScores } from '@/server/shadowCandleScores';
import { getShadowDb } from '@/server/shadowJournalDb';
import { ensureShadowWorkerStarted } from '@/server/shadowWorker';

export const dynamic = 'force-dynamic';

/**
 * Журнал скоров ПО КАЖДОЙ закрытой свече.
 *   GET /api/shadow-scores                    — сводка (сколько свечей, форвард заполнен, период)
 *   GET /api/shadow-scores?format=csv         — CSV для scripts/ic_test.py (можно фильтровать symbol=, timeframe=)
 * Только чтение: журнал неизменяем, стереть его через API нельзя.
 */
export async function GET(req: NextRequest) {
  ensureShadowWorkerStarted();
  const { searchParams } = new URL(req.url);
  const symbol = searchParams.get('symbol') || 'ALL';
  const timeframe = searchParams.get('timeframe') || 'ALL';
  const rows = listCandleScores(getShadowDb(), { symbol, timeframe });

  if (searchParams.get('format') === 'csv') {
    return new NextResponse(candleScoresToCsv(rows), {
      headers: {
        'Content-Type': 'text/csv; charset=utf-8',
        'Content-Disposition': 'attachment; filename="shadow_scores.csv"',
      },
    });
  }

  const groups = new Map<string, { symbol: string; timeframe: string; candles: number; forward48Filled: number; first: number; last: number }>();
  for (const r of rows) {
    const key = `${r.symbol}|${r.timeframe}`;
    const g = groups.get(key) ?? { symbol: r.symbol, timeframe: r.timeframe, candles: 0, forward48Filled: 0, first: r.candleCloseTime, last: r.candleCloseTime };
    g.candles += 1;
    if (r.fwd48Atr !== null) g.forward48Filled += 1;
    g.first = Math.min(g.first, r.candleCloseTime);
    g.last = Math.max(g.last, r.candleCloseTime);
    groups.set(key, g);
  }
  return NextResponse.json({ totalCandles: rows.length, groups: Array.from(groups.values()) });
}
