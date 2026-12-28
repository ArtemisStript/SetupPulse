import { ROUND_TRIP_COST_PCT } from '@/config/setupConfig';
import { NextRequest, NextResponse } from 'next/server';
import {
  evaluateSymbolPredictivePower,
  poolPredictiveReports,
  PredictiveCandle,
} from '@/engine/predictivePower';
import { EvaluationMode } from '@/engine/stage27Fixes';

export async function POST(req: NextRequest) {
  try {
    const body = (await req.json()) as {
      datasets?: Array<{
        symbol: string;
        timeframe: string;
        candles: PredictiveCandle[];
      }>;
      mode?: EvaluationMode;
      horizons?: number[];
      holdoutMonths?: number;
      variantsTestedCount?: number;
      roundTripCostPct?: number;
    };

    const datasets = body.datasets ?? [];
    if (datasets.length === 0) {
      return NextResponse.json(
        { error: 'Передайте массив datasets с историческими свечами.' },
        { status: 400 }
      );
    }

    const mode: EvaluationMode = body.mode ?? 'Price-only';
    const reports = datasets.map((ds) =>
      evaluateSymbolPredictivePower({
        symbol: ds.symbol,
        timeframe: ds.timeframe,
        candles: ds.candles,
        mode,
        horizons: body.horizons ?? [4, 16, 48],
        holdoutMonths: body.holdoutMonths ?? 2,
        variantsTestedCount: body.variantsTestedCount ?? 1,
        roundTripCostPct: body.roundTripCostPct ?? ROUND_TRIP_COST_PCT,
      })
    );

    const pooled = poolPredictiveReports(reports);

    return NextResponse.json({
      mode,
      perSymbol: reports,
      pooled,
    });
  } catch (err) {
    return NextResponse.json(
      { error: err instanceof Error ? err.message : 'Ошибка расчёта предсказательной силы' },
      { status: 500 }
    );
  }
}
