import { SLIPPAGE_RATE, TAKER_FEE_RATE } from '../config/setupConfig';
import { Candle, LayerId, MarketContext, SetupEvaluation, Timeframe } from '../types/setup';
import {
  ShadowForwardStats,
  ShadowLayerStat,
  ShadowRegimeStat,
  ShadowSignalInput,
  ShadowSignalRecord,
  ShadowSignalResolutionPatch,
} from './shadowJournalDb';

export const TIMEFRAME_MS: Record<Timeframe, number> = {
  M5: 5 * 60_000,
  M15: 15 * 60_000,
  M30: 30 * 60_000,
  H1: 60 * 60_000,
  H4: 4 * 60 * 60_000,
  D1: 24 * 60 * 60_000,
};

export function classifyContextRegime(ctx: MarketContext): string {
  if (ctx.dailyAtrPct !== null && ctx.dailyAtrPct >= 4.5) {
    return 'Высокая волатильность';
  }
  const trends = [ctx.h1Trend, ctx.h4Trend, ctx.d1Trend];
  const longs = trends.filter((t) => t === 'LONG').length;
  const shorts = trends.filter((t) => t === 'SHORT').length;
  if (longs >= 2 || shorts >= 2) {
    return 'Трендовый';
  }
  if (ctx.rangeZone === 'Баланс' && longs === 0 && shorts === 0) {
    return 'Флэт';
  }
  return 'Переходный';
}

export function buildShadowRecordFromEvaluation(
  evalRes: SetupEvaluation,
  closedCandle: Candle
): ShadowSignalInput | null {
  if ((evalRes.verdict !== 'LONG' && evalRes.verdict !== 'SHORT') || !evalRes.levels) {
    return null;
  }
  const tfMs = TIMEFRAME_MS[evalRes.timeframe] ?? 3_600_000;
  const candleCloseTime = closedCandle.time + tfMs;

  const entry = evalRes.levels.entry;
  const stopLoss = evalRes.levels.stopLoss;
  const riskDist = Math.abs(entry - stopLoss);
  const roundTripStopCost = (entry + stopLoss) * (TAKER_FEE_RATE + SLIPPAGE_RATE);
  const netRisk = riskDist + roundTripStopCost;
  const computedCostSharePct =
    evalRes.entryScenarios?.[0]?.costShareOfRiskPct ??
    (netRisk > 0 ? Number(((roundTripStopCost / netRisk) * 100).toFixed(2)) : 100);

  return {
    symbol: evalRes.symbol,
    timeframe: evalRes.timeframe,
    candleCloseTime,
    direction: evalRes.verdict,
    regime: classifyContextRegime(evalRes.context),
    activeMode: evalRes.activeMode,
    isCalibrated: evalRes.isCalibrated,
    rawScore: evalRes.probability,
    calibratedProb: evalRes.calibratedProbability,
    entryPrice: entry,
    stopLoss,
    takeProfit: evalRes.levels.takeProfit,
    netRR: evalRes.levels.rr,
    costShareOfRiskPct: computedCostSharePct,
    fundingRate8hPct: evalRes.context.fundingRatePct ?? 0,
    layers: evalRes.layers.map((l) => ({
      id: l.id,
      title: l.name,
      available: l.available,
      score: l.score,
    })),
    entryScenarios: evalRes.entryScenarios ?? [],
  };
}

function computeNetRWithCostsAndFunding(params: {
  direction: 'LONG' | 'SHORT';
  entryPrice: number;
  stopLoss: number;
  exitPrice: number;
  fundingAccruedPct: number;
}): number {
  const { direction, entryPrice, stopLoss, exitPrice, fundingAccruedPct } = params;
  const isLong = direction === 'LONG';
  const riskDist = Math.abs(entryPrice - stopLoss);
  if (riskDist <= 0 || entryPrice <= 0) return 0;

  const rawPnl = isLong ? exitPrice - entryPrice : entryPrice - exitPrice;
  const roundTripCost = (entryPrice + exitPrice) * (TAKER_FEE_RATE + SLIPPAGE_RATE);
  const fundingPnl = entryPrice * (fundingAccruedPct / 100);
  const netPnl = rawPnl - roundTripCost + fundingPnl;
  return Number((netPnl / riskDist).toFixed(4));
}

