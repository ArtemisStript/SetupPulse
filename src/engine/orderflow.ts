import {
  ORDERBOOK_ROLLING_WINDOW_MS,
  WHALE_MEDIAN_MULTIPLIER,
} from '@/config/setupConfig';
import { TIMEFRAME_CONFIG } from '@/lib/ticker';
import {
  Candle,
  ChainCriterion,
  CriterionStatus,
  DepthBandSample,
  LayerResult,
  OrderFlowSnapshot,
  SetupDirection,
  Timeframe,
  TradeSample,
} from '@/types/setup';

function clamp(val: number, min: number, max: number): number {
  return Math.max(min, Math.min(max, val));
}

export function computeDepthBands(
  bids: Array<[string | number, string | number]>,
  asks: Array<[string | number, string | number]>,
  timestampMs = Date.now()
): DepthBandSample {
  const parsedBids = bids
    .map(([p, q]) => [Number(p), Number(q)] as [number, number])
    .filter(([p, q]) => Number.isFinite(p) && Number.isFinite(q) && p > 0 && q > 0);
  const parsedAsks = asks
    .map(([p, q]) => [Number(p), Number(q)] as [number, number])
    .filter(([p, q]) => Number.isFinite(p) && Number.isFinite(q) && p > 0 && q > 0);

  if (parsedBids.length === 0 || parsedAsks.length === 0) {
    return {
      timestampMs,
      midPrice: 0,
      bidVol01: 0,
      askVol01: 0,
      imbalance01: 0,
      bidVol05: 0,
      askVol05: 0,
      imbalance05: 0,
    };
  }

  const bestBid = Math.max(...parsedBids.map(([p]) => p));
  const bestAsk = Math.min(...parsedAsks.map(([p]) => p));
  const midPrice = (bestBid + bestAsk) / 2;

  const low01 = midPrice * (1 - 0.001);
  const high01 = midPrice * (1 + 0.001);
  const low05 = midPrice * (1 - 0.005);
  const high05 = midPrice * (1 + 0.005);

  const bidVol01 = parsedBids
    .filter(([p]) => p >= low01)
    .reduce((acc, [, q]) => acc + q, 0);
  const askVol01 = parsedAsks
    .filter(([p]) => p <= high01)
    .reduce((acc, [, q]) => acc + q, 0);

  const bidVol05 = parsedBids
    .filter(([p]) => p >= low05)
    .reduce((acc, [, q]) => acc + q, 0);
  const askVol05 = parsedAsks
    .filter(([p]) => p <= high05)
    .reduce((acc, [, q]) => acc + q, 0);

  const tot01 = bidVol01 + askVol01;
  const tot05 = bidVol05 + askVol05;

  const minBidPrice = Math.min(...parsedBids.map(([p]) => p));
  const maxAskPrice = Math.max(...parsedAsks.map(([p]) => p));
  const covered05 =
    (minBidPrice <= low05 && maxAskPrice >= high05) ||
    (parsedBids.length >= 1000 && parsedAsks.length >= 1000);

  return {
    timestampMs,
    midPrice,
    bidVol01: Number(bidVol01.toFixed(4)),
    askVol01: Number(askVol01.toFixed(4)),
    imbalance01: tot01 > 0 ? Number(((bidVol01 - askVol01) / tot01).toFixed(4)) : 0,
    bidVol05: Number(bidVol05.toFixed(4)),
    askVol05: Number(askVol05.toFixed(4)),
    imbalance05: tot05 > 0 ? Number(((bidVol05 - askVol05) / tot05).toFixed(4)) : 0,
    covered05,
  };
}

export function averageDepthBands30s(
  samples: DepthBandSample[],
  nowMs = Date.now()
) {
  const recent = samples.filter(
    (s) => nowMs - s.timestampMs <= ORDERBOOK_ROLLING_WINDOW_MS && s.timestampMs <= nowMs + 5000
  );
  const list = recent.length > 0 ? recent : samples.slice(-1);
  if (list.length === 0) {
    return {
      bidVol01: 0,
      askVol01: 0,
      imbalance01: 0,
      bidVol05: 0,
      askVol05: 0,
      imbalance05: 0,
      sampleCount: 0,
    };
  }

  const n = list.length;
  const sum = list.reduce(
    (acc, s) => ({
      bidVol01: acc.bidVol01 + s.bidVol01,
      askVol01: acc.askVol01 + s.askVol01,
      imbalance01: acc.imbalance01 + s.imbalance01,
      bidVol05: acc.bidVol05 + s.bidVol05,
      askVol05: acc.askVol05 + s.askVol05,
      imbalance05: acc.imbalance05 + s.imbalance05,
    }),
    { bidVol01: 0, askVol01: 0, imbalance01: 0, bidVol05: 0, askVol05: 0, imbalance05: 0 }
  );

  return {
    bidVol01: Number((sum.bidVol01 / n).toFixed(4)),
    askVol01: Number((sum.askVol01 / n).toFixed(4)),
    imbalance01: Number((sum.imbalance01 / n).toFixed(4)),
    bidVol05: Number((sum.bidVol05 / n).toFixed(4)),
    askVol05: Number((sum.askVol05 / n).toFixed(4)),
    imbalance05: Number((sum.imbalance05 / n).toFixed(4)),
    sampleCount: n,
  };
}

