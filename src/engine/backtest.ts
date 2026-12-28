import {
  HTF_WINDOW_CANDLES,
  ROUND_TRIP_COST_PCT,
  SLIPPAGE_RATE,
  TAKER_FEE_RATE,
  TARGET_WINDOW_CANDLES,
} from '@/config/setupConfig';
import { TIMEFRAME_CONFIG } from '@/lib/ticker';
import {
  BacktestMode,
  BacktestReport,
  BacktestTrade,
  BaselineMetrics,
  Candle,
  DerivativesSnapshot,
  FundingHistoryPoint,
  HistoricalBucketStat,
  HoldoutMetrics,
  LayerCoverageInfo,
  MonthlyBreakdownRow,
  OiHistoryPoint,
  SetupDirection,
  Timeframe,
  WilsonInterval,
} from '@/types/setup';
import { evaluateSetup, getProbabilityBucket } from './evaluator';
import { buildStage27BacktestSummary } from './stage27Integration';
import type { BarLayerScores } from './predictivePower';
import { calculateATR, calculateEMA, findSwingPoints } from './indicators';
import { buildHistoricalKlineOrderFlow } from './orderflow';
import { RULES_VERSION_NOTE } from '@/config/rulesVersion';
import { calculateStopAndTarget } from './risk';

const MAX_HOLD_BARS = 48;
const HOLDOUT_MONTHS = 2;

/**
 * Доверительный интервал Уилсона 95% для доли успехов (винрейта).
 */
export function computeWilsonCI(wins: number, total: number, z = 1.959964): WilsonInterval {
  if (total <= 0) return { lowPct: 0, highPct: 0 };
  const p = wins / total;
  const z2 = z * z;
  const denom = 1 + z2 / total;
  const center = (p + z2 / (2 * total)) / denom;
  const half = (z * Math.sqrt((p * (1 - p)) / total + z2 / (4 * total * total))) / denom;
  return {
    lowPct: Number((Math.max(0, center - half) * 100).toFixed(1)),
    highPct: Number((Math.min(1, center + half) * 100).toFixed(1)),
  };
}

/**
 * Brier Score = 1/N * sum((p_i - y_i)^2), где p_i in [0, 1], y_i in {0, 1}.
 */
export function computeBrierScore(
  predictions: Array<{ probPct: number; won: boolean }>
): number | null {
  if (predictions.length === 0) return null;
  let sumSq = 0;
  for (const item of predictions) {
    const p = Math.max(0, Math.min(1, item.probPct / 100));
    const y = item.won ? 1 : 0;
    sumSq += (p - y) ** 2;
  }
  return Number((sumSq / predictions.length).toFixed(4));
}

/**
 * Изотоническая регрессия (Pool Adjacent Violators) строго по train-окнам.
 */
export function fitIsotonicCalibration(
  trainTrades: Array<{ rawProb: number; won: boolean }>
): HistoricalBucketStat[] {
  const bucketDefs: Array<{
    bucket: '50-60' | '60-70' | '70-80' | '80+';
    mid: number;
  }> = [
    { bucket: '50-60', mid: 55 },
    { bucket: '60-70', mid: 65 },
    { bucket: '70-80', mid: 75 },
    { bucket: '80+', mid: 85 },
  ];

  const blocks = bucketDefs.map((def) => {
    const matched = trainTrades.filter(
      (t) => getProbabilityBucket(Math.max(50, t.rawProb)) === def.bucket
    );
    const count = matched.length;
    const wins = matched.filter((t) => t.won).length;
    const winRate = count > 0 ? (wins / count) * 100 : def.mid;
    return {
      bucket: def.bucket,
      mid: def.mid,
      count,
      wins,
      winRate,
      weight: Math.max(1, count),
      calibrated: winRate,
    };
  });

  // PAV: обеспечиваем неубывание калиброванной вероятности по корзинам
  const pav = blocks.map((b) => ({
    start: blocks.indexOf(b),
    end: blocks.indexOf(b),
    value: b.count > 0 ? b.winRate : b.mid,
    weight: b.count > 0 ? b.count : 0.1,
  }));

  let idx = 0;
  while (idx < pav.length - 1) {
    if (pav[idx].value > pav[idx + 1].value) {
      const totalW = pav[idx].weight + pav[idx + 1].weight;
      const mergedVal =
        (pav[idx].value * pav[idx].weight + pav[idx + 1].value * pav[idx + 1].weight) /
        totalW;
      pav.splice(idx, 2, {
        start: pav[idx].start,
        end: pav[idx + 1].end,
        value: mergedVal,
        weight: totalW,
      });
      if (idx > 0) idx -= 1;
    } else {
      idx += 1;
    }
  }

  for (const seg of pav) {
    for (let k = seg.start; k <= seg.end; k++) {
      blocks[k].calibrated = seg.value;
    }
  }

  return blocks.map((b) => ({
    bucket: b.bucket,
    count: b.count,
    wins: b.wins,
    winRatePct: Number(b.winRate.toFixed(1)),
    avgR: 0,
    expectedMidPct: b.mid,
    calibratedPct: Number(Math.max(5, Math.min(95, b.calibrated)).toFixed(1)),
  }));
}

export function applyIsotonicCalibration(
  rawProb: number,
  buckets: HistoricalBucketStat[]
): number {
  const key = getProbabilityBucket(Math.max(50, rawProb));
  const hit = buckets.find((b) => b.bucket === key);
  if (!hit || hit.count < 30) return rawProb;
  return hit.calibratedPct;
}

/**
 * Без заглядывания в будущее: возвращает только полностью закрытые свечи старшего ТФ
 * на момент закрытия сигнальной свечи (htf.time + htfDurationSec <= signalCloseTimeSec).
 */
export function filterClosedHigherTimeframeCandles(
  htfCandles: Candle[] | null,
  htfDurationSec: number,
  signalCloseTimeSec: number
): Candle[] | null {
  if (!htfCandles || htfCandles.length === 0) return null;
  const closed = htfCandles.filter((c) => c.time + htfDurationSec <= signalCloseTimeSec);
  return closed.length > 0 ? closed : null;
}