export function resolveShadowTradeOnCandles(
  record: ShadowSignalRecord,
  candles: Candle[],
  nowMs: number
): ShadowSignalResolutionPatch {
  const tfMs = TIMEFRAME_MS[record.timeframe] ?? 3_600_000;
  const isLong = record.direction === 'LONG';

  const futureClosedBars = candles
    .filter((c) => c.time >= record.candleCloseTime && c.time + tfMs <= nowMs)
    .sort((a, b) => a.time - b.time);

  // Вход — по OPEN следующей свечи (как в бэктесте), а не по close сигнальной. Пока следующей свечи нет — по цене сигнала.
  const fillPrice = futureClosedBars.length > 0 ? futureClosedBars[0].open : record.entryPrice;

  let barsElapsed = 0;

  for (const bar of futureClosedBars) {
    barsElapsed += 1;
    const elapsedMs = bar.time + tfMs - record.candleCloseTime;
    const fundingIntervals = Math.floor(elapsedMs / (8 * 3_600_000));
    const signedFundingPct = isLong
      ? -record.fundingRate8hPct * fundingIntervals
      : record.fundingRate8hPct * fundingIntervals;

    // Гэп через стоп: следующая свеча открылась уже за стопом — убыток −1R плюс издержки (сделку не выбрасываем)
    const gappedThroughStop =
      barsElapsed === 1 && (isLong ? fillPrice <= record.stopLoss : fillPrice >= record.stopLoss);
    const hitSL = gappedThroughStop || (isLong ? bar.low <= record.stopLoss : bar.high >= record.stopLoss);
    const hitTP = isLong ? bar.high >= record.takeProfit : bar.low <= record.takeProfit;

    if (hitSL) {
      const netResultR = computeNetRWithCostsAndFunding({
        direction: record.direction,
        // при гэпе через стоп считаем от цены сигнала: результат ≈ −1R − издержки
        entryPrice: gappedThroughStop ? record.entryPrice : fillPrice,
        stopLoss: record.stopLoss,
        exitPrice: record.stopLoss,
        fundingAccruedPct: signedFundingPct,
      });
      return {
        status: 'CLOSED',
        outcome: 'LOSS_SL',
        exitPrice: record.stopLoss,
        closedAt: bar.time + tfMs,
        barsElapsed,
        fundingAccruedPct: Number(signedFundingPct.toFixed(4)),
        netResultR,
        exitReason: hitTP ? 'SL-first (одновременное касание SL и TP)' : 'Достигнут стоп-лосс',
      };
    }

    if (hitTP) {
      const netResultR = computeNetRWithCostsAndFunding({
        direction: record.direction,
        entryPrice: fillPrice,
        stopLoss: record.stopLoss,
        exitPrice: record.takeProfit,
        fundingAccruedPct: signedFundingPct,
      });
      return {
        status: 'CLOSED',
        outcome: 'WIN_TP',
        exitPrice: record.takeProfit,
        closedAt: bar.time + tfMs,
        barsElapsed,
        fundingAccruedPct: Number(signedFundingPct.toFixed(4)),
        netResultR,
        exitReason: 'Достигнут тейк-профит',
      };
    }

    if (barsElapsed >= 48) {
      const netResultR = computeNetRWithCostsAndFunding({
        direction: record.direction,
        entryPrice: fillPrice,
        stopLoss: record.stopLoss,
        exitPrice: bar.close,
        fundingAccruedPct: signedFundingPct,
      });
      return {
        status: 'CLOSED',
        outcome: 'EXPIRED',
        exitPrice: bar.close,
        closedAt: bar.time + tfMs,
        barsElapsed,
        fundingAccruedPct: Number(signedFundingPct.toFixed(4)),
        netResultR,
        exitReason: 'Принудительное закрытие через 48 свечей',
      };
    }
  }

  const lastElapsedMs =
    futureClosedBars.length > 0
      ? futureClosedBars[futureClosedBars.length - 1].time + tfMs - record.candleCloseTime
      : 0;
  const openIntervals = Math.floor(lastElapsedMs / (8 * 3_600_000));
  const openFundingPct = isLong
    ? -record.fundingRate8hPct * openIntervals
    : record.fundingRate8hPct * openIntervals;

  return {
    status: 'OPEN',
    outcome: null,
    exitPrice: null,
    closedAt: null,
    barsElapsed,
    fundingAccruedPct: Number(openFundingPct.toFixed(4)),
    netResultR: null,
    exitReason: null,
  };
}

function wilsonInterval95(wins: number, total: number): { lowPct: number; highPct: number } {
  if (total <= 0) return { lowPct: 0, highPct: 0 };
  const z = 1.96;
  const p = wins / total;
  const denom = 1 + (z * z) / total;
  const center = p + (z * z) / (2 * total);
  const margin = z * Math.sqrt((p * (1 - p) + (z * z) / (4 * total)) / total);
  return {
    lowPct: Number((Math.max(0, (center - margin) / denom) * 100).toFixed(1)),
    highPct: Number((Math.min(1, (center + margin) / denom) * 100).toFixed(1)),
  };
}

