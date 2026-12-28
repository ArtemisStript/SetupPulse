import { NextRequest, NextResponse } from 'next/server';
import { buildEdgeDiscoveryReport } from '@/engine/edgeDiscovery';
import { collectHistoricalEdgeSamples } from '@/server/edgeDiscoveryService';
import { BacktestMode } from '@/types/setup';

export const dynamic = 'force-dynamic';

export async function GET(req: NextRequest) {
  try {
    const { searchParams } = new URL(req.url);
    const modeParam = searchParams.get('mode');
    const mode: BacktestMode = modeParam === 'full' ? 'full' : 'price_only';

    const searchMonths = Math.max(1, Math.min(24, Number(searchParams.get('searchMonths') || 4)));
    const confirmMonths = Math.max(1, Math.min(12, Number(searchParams.get('confirmMonths') || 2)));
    const totalMonths = searchMonths + confirmMonths;

    const samples = await collectHistoricalEdgeSamples(totalMonths, mode);
    const report = buildEdgeDiscoveryReport(samples, mode, {
      searchMonths,
      confirmMonths,
    });

    return NextResponse.json(report);
  } catch (err) {
    const message = err instanceof Error ? err.message : 'Ошибка анализа срезов';
    return NextResponse.json({ error: message }, { status: 500 });
  }
}