/**
 * Сравнение матожиданий на сделку (стратегия против базовой линии): разность средних и её стандартная ошибка (Уэлч).
 * 'beats' — только при n_стратегии >= 30 и нижней границе односторонней 95% оценки разности > 0.
 */
export function compareExpectancies(
  strategyR: number[],
  baselineR: number[]
): { diffR: number; seR: number; zScore: number; verdict: 'beats' | 'not_beats' | 'insufficient' } {
  const mean = (a: number[]) => (a.length ? a.reduce((s, v) => s + v, 0) / a.length : 0);
  const variance = (a: number[]) => {
    if (a.length < 2) return 0;
    const m = mean(a);
    return a.reduce((s, v) => s + (v - m) * (v - m), 0) / (a.length - 1);
  };
  if (strategyR.length < 2 || baselineR.length < 2) {
    return { diffR: 0, seR: 0, zScore: 0, verdict: 'insufficient' };
  }
  const diff = mean(strategyR) - mean(baselineR);
  const se = Math.sqrt(variance(strategyR) / strategyR.length + variance(baselineR) / baselineR.length);
  const z = se > 0 ? diff / se : 0;
  const verdict = strategyR.length < 30 ? 'insufficient' : diff - 1.645 * se > 0 ? 'beats' : 'not_beats';
  return { diffR: Number(diff.toFixed(3)), seR: Number(se.toFixed(3)), zScore: Number(z.toFixed(2)), verdict };
}

/**
 * Симуляция одной сделки:
 * - Вход на открытии следующей свечи (signalBarIdx + 1)
 * - Если стоп и тейк внутри одной свечи — стоп срабатывает первым
 * - Учёт комиссий, проскальзывания, 8ч фандинга за время удержания и таймаута.
 */
export function simulateTradeExecution(params: {
  candles: Candle[];
  signalBarIdx: number;
  direction: SetupDirection;
  stopLoss: number;
  takeProfit: number;
  fundingHistory: FundingHistoryPoint[];
  maxHoldBars?: number;
  /** Цена сигнальной свечи (close): нужна, чтобы корректно посчитать убыток при гэпе через стоп. */
  signalPrice?: number;
}): {
  exitBarIdx: number;
  entryTime: number;
  exitTime: number;
  entryPrice: number;
  exitPrice: number;
  outcome: 'WIN' | 'LOSS' | 'TIMEOUT';
  grossR: number;
  costR: number;
  fundingR: number;
  resultR: number;
  gapStop?: boolean;
} | null {
  const {
    candles,
    signalBarIdx,
    direction,
    stopLoss,
    takeProfit,
    fundingHistory,
    maxHoldBars = MAX_HOLD_BARS,
    signalPrice,
  } = params;

  const entryBarIdx = signalBarIdx + 1;
  if (entryBarIdx >= candles.length) return null;

  const entryBar = candles[entryBarIdx];
  const entryPrice = entryBar.open;
  const isLong = direction === 'LONG';

  // Гэп через стоп: открытие следующей свечи уже за стопом. Раньше такая сделка молча выбрасывалась
  // (смещение выживших: отсеивались мгновенные убытки). Теперь это убыток −1R плюс издержки.
  if ((isLong && stopLoss >= entryPrice) || (!isLong && stopLoss <= entryPrice)) {
    const planned = Math.abs((signalPrice ?? entryPrice) - stopLoss);
    if (planned <= 0) return null;
    const gapRiskPct = planned / entryPrice;
    const gapCostR = Number((ROUND_TRIP_COST_PCT / gapRiskPct).toFixed(3));
    return {
      exitBarIdx: entryBarIdx,
      entryTime: entryBar.time,
      exitTime: entryBar.time,
      entryPrice,
      exitPrice: entryPrice,
      outcome: 'LOSS',
      grossR: -1,
      costR: gapCostR,
      fundingR: 0,
      resultR: Number((-1 - gapCostR).toFixed(3)),
      gapStop: true,
    };
  }

  const riskDist = Math.abs(entryPrice - stopLoss);
  const riskPct = riskDist / entryPrice;
  if (riskPct <= 0) return null;

  const lastScanIdx = Math.min(candles.length - 1, entryBarIdx + maxHoldBars - 1);
  let exitBarIdx = lastScanIdx;
  let exitPrice = candles[lastScanIdx].close;
  let outcome: 'WIN' | 'LOSS' | 'TIMEOUT' = 'TIMEOUT';

  for (let i = entryBarIdx; i <= lastScanIdx; i++) {
    const bar = candles[i];
    const hitStop = isLong ? bar.low <= stopLoss : bar.high >= stopLoss;
    const hitTake = isLong ? bar.high >= takeProfit : bar.low <= takeProfit;

    // Если стоп и тейк внутри одной свечи — стоп срабатывает первым!
    if (hitStop) {
      exitBarIdx = i;
      exitPrice = stopLoss;
      outcome = 'LOSS';
      break;
    }
    if (hitTake) {
      exitBarIdx = i;
      exitPrice = takeProfit;
      outcome = 'WIN';
      break;
    }
  }

  const entryTime = entryBar.time;
  const exitTime = candles[exitBarIdx].time;

  // Суммируем фандинг за все 8-часовые отсечки в окне (entryTime, exitTime]
  let fundingPctSigned = 0;
  for (const f of fundingHistory) {
    if (f.time > entryTime && f.time <= exitTime) {
      fundingPctSigned += isLong ? -f.rate : f.rate;
    }
  }

  const rawMove = isLong ? exitPrice - entryPrice : entryPrice - exitPrice;
  const grossR = Number((rawMove / riskDist).toFixed(3));
  const costR = Number((ROUND_TRIP_COST_PCT / riskPct).toFixed(3));
  const fundingR = Number((fundingPctSigned / riskPct).toFixed(3));
  const resultR = Number((grossR - costR + fundingR).toFixed(3));

  return {
    exitBarIdx,
    entryTime,
    exitTime,
    entryPrice,
    exitPrice,
    outcome,
    grossR,
    costR,
    fundingR,
    resultR,
  };
}