export function computeMedian(values: number[]): number {
  if (values.length === 0) return 0;
  const sorted = [...values].sort((a, b) => a - b);
  const mid = Math.floor(sorted.length / 2);
  return sorted.length % 2 === 1
    ? sorted[mid]
    : (sorted[mid - 1] + sorted[mid]) / 2;
}

export function computeNotionalPercentileThreshold(
  trades: TradeSample[],
  percentile = 0.995
): number {
  if (trades.length === 0) return 0;
  const notionals = trades
    .map((t) => t.price * t.qty)
    .filter((v) => Number.isFinite(v) && v > 0)
    .sort((a, b) => a - b);
  if (notionals.length === 0) return 0;
  const idx = Math.min(
    notionals.length - 1,
    Math.ceil(percentile * (notionals.length - 1))
  );
  return notionals[idx];
}

export function computeOrderFlowFromTrades(
  trades: TradeSample[],
  windowMinutes: number,
  _medianMultiplier = WHALE_MEDIAN_MULTIPLIER,
  referenceTrades24h?: TradeSample[]
) {
  if (trades.length === 0) {
    return {
      windowMinutes,
      cvdDelta: 0,
      takerBuyVolume: 0,
      takerSellVolume: 0,
      takerBuySellRatio: 1,
      medianTradeVol: 0,
      whaleThresholdVol: 0,
      largeBuysCount: 0,
      largeSellsCount: 0,
      largeBuyVol: 0,
      largeSellVol: 0,
    };
  }

  const medianTradeVol = computeMedian(trades.map((t) => t.qty));
  const refPool = referenceTrades24h && referenceTrades24h.length > 0 ? referenceTrades24h : trades;
  const whaleThresholdNotional = computeNotionalPercentileThreshold(refPool, 0.995);
  const avgPrice = trades.reduce((acc, t) => acc + t.price, 0) / Math.max(1, trades.length);
  const whaleThresholdVol = avgPrice > 0 ? whaleThresholdNotional / avgPrice : 0;

  let takerBuyVolume = 0;
  let takerSellVolume = 0;
  let largeBuysCount = 0;
  let largeSellsCount = 0;
  let largeBuyVol = 0;
  let largeSellVol = 0;

  for (const t of trades) {
    if (!t.isBuyerMaker) {
      takerBuyVolume += t.qty;
      if (whaleThresholdNotional > 0 && t.price * t.qty >= whaleThresholdNotional) {
        largeBuysCount += 1;
        largeBuyVol += t.qty;
      }
    } else {
      takerSellVolume += t.qty;
      if (whaleThresholdNotional > 0 && t.price * t.qty >= whaleThresholdNotional) {
        largeSellsCount += 1;
        largeSellVol += t.qty;
      }
    }
  }

  return {
    windowMinutes,
    cvdDelta: Number((takerBuyVolume - takerSellVolume).toFixed(4)),
    takerBuyVolume: Number(takerBuyVolume.toFixed(4)),
    takerSellVolume: Number(takerSellVolume.toFixed(4)),
    takerBuySellRatio:
      takerSellVolume > 0 ? Number((takerBuyVolume / takerSellVolume).toFixed(3)) : 1,
    medianTradeVol: Number(medianTradeVol.toFixed(4)),
    whaleThresholdVol: Number(whaleThresholdVol.toFixed(4)),
    largeBuysCount,
    largeSellsCount,
    largeBuyVol: Number(largeBuyVol.toFixed(4)),
    largeSellVol: Number(largeSellVol.toFixed(4)),
  };
}