export function computeShadowStats(records: ShadowSignalRecord[]): ShadowForwardStats {
  const closed = records
    .filter((r) => r.status === 'CLOSED')
    .sort((a, b) => (a.closedAt ?? a.candleCloseTime) - (b.closedAt ?? b.candleCloseTime));
  const openSignals = records.length - closed.length;

  let wins = 0;
  let losses = 0;
  let expired = 0;
  let totalNetR = 0;
  let grossProfitR = 0;
  let grossLossR = 0;

  let cumR = 0;
  let peakR = 0;
  let maxDrawdownR = 0;

  let brierSum = 0;
  let calibratedCount = 0;

  for (const r of closed) {
    const resR = r.netResultR ?? 0;
    totalNetR += resR;
    if (resR > 0) grossProfitR += resR;
    else grossLossR += Math.abs(resR);

    cumR += resR;
    if (cumR > peakR) peakR = cumR;
    const dd = peakR - cumR;
    if (dd > maxDrawdownR) maxDrawdownR = dd;

    const isWin = r.outcome === 'WIN_TP' || (r.outcome === 'EXPIRED' && resR > 0);
    if (r.outcome === 'WIN_TP') wins += 1;
    else if (r.outcome === 'LOSS_SL') losses += 1;
    else expired += 1;

    if (r.isCalibrated && r.calibratedProb !== null) {
      const prob = Math.min(1, Math.max(0, r.calibratedProb / 100));
      const actual = isWin ? 1 : 0;
      brierSum += (prob - actual) ** 2;
      calibratedCount += 1;
    }
  }

  const winRatePct = closed.length > 0 ? Number(((wins / closed.length) * 100).toFixed(1)) : 0;
  const wilson = wilsonInterval95(wins, closed.length);
  const avgNetR = closed.length > 0 ? Number((totalNetR / closed.length).toFixed(2)) : 0;
  const profitFactor =
    grossLossR > 0 ? Number((grossProfitR / grossLossR).toFixed(2)) : grossProfitR > 0 ? 99.99 : 0;

  const regimes = ['Трендовый', 'Флэт', 'Высокая волатильность', 'Переходный'];
  const byRegime: ShadowRegimeStat[] = regimes.map((regime) => {
    const allInRegime = records.filter((r) => r.regime === regime);
    const closedInRegime = allInRegime.filter((r) => r.status === 'CLOSED');
    const winsInRegime = closedInRegime.filter((r) => r.outcome === 'WIN_TP').length;
    const sumR = closedInRegime.reduce((acc, r) => acc + (r.netResultR ?? 0), 0);
    return {
      regime,
      total: allInRegime.length,
      closed: closedInRegime.length,
      wins: winsInRegime,
      winRatePct:
        closedInRegime.length > 0
          ? Number(((winsInRegime / closedInRegime.length) * 100).toFixed(1))
          : 0,
      avgNetR:
        closedInRegime.length > 0 ? Number((sumR / closedInRegime.length).toFixed(2)) : 0,
    };
  });

  const layerDefs: Array<{ id: LayerId; title: string }> = [
    { id: 'htf', title: '1. Старшие ТФ' },
    { id: 'structure', title: '2. Структура' },
    { id: 'momentum', title: '3. Импульс' },
    { id: 'derivatives', title: '4. Деривативы' },
    { id: 'orderflow', title: '5. Поток ордеров' },
  ];

  const byLayer: ShadowLayerStat[] = layerDefs.map((ld) => {
    let samples = 0;
    let matchedCount = 0;
    for (const r of closed) {
      const layer = r.layers.find((l) => l.id === ld.id);
      if (!layer || !layer.available || Math.abs(layer.score) < 0.05) continue;
      samples += 1;
      const layerAlignedWithTrade =
        (r.direction === 'LONG' && layer.score > 0) ||
        (r.direction === 'SHORT' && layer.score < 0);
      const tradeWon = (r.netResultR ?? 0) > 0;
      if ((layerAlignedWithTrade && tradeWon) || (!layerAlignedWithTrade && !tradeWon)) {
        matchedCount += 1;
      }
    }
    return {
      layerId: ld.id,
      title: ld.title,
      samples,
      matchedCount,
      matchRatePct: samples > 0 ? Number(((matchedCount / samples) * 100).toFixed(1)) : 0,
    };
  });

  return {
    totalSignals: records.length,
    openSignals,
    closedSignals: closed.length,
    wins,
    losses,
    expired,
    winRatePct,
    wilsonLowPct: wilson.lowPct,
    wilsonHighPct: wilson.highPct,
    avgNetR,
    totalNetR: Number(totalNetR.toFixed(2)),
    profitFactor,
    maxDrawdownR: Number(maxDrawdownR.toFixed(2)),
    brierScore: calibratedCount > 0 ? Number((brierSum / calibratedCount).toFixed(4)) : null,
    calibratedCount,
    byRegime,
    byLayer,
  };
}