function summarizeResults(results: Array<{ resultR: number; outcome: string }>): {
  tradesCount: number;
  wins: number;
  winRatePct: number;
  wilson95: WilsonInterval;
  avgR: number;
  expectancyR: number;
  totalR: number;
  profitFactor: number;
  maxDrawdownR: number;
} {
  const n = results.length;
  if (n === 0) {
    return {
      tradesCount: 0,
      wins: 0,
      winRatePct: 0,
      wilson95: { lowPct: 0, highPct: 0 },
      avgR: 0,
      expectancyR: 0,
      totalR: 0,
      profitFactor: 0,
      maxDrawdownR: 0,
    };
  }

  let wins = 0;
  let grossProfit = 0;
  let grossLoss = 0;
  let equity = 0;
  let peak = 0;
  let maxDd = 0;

  for (const r of results) {
    if (r.resultR > 0) {
      wins += 1;
      grossProfit += r.resultR;
    } else {
      grossLoss += Math.abs(r.resultR);
    }
    equity += r.resultR;
    if (equity > peak) peak = equity;
    const dd = peak - equity;
    if (dd > maxDd) maxDd = dd;
  }

  const avgR = Number((equity / n).toFixed(3));
  const profitFactor =
    grossLoss > 0
      ? Number((grossProfit / grossLoss).toFixed(2))
      : grossProfit > 0
        ? 99.9
        : 0;

  return {
    tradesCount: n,
    wins,
    winRatePct: Number(((wins / n) * 100).toFixed(1)),
    wilson95: computeWilsonCI(wins, n),
    avgR,
    expectancyR: avgR,
    totalR: Number(equity.toFixed(2)),
    profitFactor,
    maxDrawdownR: Number(maxDd.toFixed(2)),
  };
}