export function getOrderFlowWindowBounds(
  timeframe: Timeframe,
  targetCandles: Candle[],
  nowMs = Date.now()
): { windowStartMs: number; windowMinutes: number } {
  const durationMs = TIMEFRAME_CONFIG[timeframe]?.durationMs ?? 3_600_000;
  const windowMinutes = Math.max(1, Math.round((durationMs * 2) / 60_000));
  if (targetCandles.length >= 2) {
    return {
      windowStartMs: targetCandles[targetCandles.length - 2].time * 1000,
      windowMinutes,
    };
  }
  if (targetCandles.length === 1) {
    return {
      windowStartMs: targetCandles[0].time * 1000 - durationMs,
      windowMinutes,
    };
  }
  return {
    windowStartMs: nowMs - durationMs * 2,
    windowMinutes,
  };
}

export function buildOrderFlowSnapshot(params: {
  depthSamples: DepthBandSample[];
  trades: TradeSample[];
  timeframe: Timeframe;
  targetCandles: Candle[];
  nowMs?: number;
  bookConfirmedByBacktest?: boolean;
}): OrderFlowSnapshot {
  const {
    depthSamples,
    trades,
    timeframe,
    targetCandles,
    nowMs = Date.now(),
    bookConfirmedByBacktest = false,
  } = params;

  const { windowStartMs, windowMinutes } = getOrderFlowWindowBounds(
    timeframe,
    targetCandles,
    nowMs
  );
  const windowTrades = trades.filter((t) => t.timeMs >= windowStartMs);
  const recentDepth = depthSamples.filter(
    (d) => nowMs - d.timestampMs <= ORDERBOOK_ROLLING_WINDOW_MS
  );
  const rawActiveDepth = recentDepth.length > 0 ? recentDepth : depthSamples.slice(-1);
  const activeDepth = rawActiveDepth.filter((d) => d.covered05 !== false);

  const depthAvg = averageDepthBands30s(activeDepth, nowMs);
  const tradeStats = computeOrderFlowFromTrades(
    windowTrades,
    windowMinutes,
    WHALE_MEDIAN_MULTIPLIER
  );

  const combinedBookImbalance = Number(
    (depthAvg.imbalance01 * 0.6 + depthAvg.imbalance05 * 0.4).toFixed(4)
  );

  return {
    bidVol01: depthAvg.bidVol01,
    askVol01: depthAvg.askVol01,
    imbalance01: depthAvg.imbalance01,
    bidVol05: depthAvg.bidVol05,
    askVol05: depthAvg.askVol05,
    imbalance05: depthAvg.imbalance05,
    bookImbalance: combinedBookImbalance,
    depthSamplesCount: depthAvg.sampleCount,
    ...tradeStats,
    bookConfirmedByBacktest,
    depthHistory30s: activeDepth,
    recentTrades: windowTrades,
    available: depthAvg.sampleCount > 0 || windowTrades.length > 0,
  };
}

/**
 * Построение исторического снимка потока ордеров из свечей Binance klines
 * (поле takerBuyVolume = kline[9]; стакан/ликвидации/крупные сделки отсутствуют в истории).
 */
export function buildHistoricalKlineOrderFlow(
  closedCandles: Candle[],
  timeframe: Timeframe
): OrderFlowSnapshot | null {
  const recent = closedCandles.slice(-2);
  if (
    recent.length === 0 ||
    recent.every((c) => c.takerBuyVolume === undefined || !Number.isFinite(c.takerBuyVolume))
  ) {
    return null;
  }

  const durationMs = TIMEFRAME_CONFIG[timeframe]?.durationMs ?? 3_600_000;
  const windowMinutes = Math.max(1, Math.round((durationMs * recent.length) / 60_000));

  let takerBuyVolume = 0;
  let takerSellVolume = 0;
  for (const c of recent) {
    const buy = Math.max(0, c.takerBuyVolume ?? 0);
    const sell = Math.max(0, c.volume - buy);
    takerBuyVolume += buy;
    takerSellVolume += sell;
  }

  const ratio = takerSellVolume > 0 ? takerBuyVolume / takerSellVolume : 1;

  return {
    bidVol01: 0,
    askVol01: 0,
    imbalance01: 0,
    bidVol05: 0,
    askVol05: 0,
    imbalance05: 0,
    bookImbalance: 0,
    depthSamplesCount: 0,
    windowMinutes,
    cvdDelta: Number((takerBuyVolume - takerSellVolume).toFixed(4)),
    takerBuyVolume: Number(takerBuyVolume.toFixed(4)),
    takerSellVolume: Number(takerSellVolume.toFixed(4)),
    takerBuySellRatio: Number(ratio.toFixed(3)),
    medianTradeVol: 0,
    whaleThresholdVol: 0,
    largeBuysCount: 0,
    largeSellsCount: 0,
    largeBuyVol: 0,
    largeSellVol: 0,
    historicalKlineOnly: true,
    available: true,
  };
}

export function evaluateOrderFlowLayer(
  flow: OrderFlowSnapshot | null | undefined,
  setupDirection: SetupDirection,
  /** Живой снимок (стакан/крупные сделки по WebSocket): показывается как ИНФОРМАЦИЯ с весом 0 и в скор не входит. */
  infoFlow?: OrderFlowSnapshot | null
): LayerResult {
  if (!flow || !flow.available) {
    return {
      id: 'orderflow',
      name: 'Поток ордеров (Стакан / CVD / Крупные)',
      baseWeight: 15,
      effectiveWeight: 0,
      available: false,
      score: 0,
      confidence: 0,
      summary: 'нет данных',
      criteria: [
        {
          id: 'of-nodata',
          layerId: 'orderflow',
          title: 'Поток ордеров',
          weightPct: 0,
          status: 'nodata',
          explanation: 'Нет данных потока ордеров — слой исключён без подстановки нулей',
        },
      ],
    };
  }

  const isLong = setupDirection === 'LONG';
  const ratio = flow.takerBuySellRatio;
  let cvdScore = 0;
  if (ratio >= 1.2) cvdScore = 0.9;
  else if (ratio >= 1.05) cvdScore = 0.45;
  else if (ratio <= 0.8) cvdScore = -0.9;
  else if (ratio <= 0.95) cvdScore = -0.45;

  const cvdAligned = isLong ? cvdScore : -cvdScore;
  const cvdStatus: CriterionStatus =
    cvdAligned >= 0.4 ? 'pass' : cvdAligned >= -0.15 ? 'partial' : 'fail';
  const cvdExp = `Taker Buy/Sell за ${flow.windowMinutes} мин: ${ratio.toFixed(2)} · CVD Δ: ${
    flow.cvdDelta >= 0 ? '+' : ''
  }${flow.cvdDelta.toFixed(2)}`;

  // Исторический режим бэктеста: есть только takerBuyVolume из klines (стакан/ликвидации/крупные сделки — нет истории)
  if (flow.historicalKlineOnly) {
    const infoCriteria: ChainCriterion[] = [];
    if (infoFlow && infoFlow.available && !infoFlow.historicalKlineOnly) {
      const bookInfoScore = clamp(infoFlow.bookImbalance * 2.2, -1, 1);
      const bookInfoAligned = isLong ? bookInfoScore : -bookInfoScore;
      infoCriteria.push({
        id: 'of-book',
        layerId: 'orderflow',
        title: `Дисбаланс стакана (информационно, не входит в скор) (${isLong ? 'Лонг' : 'Шорт'})`,
        weightPct: 0,
        status: bookInfoAligned >= 0.3 ? 'pass' : bookInfoAligned >= -0.15 ? 'partial' : 'fail',
        explanation: `±0.1%: Bids ${infoFlow.bidVol01.toFixed(2)} / Asks ${infoFlow.askVol01.toFixed(2)} · ±0.5%: Bids ${infoFlow.bidVol05.toFixed(2)} / Asks ${infoFlow.askVol05.toFixed(2)} — истории нет, в бэктесте не проверен`,
      });
      const totalLargeInfo = infoFlow.largeBuysCount + infoFlow.largeSellsCount;
      const whaleInfoScore = totalLargeInfo > 0 ? (infoFlow.largeBuysCount - infoFlow.largeSellsCount) / totalLargeInfo : 0;
      const whaleInfoAligned = isLong ? whaleInfoScore : -whaleInfoScore;
      infoCriteria.push({
        id: 'of-whales',
        layerId: 'orderflow',
        title: `Крупные сделки (информационно, не входит в скор) (${isLong ? 'Лонг' : 'Шорт'})`,
        weightPct: 0,
        status: totalLargeInfo === 0 ? 'partial' : whaleInfoAligned >= 0.35 ? 'pass' : whaleInfoAligned >= -0.15 ? 'partial' : 'fail',
        explanation: `${infoFlow.largeBuysCount} покупок / ${infoFlow.largeSellsCount} продаж за ${infoFlow.windowMinutes} мин — истории нет, в бэктесте не проверены`,
      });
    }
    return {
      id: 'orderflow',
      name: 'Поток ордеров (Taker CVD по свечам)',
      baseWeight: 15,
      effectiveWeight: 15,
      available: true,
      score: Number(clamp(cvdScore, -1, 1).toFixed(3)),
      confidence: 0.78,
      summary:
        cvdScore > 0.25
          ? 'Taker Buy доминирует по закрытым свечам'
          : cvdScore < -0.25
            ? 'Taker Sell доминирует по закрытым свечам'
            : 'Taker Buy/Sell сбалансирован',
      criteria: [
        {
          id: 'of-cvd',
          layerId: 'orderflow',
          title: `CVD и Taker Buy/Sell за ${flow.windowMinutes} мин (${isLong ? 'Лонг' : 'Шорт'})`,
          weightPct: 15,
          status: cvdStatus,
          explanation: `${cvdExp} (по закрытым свечам: taker buy volume из klines)`,
        },
        ...infoCriteria,
      ],
    };
  }

  const confirmed = Boolean(flow.bookConfirmedByBacktest);
  const bookWeightPct = confirmed ? 5 : 2.5;
  const cvdWeightPct = confirmed ? 6 : 7.5;
  const whaleWeightPct = confirmed ? 4 : 5.0;

  const imb01Pct = flow.imbalance01 * 100;
  const imb05Pct = flow.imbalance05 * 100;
  const bookScore = clamp(flow.bookImbalance * 2.2, -1, 1);
  const bookAligned = isLong ? bookScore : -bookScore;
  const bookStatus: CriterionStatus =
    bookAligned >= 0.3 ? 'pass' : bookAligned >= -0.15 ? 'partial' : 'fail';
  const bookExp = `Полоса ±0.1%: Bids ${flow.bidVol01.toFixed(2)} / Asks ${flow.askVol01.toFixed(
    2
  )} (${imb01Pct >= 0 ? '+' : ''}${imb01Pct.toFixed(1)}%) · Полоса ±0.5%: Bids ${flow.bidVol05.toFixed(
    2
  )} / Asks ${flow.askVol05.toFixed(2)} (${imb05Pct >= 0 ? '+' : ''}${imb05Pct.toFixed(
    1
  )}%) [ср. 30с${confirmed ? '' : ', вес ×0.5 до бэктеста'}]`;

  const totalLarge = flow.largeBuysCount + flow.largeSellsCount;
  let whaleScore = 0;
  if (totalLarge > 0) {
    whaleScore = (flow.largeBuysCount - flow.largeSellsCount) / totalLarge;
  }
  const whaleAligned = isLong ? whaleScore : -whaleScore;
  const whaleStatus: CriterionStatus =
    totalLarge === 0
      ? 'partial'
      : whaleAligned >= 0.35
        ? 'pass'
        : whaleAligned >= -0.15
          ? 'partial'
          : 'fail';
  const whaleExp = `Крупные сделки за ${flow.windowMinutes} мин (порог ≥ ${WHALE_MEDIAN_MULTIPLIER}× медианы ${flow.medianTradeVol.toFixed(
    3
  )}): ${flow.largeBuysCount} покупок (${flow.largeBuyVol.toFixed(2)}) / ${
    flow.largeSellsCount
  } продаж (${flow.largeSellVol.toFixed(2)})`;

  const totalLayerWeight = bookWeightPct + cvdWeightPct + whaleWeightPct;
  const score = clamp(
    (bookScore * bookWeightPct + cvdScore * cvdWeightPct + whaleScore * whaleWeightPct) /
      totalLayerWeight,
    -1,
    1
  );

  const criteria: ChainCriterion[] = [
    {
      id: 'of-book',
      layerId: 'orderflow',
      title: `Дисбаланс стакана ±0.1% / ±0.5% (${isLong ? 'Лонг' : 'Шорт'})`,
      weightPct: bookWeightPct,
      status: bookStatus,
      explanation: bookExp,
    },
    {
      id: 'of-cvd',
      layerId: 'orderflow',
      title: `CVD и Taker Buy/Sell за ${flow.windowMinutes} мин (${isLong ? 'Лонг' : 'Шорт'})`,
      weightPct: cvdWeightPct,
      status: cvdStatus,
      explanation: cvdExp,
    },
    {
      id: 'of-whales',
      layerId: 'orderflow',
      title: `Крупные сделки за ${flow.windowMinutes} мин (${isLong ? 'Лонг' : 'Шорт'})`,
      weightPct: whaleWeightPct,
      status: whaleStatus,
      explanation: whaleExp,
    },
  ];

  const summary =
    score > 0.25
      ? 'Поток ордеров подтверждает агрессию покупателей'
      : score < -0.25
        ? 'Поток ордеров подтверждает давление продавцов'
        : 'Поток ордеров сбалансирован';

  return {
    id: 'orderflow',
    name: 'Поток ордеров (Стакан / CVD / Крупные)',
    baseWeight: 15,
    effectiveWeight: 15,
    available: true,
    score: Number(score.toFixed(3)),
    confidence: 0.88,
    summary,
    criteria,
  };
}