function mulberry32(seed: number) {
  let a = seed >>> 0;
  return function () {
    a |= 0;
    a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

/** Количество элементов отсортированного по времени массива с time <= t (бинарный поиск). */
function upperBoundByTime(arr: Array<{ time: number }>, t: number): number {
  let lo = 0;
  let hi = arr.length;
  while (lo < hi) {
    const mid = (lo + hi) >> 1;
    if (arr[mid].time <= t) lo = mid + 1;
    else hi = mid;
  }
  return lo;
}

/** Последние `n` точек с time <= t (без полного фильтра по всей истории на каждом баре). */
function sliceUpToTime<T extends { time: number }>(arr: T[], t: number, n: number): T[] {
  const end = upperBoundByTime(arr, t);
  return arr.slice(Math.max(0, end - n), end);
}

/** Окно истории L/S для нормализации: ТО ЖЕ, что в live (500 пятиминутных точек). */
const LS_HISTORY_POINTS = 500;

function buildDerivativesSnapshotAt(
  barTimeSec: number,
  fundingHistory: FundingHistoryPoint[],
  oiHistory: OiHistoryPoint[]
): DerivativesSnapshot | null {
  let latestFunding: FundingHistoryPoint | null = null;
  for (let i = fundingHistory.length - 1; i >= 0; i--) {
    if (fundingHistory[i].time <= barTimeSec) {
      latestFunding = fundingHistory[i];
      break;
    }
  }

  const pastOi = sliceUpToTime(oiHistory, barTimeSec, LS_HISTORY_POINTS);
  if (!latestFunding && pastOi.length < 2) return null;

  let openInterest: number | null = null;
  let oiChangePct: number | null = null;
  let longShortRatio: number | null = null;

  if (pastOi.length >= 2) {
    const cur = pastOi[pastOi.length - 1];
    const prev = pastOi[Math.max(0, pastOi.length - 4)];
    openInterest = cur.sumOpenInterest;
    if (prev.sumOpenInterest > 0) {
      oiChangePct = Number(
        (((cur.sumOpenInterest - prev.sumOpenInterest) / prev.sumOpenInterest) * 100).toFixed(2)
      );
    }
    longShortRatio = cur.longShortRatio ?? null;
  }

  // Раньше история L/S в бэктесте не передавалась → слой L/S всегда давал 0, а в live нормализовался по перцентилю.
  const lsHistory = pastOi
    .map((o) => o.longShortRatio)
    .filter((v): v is number => typeof v === 'number' && Number.isFinite(v) && v > 0);

  return {
    fundingRate: latestFunding ? latestFunding.rate : null,
    fundingIntervalHours: 8,
    openInterest,
    oiChangePct,
    longShortRatio,
    lsHistory30d: lsHistory,
    longLiquidationUsd15m: 0,
    shortLiquidationUsd15m: 0,
    liquidationEventsCount: 0,
  };
}

export interface RunBacktestParams {
  symbol: string;
  timeframe: Timeframe;
  mode: BacktestMode;
  months?: number;
  targetCandles: Candle[];
  h1Candles: Candle[] | null;
  h4Candles: Candle[] | null;
  d1Candles: Candle[] | null;
  fundingHistory?: FundingHistoryPoint[];
  oiHistory?: OiHistoryPoint[];
  hasVisionMetrics?: boolean;
  /** Оценить отложенную выборку проверки предсказательной силы. Только через защищённый маршрут (один раз на версию правил). */
  evaluateHoldout?: boolean;
}

export function runWalkForwardBacktest(params: RunBacktestParams): BacktestReport {
  const {
    symbol,
    timeframe,
    mode,
    months = 12,
    targetCandles,
    h1Candles,
    h4Candles,
    d1Candles,
    fundingHistory = [],
    oiHistory = [],
    hasVisionMetrics = false,
  } = params;

  const tfDurationSec = Math.round(
    (TIMEFRAME_CONFIG[timeframe]?.durationMs ?? 3_600_000) / 1000
  );

  // Определяем покрытие слоёв для таблицы аудита
  const hasTakerKline = targetCandles.some(
    (c) => c.takerBuyVolume !== undefined && Number.isFinite(c.takerBuyVolume)
  );
  const hasFunding = fundingHistory.length > 0;
  const hasOiAndLs = oiHistory.length >= 2;

  const layerCoverage: LayerCoverageInfo[] = [
    {
      layerName: 'Тренд старших ТФ (H4 / D1, 20%)',
      hasHistory: Boolean(h4Candles?.length || d1Candles?.length),
      source: 'Binance Futures REST klines (4h, 1d)',
      usageNote: 'Активен. Только полностью закрытые свечи на момент сигнала',
    },
    {
      layerName: 'Структура и ликвидность (20%)',
      hasHistory: targetCandles.length >= 60,
      source: `Binance Futures REST klines (${timeframe})`,
      usageNote: 'Активен. Свинги подтверждаются строго после N баров справа',
    },
    {
      layerName: 'Моментум и волатильность (10%)',
      hasHistory: targetCandles.length >= 60,
      source: `Binance Futures REST klines (${timeframe})`,
      usageNote: 'Активен. RSI(14), MACD, Rolling VWAP, ATR(14)',
    },
    {
      layerName: 'Деривативы — Funding Rate',
      hasHistory: hasFunding,
      source: 'Binance Futures REST /fapi/v1/fundingRate',
      usageNote:
        mode === 'price_only'
          ? 'Отключён в режиме Price-only (учитывается только в издержках удержания)'
          : hasFunding
            ? 'Активен в режиме Full + начисление фандинга каждые 8ч'
            : 'Нет истории',
    },
    {
      layerName: 'Деривативы — OI и Long/Short Ratio',
      hasHistory: hasOiAndLs,
      source: hasVisionMetrics
        ? 'Архив data.binance.vision (futures/um/daily/metrics)'
        : 'Binance Futures REST (~30 дней)',
      usageNote:
        mode === 'price_only'
          ? 'Отключён в режиме Price-only (нули не подставляются)'
          : hasOiAndLs
            ? 'Активен в режиме Full строго на периоде наличия метрик'
            : 'Нет истории',
    },
    {
      layerName: 'Поток ордеров — Taker Buy/Sell и CVD',
      hasHistory: hasTakerKline,
      source: 'Поле taker_buy_base_asset_volume (kline[9])',
      usageNote:
        mode === 'price_only'
          ? 'Отключён в режиме Price-only'
          : hasTakerKline
            ? 'Активен в режиме Full (текущая + предыдущая закрытая свеча)'
            : 'Нет истории',
    },
    {
      layerName: 'Поток ордеров — Стакан, ликвидации, крупные сделки',
      hasHistory: false,
      source: 'Только live WebSocket (depth20, forceOrder, aggTrade)',
      usageNote: 'Нет истории — в бэктест не входят',
    },
  ];

  // В режиме Full обрезаем окно строго до периода, где присутствуют ВСЕ исторические данные (без подстановки нулей!)
  let workingCandles = [...targetCandles];
  if (mode === 'full') {
    if (!hasFunding || !hasOiAndLs || !hasTakerKline) {
      workingCandles = [];
    } else {
      const minFullStart = Math.max(
        targetCandles[0]?.time ?? 0,
        fundingHistory[0].time,
        oiHistory[0].time
      );
      const maxFullEnd = Math.min(
        targetCandles[targetCandles.length - 1]?.time ?? 0,
        oiHistory[oiHistory.length - 1].time + 86400
      );
      workingCandles = targetCandles.filter(
        (c) => c.time >= minFullStart && c.time <= maxFullEnd
      );
    }
  }

  // Прогрев = окно индикаторов live (600 свечей), чтобы с первой оценённой свечи EMA/RSI/ATR были прогреты так же, как в live.
  // Для коротких тестовых наборов — не более 25% длины.
  const WARMUP_BARS = Math.min(TARGET_WINDOW_CANDLES, Math.max(80, Math.floor(workingCandles.length * 0.25)));
  // Покрытие считается от первой ОЦЕНЁННОЙ свечи (прогрев в покрытие не входит)
  const coverageStart = workingCandles[Math.min(WARMUP_BARS, Math.max(0, workingCandles.length - 1))]?.time ?? null;
  const coverageEnd = workingCandles[workingCandles.length - 1]?.time ?? null;
  const coverageDays =
    coverageStart && coverageEnd
      ? Math.max(1, Math.round((coverageEnd - coverageStart) / 86400))
      : 0;

  // Разделение на pre-holdout (первые ~10 мес.) и отложенную выборку Holdout (последние 2 месяца)
  const holdoutCutoffSec =
    coverageEnd !== null ? coverageEnd - HOLDOUT_MONTHS * 30 * 86400 : 0;
  let holdoutStartIdx = workingCandles.findIndex((c) => c.time >= holdoutCutoffSec);
  if (holdoutStartIdx < WARMUP_BARS + 20) {
    holdoutStartIdx = Math.max(
      WARMUP_BARS + 10,
      Math.floor(workingCandles.length * 0.82)
    );
  }

  // Генерируем сырые сигналы по барам (строго без заглядывания в будущее, 1 позиция на символ)
  interface RawSignalCandidate {
    barIdx: number;
    entryTime: number;
    exitTime: number;
    direction: SetupDirection;
    rawProb: number;
    entryPrice: number;
    exitPrice: number;
    outcome: 'WIN' | 'LOSS' | 'TIMEOUT';
    grossR: number;
    costR: number;
    fundingR: number;
    resultR: number;
    isHoldout: boolean;
  stopDistancePct?: number;
  }

  const allCandidates: RawSignalCandidate[] = [];
  let busyUntilBarIdx = -1;
  let eligibleBarsOos = 0;

  const atrAll = calculateATR(workingCandles, 14);

  // Скоры настоящего движка по КАЖДОМУ бару (включая бары внутри открытой сделки) — для проверки предсказательной силы
  const engineBars: BarLayerScores[] = [];

  for (let i = WARMUP_BARS; i < workingCandles.length - 2; i++) {
    const isBusy = i <= busyUntilBarIdx;
    if (!isBusy && i >= Math.floor(holdoutStartIdx * 0.5)) {
      eligibleBarsOos += 1;
    }

    // Окно индикаторов ограничено так же, как в live и в теневом воркере (иначе EMA/RSI/ATR прогреты по-разному)
    const slice = workingCandles.slice(Math.max(0, i + 1 - TARGET_WINDOW_CANDLES), i + 1);
    const signalBar = slice[slice.length - 1];
    const signalCloseTimeSec = signalBar.time + tfDurationSec;

    // Только полностью закрытые свечи старших ТФ на момент закрытия сигнальной свечи!
    const tail = (c: Candle[] | null, n: number) => (c ? c.slice(-n) : null);
    const closedH1 = tail(filterClosedHigherTimeframeCandles(h1Candles, 3600, signalCloseTimeSec), 200);
    const closedH4 = tail(filterClosedHigherTimeframeCandles(h4Candles, 14400, signalCloseTimeSec), HTF_WINDOW_CANDLES);
    const closedD1 = tail(filterClosedHigherTimeframeCandles(d1Candles, 86400, signalCloseTimeSec), HTF_WINDOW_CANDLES);

    const derivSnap =
      mode === 'full'
        ? buildDerivativesSnapshotAt(signalCloseTimeSec, fundingHistory, oiHistory)
        : null;
    const flowSnap =
      mode === 'full' ? buildHistoricalKlineOrderFlow(slice, timeframe) : null;

    const evalRes = evaluateSetup(
      {
        symbol,
        timeframe,
        targetCandles: slice,
        h1Candles: closedH1,
        h4Candles: closedH4,
        d1Candles: closedD1,
        priceChange24hPct: 0,
        livePrice: signalBar.close,
        lastCandleClosed: true,
        wsConnected: true,
        oiHistory: mode === 'full' ? sliceUpToTime(oiHistory, signalCloseTimeSec, 60) : null,
        derivatives: derivSnap,
        orderFlow: flowSnap,
        evaluationMode: mode,
      },
      signalCloseTimeSec * 1000
    );

    // Захват скоров движка по бару (знак: лонг +, шорт −; шкала −100…+100)
    {
      const ls = (id: string): number | undefined => {
        const l = evalRes.layers.find((x) => x.id === id);
        return l && l.available ? Number((l.score * 100).toFixed(2)) : undefined;
      };
      engineBars.push({
        time: signalCloseTimeSec * 1000,
        barIndex: i,
        mode: mode === 'price_only' ? 'Price-only' : 'Full',
        atr14: atrAll[i] || 0,
        layers: {
          engine_htf: ls('htf'),
          engine_structure: ls('structure'),
          engine_momentum: ls('momentum'),
          engine_flow: ls('orderflow'),
        },
        compositeScore: evalRes.longProb - evalRes.shortProb,
      });
    }

    if (isBusy) continue;
    if (evalRes.verdict !== 'LONG' && evalRes.verdict !== 'SHORT') continue;
    if (!evalRes.levels) continue;

    // Вход на открытии следующей свечи (i + 1) с тем же структурным стопом/тейком
    const nextOpen = workingCandles[i + 1].open;
    const atr = atrAll[i] || nextOpen * 0.01;
    const stopTarget = calculateStopAndTarget({
      direction: evalRes.verdict,
      entry: nextOpen,
      swingHigh: evalRes.levels.swingHigh,
      swingLow: evalRes.levels.swingLow,
      atr,
      upsideTarget:
        evalRes.verdict === 'LONG' ? evalRes.levels.takeProfit : evalRes.levels.swingHigh + atr * 2,
      downsideTarget:
        evalRes.verdict === 'SHORT' ? evalRes.levels.takeProfit : evalRes.levels.swingLow - atr * 2,
    });

    if (stopTarget.netRR < 2.0) continue;

    const exec = simulateTradeExecution({
      candles: workingCandles,
      signalBarIdx: i,
      direction: evalRes.verdict,
      stopLoss: stopTarget.stopLoss,
      takeProfit: stopTarget.takeProfit,
      fundingHistory,
      signalPrice: signalBar.close,
    });

    if (!exec) continue;

    busyUntilBarIdx = exec.exitBarIdx;
    allCandidates.push({
      barIdx: i,
      entryTime: exec.entryTime,
      exitTime: exec.exitTime,
      direction: evalRes.verdict,
      rawProb: evalRes.probability,
      entryPrice: exec.entryPrice,
      exitPrice: exec.exitPrice,
      outcome: exec.outcome,
      grossR: exec.grossR,
      costR: exec.costR,
      fundingR: exec.fundingR,
      resultR: exec.resultR,
      isHoldout: i >= holdoutStartIdx,
    });
  }

  // Walk-forward: первая половина pre-holdout = train, вторая половина pre-holdout = OOS test;
  // последние 2 месяца = строгий Holdout!
  const preHoldout = allCandidates.filter((c) => !c.isHoldout);
  const holdoutCandidates = allCandidates.filter((c) => c.isHoldout);

  const wfSplitIdx = Math.floor(preHoldout.length * 0.5);
  const trainCandidates = preHoldout.slice(0, wfSplitIdx);
  const oosCandidates = preHoldout.slice(wfSplitIdx);

  // Обучаем изотоническую регрессию ТОЛЬКО на trainCandidates (никогда на OOS или Holdout!)
  const wfBuckets = fitIsotonicCalibration(
    trainCandidates.map((t) => ({ rawProb: t.rawProb, won: t.resultR > 0 }))
  );

  // Для финальной калибровки Holdout (и живой торговли) обучаем на всём preHoldout (первые 10 мес.)
  const fullTrainBuckets = fitIsotonicCalibration(
    preHoldout.map((t) => ({ rawProb: t.rawProb, won: t.resultR > 0 }))
  );

  let equityR = 0;
  const oosTrades: BacktestTrade[] = oosCandidates.map((c) => {
    const calProb = applyIsotonicCalibration(c.rawProb, wfBuckets);
    equityR = Number((equityR + c.resultR).toFixed(3));
    return {
      entryTime: c.entryTime,
      exitTime: c.exitTime,
      symbol,
      timeframe,
      direction: c.direction,
      rawProb: c.rawProb,
      calibratedProb: calProb,
      entryPrice: c.entryPrice,
      exitPrice: c.exitPrice,
      outcome: c.outcome,
      grossR: c.grossR,
      costR: c.costR,
      fundingR: c.fundingR,
      resultR: c.resultR,
      equityR,
      isHoldout: false,
    };
  });

  // Считаем статистику по корзинам на OOS-сделках
  const bucketKeys: Array<'50-60' | '60-70' | '70-80' | '80+'> = [
    '50-60',
    '60-70',
    '70-80',
    '80+',
  ];
  const buckets: HistoricalBucketStat[] = bucketKeys.map((bk) => {
    // Калибровка в таблице обучена ТОЛЬКО на train-сделках: раньше брался fullTrainBuckets (train + OOS),
    // и «калиброванная вероятность» рядом с OOS-винрейтом содержала утечку из тех же OOS-сделок.
    const base = wfBuckets.find((b) => b.bucket === bk)!;
    const inOos = oosTrades.filter(
      (t) => getProbabilityBucket(Math.max(50, t.rawProb)) === bk
    );
    const count = inOos.length;
    const wins = inOos.filter((t) => t.resultR > 0).length;
    const avgBucketR =
      count > 0
        ? Number((inOos.reduce((s, t) => s + t.resultR, 0) / count).toFixed(2))
        : 0;
    return {
      bucket: bk,
      count,
      wins,
      winRatePct: count > 0 ? Number(((wins / count) * 100).toFixed(1)) : 0,
      avgR: avgBucketR,
      expectedMidPct: base.expectedMidPct,
      calibratedPct: base.calibratedPct,
    };
  });

  const oosSummary = summarizeResults(oosTrades);
  const totalFundingR = Number(
    oosTrades.reduce((s, t) => s + t.fundingR, 0).toFixed(2)
  );
  const brierScoreRaw = computeBrierScore(
    oosTrades.map((t) => ({ probPct: t.rawProb, won: t.resultR > 0 }))
  );
  const brierScoreCalibrated = computeBrierScore(
    oosTrades.map((t) => ({ probPct: t.calibratedProb, won: t.resultR > 0 }))
  );

  // Отложенная выборка (последние 2 месяца — Holdout)
  const holdoutTrades: BacktestTrade[] = holdoutCandidates.map((c) => {
    const calProb = applyIsotonicCalibration(c.rawProb, fullTrainBuckets);
    return {
      entryTime: c.entryTime,
      exitTime: c.exitTime,
      symbol,
      timeframe,
      direction: c.direction,
      rawProb: c.rawProb,
      calibratedProb: calProb,
      entryPrice: c.entryPrice,
      exitPrice: c.exitPrice,
      outcome: c.outcome,
      grossR: c.grossR,
      costR: c.costR,
      fundingR: c.fundingR,
      resultR: c.resultR,
      equityR: 0,
      isHoldout: true,
    };
  });
  const holdoutSum = summarizeResults(holdoutTrades);
  const holdout: HoldoutMetrics = {
    periodStart: workingCandles[holdoutStartIdx]?.time ?? null,
    periodEnd: coverageEnd,
    months: HOLDOUT_MONTHS,
    tradesCount: holdoutSum.tradesCount,
    winRatePct: holdoutSum.winRatePct,
    wilson95: holdoutSum.wilson95,
    avgR: holdoutSum.avgR,
    expectancyR: holdoutSum.expectancyR,
    totalR: holdoutSum.totalR,
    profitFactor: holdoutSum.profitFactor,
    maxDrawdownR: holdoutSum.maxDrawdownR,
    brierScoreRaw: computeBrierScore(
      holdoutTrades.map((t) => ({ probPct: t.rawProb, won: t.resultR > 0 }))
    ),
    brierScoreCalibrated: computeBrierScore(
      holdoutTrades.map((t) => ({ probPct: t.calibratedProb, won: t.resultR > 0 }))
    ),
  };

  // --- БЕЙЗЛАЙНЫ (на том же OOS-окне) ---
  const oosWindowStartIdx =
    oosTrades.length > 0
      ? Math.max(WARMUP_BARS, workingCandles.findIndex((c) => c.time >= oosTrades[0].entryTime) - 1)
      : Math.floor(holdoutStartIdx * 0.5);
  const oosWindowEndIdx = holdoutStartIdx;

  // 1. Случайный вход с теми же правилами стопа/тейка и той же частотой сделок
  const entryProbPerBar = Math.min(
    0.9,
    Math.max(0.01, (oosTrades.length + holdoutTrades.length) / Math.max(1, eligibleBarsOos))
  );
  const MC_RUNS = 15;
  const pooledRandomR: number[] = [];
  const mcStats: Array<ReturnType<typeof summarizeResults>> = [];
  for (let run = 0; run < MC_RUNS; run++) {
    const rng = mulberry32(1337 + run * 97);
    const simRes: Array<{ resultR: number; outcome: string }> = [];
    let busy = -1;
    for (let i = oosWindowStartIdx; i < oosWindowEndIdx - 2; i++) {
      if (i <= busy) continue;
      if (rng() > entryProbPerBar) continue;

      const dir: SetupDirection = rng() >= 0.5 ? 'LONG' : 'SHORT';
      const slice = workingCandles.slice(Math.max(0, i + 1 - TARGET_WINDOW_CANDLES), i + 1);
      const swings = findSwingPoints(slice, 3, 3);
      const highs = swings.filter((s) => s.type === 'high');
      const lows = swings.filter((s) => s.type === 'low');
      const sh = highs.length > 0 ? highs[highs.length - 1].price : slice[slice.length - 1].high;
      const sl = lows.length > 0 ? lows[lows.length - 1].price : slice[slice.length - 1].low;
      const nextOpen = workingCandles[i + 1].open;
      const atr = atrAll[i] || nextOpen * 0.01;

      const st = calculateStopAndTarget({
        direction: dir,
        entry: nextOpen,
        swingHigh: sh,
        swingLow: sl,
        atr,
        upsideTarget: nextOpen + Math.abs(nextOpen - sl) * 2.2,
        downsideTarget: nextOpen - Math.abs(sh - nextOpen) * 2.2,
      });

      // Тот же фильтр, что у стратегии: чистый R:R >= 2 (иначе базовая линия несопоставима)
      if (st.netRR < 2.0) continue;

      const exec = simulateTradeExecution({
        candles: workingCandles,
        signalBarIdx: i,
        direction: dir,
        stopLoss: st.stopLoss,
        takeProfit: st.takeProfit,
        fundingHistory,
        signalPrice: slice[slice.length - 1].close,
      });
      if (exec) {
        busy = exec.exitBarIdx;
        simRes.push(exec);
        pooledRandomR.push(exec.resultR);
      }
    }
    mcStats.push(summarizeResults(simRes));
  }

  const avgMc = (fn: (s: ReturnType<typeof summarizeResults>) => number) =>
    Number((mcStats.reduce((a, b) => a + fn(b), 0) / MC_RUNS).toFixed(2));
  const avgMcTrades = Math.round(avgMc((s) => s.tradesCount));
  const avgMcWins = Math.round(avgMc((s) => s.wins));

  const randomEntryBaseline: BaselineMetrics = {
    name: 'Случайный вход (те же стоп/тейк и частота)',
    description: `15 прогонов с частотой ${(entryProbPerBar * 100).toFixed(1)}% на бар, случайное направление, те же издержки и фильтр R:R ≥ 2`,
    tradesCount: avgMcTrades,
    winRatePct: avgMc((s) => s.winRatePct),
    wilson95: computeWilsonCI(avgMcWins, Math.max(1, avgMcTrades)),
    avgR: Number((mcStats.reduce((a, b) => a + b.avgR, 0) / MC_RUNS).toFixed(3)),
    expectancyR: Number((mcStats.reduce((a, b) => a + b.expectancyR, 0) / MC_RUNS).toFixed(3)),
    totalR: avgMc((s) => s.totalR),
    profitFactor: avgMc((s) => s.profitFactor),
    maxDrawdownR: avgMc((s) => s.maxDrawdownR),
  };

  // 2. Простая EMA(20/50) трендовая стратегия с теми же правилами стопа/тейка
  const closesAll = workingCandles.map((c) => c.close);
  const ema20All = calculateEMA(closesAll, 20);
  const ema50All = calculateEMA(closesAll, 50);
  const emaTrades: Array<{ resultR: number; outcome: string }> = [];
  let emaBusy = -1;

  for (let i = Math.max(55, oosWindowStartIdx); i < oosWindowEndIdx - 2; i++) {
    if (i <= emaBusy) continue;
    const crossUp = ema20All[i - 1] <= ema50All[i - 1] && ema20All[i] > ema50All[i];
    const crossDown = ema20All[i - 1] >= ema50All[i - 1] && ema20All[i] < ema50All[i];
    if (!crossUp && !crossDown) continue;

    const dir: SetupDirection = crossUp ? 'LONG' : 'SHORT';
    const slice = workingCandles.slice(Math.max(0, i + 1 - TARGET_WINDOW_CANDLES), i + 1);
    const swings = findSwingPoints(slice, 3, 3);
    const highs = swings.filter((s) => s.type === 'high');
    const lows = swings.filter((s) => s.type === 'low');
    const sh = highs.length > 0 ? highs[highs.length - 1].price : slice[slice.length - 1].high;
    const sl = lows.length > 0 ? lows[lows.length - 1].price : slice[slice.length - 1].low;
    const nextOpen = workingCandles[i + 1].open;
    const atr = atrAll[i] || nextOpen * 0.01;

    const st = calculateStopAndTarget({
      direction: dir,
      entry: nextOpen,
      swingHigh: sh,
      swingLow: sl,
      atr,
      upsideTarget: nextOpen + Math.abs(nextOpen - sl) * 2.2,
      downsideTarget: nextOpen - Math.abs(sh - nextOpen) * 2.2,
    });
    if (st.netRR < 2.0) continue;

    const exec = simulateTradeExecution({
      candles: workingCandles,
      signalBarIdx: i,
      direction: dir,
      stopLoss: st.stopLoss,
      takeProfit: st.takeProfit,
      fundingHistory,
      signalPrice: slice[slice.length - 1].close,
    });
    if (exec) {
      emaBusy = exec.exitBarIdx;
      emaTrades.push(exec);
    }
  }
  const emaSum = summarizeResults(emaTrades);
  const emaTrendBaseline: BaselineMetrics = {
    name: 'Простая EMA(20/50) стратегия',
    description: 'Пересечение EMA 20/50 с теми же правилами стопа/тейка и издержками',
    tradesCount: emaSum.tradesCount,
    winRatePct: emaSum.winRatePct,
    wilson95: emaSum.wilson95,
    avgR: emaSum.avgR,
    expectancyR: emaSum.expectancyR,
    totalR: emaSum.totalR,
    profitFactor: emaSum.profitFactor,
    maxDrawdownR: emaSum.maxDrawdownR,
  };

  // 3. Buy & Hold на том же OOS-периоде
  const bhStartBar = workingCandles[Math.min(workingCandles.length - 1, oosWindowStartIdx)];
  const bhEndBar = workingCandles[Math.min(workingCandles.length - 1, oosWindowEndIdx - 1)];
  let bhReturnPct = 0;
  let bhTotalR = 0;
  if (bhStartBar && bhEndBar && bhStartBar.open > 0) {
    let bhFunding = 0;
    for (const f of fundingHistory) {
      if (f.time > bhStartBar.time && f.time <= bhEndBar.time) {
        bhFunding -= f.rate;
      }
    }
    const rawPct = (bhEndBar.close - bhStartBar.open) / bhStartBar.open;
    const netPct = rawPct - ROUND_TRIP_COST_PCT + bhFunding;
    bhReturnPct = Number((netPct * 100).toFixed(2));
    const normRiskPct = 0.02; // нормировка на 2% риска на сделку
    bhTotalR = Number((netPct / normRiskPct).toFixed(2));
  }

  const buyAndHoldBaseline: BaselineMetrics = {
    name: 'Buy & Hold (удержание)',
    description: 'Покупка на старте OOS-окна с учётом комиссий и фандинга',
    tradesCount: 1,
    winRatePct: bhReturnPct > 0 ? 100 : 0,
    wilson95: computeWilsonCI(bhReturnPct > 0 ? 1 : 0, 1),
    avgR: bhTotalR,
    expectancyR: bhTotalR,
    totalR: bhTotalR,
    profitFactor: bhReturnPct > 0 ? 99.9 : 0,
    maxDrawdownR: 0,
    returnPct: bhReturnPct,
  };

  // Сравнение по ОЖИДАНИЮ НА СДЕЛКУ с доверительным интервалом (раньше сравнивалась и сумма R — при 7 против 129 сделок
  // любая редкая стратегия «выигрывала»). «Лучше случайного» — только при n >= 30 и разнице, значимой на 95% (односторонний тест).
  const randomCmp = compareExpectancies(oosTrades.map((t) => t.resultR), pooledRandomR);
  const beatsRandom = randomCmp.verdict === 'beats';

  // Разбивка по месяцам (OOS + Holdout)
  const monthlyMap = new Map<
    string,
    { trades: BacktestTrade[]; isHoldout: boolean }
  >();
  for (const t of [...oosTrades, ...holdoutTrades]) {
    const d = new Date(t.entryTime * 1000);
    const key = `${d.getUTCFullYear()}-${String(d.getUTCMonth() + 1).padStart(2, '0')}`;
    const existing = monthlyMap.get(key) ?? { trades: [], isHoldout: Boolean(t.isHoldout) };
    existing.trades.push(t);
    if (t.isHoldout) existing.isHoldout = true;
    monthlyMap.set(key, existing);
  }

  const monthlyBreakdown: MonthlyBreakdownRow[] = Array.from(monthlyMap.entries())
    .sort(([a], [b]) => a.localeCompare(b))
    .map(([month, info]) => {
      const n = info.trades.length;
      const wins = info.trades.filter((t) => t.resultR > 0).length;
      const netR = Number(info.trades.reduce((s, t) => s + t.resultR, 0).toFixed(2));
      const fundingR = Number(info.trades.reduce((s, t) => s + t.fundingR, 0).toFixed(2));
      return {
        month,
        tradesCount: n,
        wins,
        winRatePct: n > 0 ? Number(((wins / n) * 100).toFixed(1)) : 0,
        netR,
        fundingR,
        isHoldout: info.isHoldout,
      };
    });

  const stage27Summary = buildStage27BacktestSummary({
    symbol,
    timeframe,
    currentMode: mode === 'price_only' ? 'Price-only' : 'Full',
    isSamples: preHoldout.map((t) => ({
      rawScore: t.rawProb,
      won: t.resultR > 0,
      bucketKey: getProbabilityBucket(Math.max(50, t.rawProb)),
    })),
    oosSamples: oosTrades.map((t) => ({
      rawScore: t.rawProb,
      won: t.resultR > 0,
      bucketKey: getProbabilityBucket(Math.max(50, t.rawProb)),
    })),
    stopDistancesPct: oosCandidates.map((c) => c.stopDistancePct ?? 0.01),
    candlesForPredictive: workingCandles.map((c) => ({
      time: c.time,
      open: c.open,
      high: c.high,
      low: c.low,
      close: c.close,
      volume: c.volume,
      takerBuyVolume: c.takerBuyVolume,
    })),
    variantsTestedCount: 1,
    scoredBars: engineBars,
    evaluateHoldout: params.evaluateHoldout ?? false,
  });

  const modeLabel =
    mode === 'price_only'
      ? 'Price-only (62.5% веса: тренд, структура, моментум)'
      : 'Full (все исторические слои: HTF + структура + моментум + деривативы + Taker CVD)';

  const honestSummary =
    oosSummary.tradesCount === 0
      ? `В режиме «${modeLabel}» недостаточно сделок или непрерывного покрытия историческими данными.`
      : randomCmp.verdict === 'insufficient'
        ? `НЕДОСТАТОЧНО ДАННЫХ: ${oosSummary.tradesCount} сделок вне выборки (нужно ≥ 30). Матожидание ${oosSummary.expectancyR}R против ${randomEntryBaseline.expectancyR}R у случайного входа — разница ${randomCmp.diffR}R ± ${randomCmp.seR}R (1 с.о.) статистически не отличима от нуля, вывод о преимуществе сделать нельзя.`
        : !beatsRandom
        ? `ВНИМАНИЕ: на вневыборочном окне (${oosSummary.tradesCount} сделок) система показала матожидание ${oosSummary.expectancyR}R против ${randomEntryBaseline.expectancyR}R у случайного входа (разница ${randomCmp.diffR}R ± ${randomCmp.seR}R) — значимого преимущества над случайным входом НЕТ.`
        : `Вневыборочный результат (${oosSummary.tradesCount} сделок): винрейт ${oosSummary.winRatePct}% (95% ДИ Уилсона: ${oosSummary.wilson95.lowPct}–${oosSummary.wilson95.highPct}%), матожидание ${oosSummary.expectancyR}R после издержек и фандинга, Brier score ${brierScoreCalibrated ?? brierScoreRaw}.`;

  return {
    symbol,
    timeframe,
    mode,
    modeLabel,
    months,
    coverageStart,
    coverageEnd,
    coverageDays,
    totalCandles: workingCandles.length,
    layerCoverage,
    trainTradesCount: trainCandidates.length,
    testTradesCount: oosSummary.tradesCount,
    winRatePct: oosSummary.winRatePct,
    wilson95: oosSummary.wilson95,
    avgR: oosSummary.avgR,
    expectancyR: oosSummary.expectancyR,
    totalR: oosSummary.totalR,
    totalFundingR,
    maxDrawdownR: oosSummary.maxDrawdownR,
    profitFactor: oosSummary.profitFactor,
    brierScoreRaw,
    brierScoreCalibrated,
    searchedParamsCount: null,
    searchedParamsNote: RULES_VERSION_NOTE,
    baselines: {
      randomEntry: randomEntryBaseline,
      emaTrend: emaTrendBaseline,
      buyAndHold: buyAndHoldBaseline,
      beatsRandom,
    },
    holdout,
    monthlyBreakdown,
    stage27: stage27Summary,
    buckets,
    equityCurve: oosTrades.map((t, idx) => ({
      index: idx + 1,
      time: t.exitTime,
      equityR: t.equityR,
    })),
    recentTrades: [...oosTrades, ...holdoutTrades].slice(-25).reverse(),
    honestSummary,
  };
}
