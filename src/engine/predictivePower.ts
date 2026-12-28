import { ROUND_TRIP_COST_PCT } from '../config/setupConfig';
import { EvaluationMode, normalizeLongShortRatio } from './stage27Fixes';

export interface PredictiveCandle {
  time: number; // ms или unix sec
  open: number;
  high: number;
  low: number;
  close: number;
  volume: number;
  takerBuyBaseVolume?: number; // klines field [9]: taker_buy_base_asset_volume
  openInterest?: number; // из архива data.binance.vision
  longShortRatio?: number; // из архива data.binance.vision
}

export type LayerName =
  | 'trend_structure'
  | 'mean_reversion_rsi'
  | 'volatility_breakout'
  | 'taker_flow_cvd'
  | 'oi_ls_positioning'
  // Слои НАСТОЯЩЕГО движка (evaluateSetup); упрощённая модель выше — только запасной вариант без движка
  | 'engine_htf'
  | 'engine_structure'
  | 'engine_momentum'
  | 'engine_flow';

export interface BarLayerScores {
  time: number;
  barIndex: number;
  mode: EvaluationMode;
  atr14: number;
  layers: Partial<Record<LayerName, number>>; // знаковый скор [-100..+100]
  compositeScore: number; // знаковый скор [-100..+100], без вето и порога R:R
}

export interface DecileRow {
  decile: number; // 1..10 (1 = самый медвежий скор, 10 = самый бычий)
  scoreMin: number;
  scoreMax: number;
  n: number;
  meanForwardAtr: number;
  medianForwardAtr: number;
  bullishRate: number;
}

export interface LayerHorizonMetric {
  symbol: string;
  timeframe: string;
  mode: EvaluationMode;
  layer: LayerName | 'composite';
  horizon: number; // 4, 16, 48
  n: number;
  spearmanIC: number;
  ciLow: number;
  ciHigh: number;
  directionalHitRate: number;
  pValueRaw: number;
  qValueBH: number;
  isSignificantBH: boolean;
  deciles: DecileRow[];
  /** Ожидаемая доля совпадений знака при НЕЗАВИСИМЫХ скоре и доходности (с учётом дрейфа рынка), а не «50%». */
  chanceHitRate?: number;
  /** Средняя доходность сделки «по знаку скора» в единицах ATR за горизонт (до издержек). */
  meanSignedForwardAtr?: number;
}

export interface HoldoutHorizonMetric {
  horizon: number;
  n: number;
  /** n / горизонт — число неперекрывающихся окон */
  effectiveN: number;
  spearmanIC: number;
  pValueRaw: number;
  meanSignedForwardAtr: number;
}

export interface HoldoutPredictiveReport {
  startTime: number;
  barsCount: number;
  metrics: HoldoutHorizonMetric[];
}

export interface VisionCoverageWindow {
  hasFullData: boolean;
  startTime: number | null;
  endTime: number | null;
  startIso: string | null;
  endIso: string | null;
  coveredBars: number;
  totalBars: number;
  coveragePct: number;
}

export interface CostInRReport {
  roundTripCostPct: number;
  avgCostInR: number;
  shareAbove015R: number;
  recommendedMinStopPct: number;
  filteredTradeShare: number;
}

export type EdgeVerdictStatus =
  | 'CONFIRMED'
  | 'NOT_CONFIRMED'
  | 'INSUFFICIENT_DATA';

export interface EdgeVerdictBanner {
  status: EdgeVerdictStatus;
  badgeText: string;
  explanation: string;
  minAdjustedQ: number | null;
  oosNetExpectancyR: number | null;
  oosWinRate: number | null;
  randomEntryWinRate: number | null;
}

export interface PredictivePowerReport {
  symbol: string;
  timeframe: string;
  mode: EvaluationMode;
  horizons: number[];
  visionCoverage: VisionCoverageWindow;
  holdoutGuard: {
    holdoutMonths: number;
    holdoutCutoffTime: number;
    holdoutTouched: boolean;
    variantsTestedCount: number;
  };
  metrics: LayerHorizonMetric[];
  costReport: CostInRReport;
  verdict: EdgeVerdictBanner;
  /** Заполняется ТОЛЬКО при evaluateHoldout=true (один раз после заморозки кода). */
  holdout?: HoldoutPredictiveReport | null;
  /** Источник скора: настоящий движок или запасная упрощённая модель. */
  scoreSource?: 'engine' | 'fallback_simple_model';
}

// ---------------------------------------------------------------------------
// Детерминированный ГПСЧ (Mulberry32) для воспроизводимых bootstrap/permutation
// ---------------------------------------------------------------------------
function createRng(seed = 20261114): () => number {
  let a = seed >>> 0;
  return () => {
    a |= 0;
    a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

// ---------------------------------------------------------------------------
// B6. Проверка доступности данных data.binance.vision для режима Full
// ---------------------------------------------------------------------------
export function detectVisionCoverage(
  candles: PredictiveCandle[]
): VisionCoverageWindow {
  const valid = candles.filter(
    (c) =>
      typeof c.openInterest === 'number' &&
      Number.isFinite(c.openInterest) &&
      typeof c.longShortRatio === 'number' &&
      Number.isFinite(c.longShortRatio)
  );

  if (valid.length === 0) {
    return {
      hasFullData: false,
      startTime: null,
      endTime: null,
      startIso: null,
      endIso: null,
      coveredBars: 0,
      totalBars: candles.length,
      coveragePct: 0,
    };
  }

  const startTime = valid[0].time;
  const endTime = valid[valid.length - 1].time;
  return {
    hasFullData: true,
    startTime,
    endTime,
    startIso: new Date(startTime).toISOString(),
    endIso: new Date(endTime).toISOString(),
    coveredBars: valid.length,
    totalBars: candles.length,
    coveragePct: Number(((valid.length / Math.max(1, candles.length)) * 100).toFixed(2)),
  };
}

// ---------------------------------------------------------------------------
// B1. ATR(14) и знаковый скор слоёв по каждой свече (строго без lookahead)
// ---------------------------------------------------------------------------
export function computeAtr14Series(candles: PredictiveCandle[]): number[] {
  const n = candles.length;
  const atr = new Array<number>(n).fill(0);
  if (n === 0) return atr;

  const tr = new Array<number>(n).fill(0);
  tr[0] = candles[0].high - candles[0].low;
  for (let i = 1; i < n; i++) {
    const prevClose = candles[i - 1].close;
    tr[i] = Math.max(
      candles[i].high - candles[i].low,
      Math.abs(candles[i].high - prevClose),
      Math.abs(candles[i].low - prevClose)
    );
  }

  let sum = 0;
  for (let i = 0; i < n; i++) {
    sum += tr[i];
    if (i >= 14) sum -= tr[i - 14];
    atr[i] = i >= 13 ? sum / 14 : sum / (i + 1);
  }
  return atr;
}

function clamp100(v: number): number {
  if (!Number.isFinite(v)) return 0;
  return Math.max(-100, Math.min(100, v));
}

export function computeBarScoresNoLookahead(
  candles: PredictiveCandle[],
  mode: EvaluationMode,
  warmup = 30
): BarLayerScores[] {
  const atrSeries = computeAtr14Series(candles);
  const results: BarLayerScores[] = [];

  for (let t = warmup; t < candles.length; t++) {
    const c = candles[t];
    const atr = Math.max(1e-8, atrSeries[t]);

    // Слой 1: Trend / Structure (наклон EMA-подобного окна 20 баров, нормированный на ATR)
    const lookback20 = candles[t - 20].close;
    const trendScore = clamp100(((c.close - lookback20) / (4 * atr)) * 100);

    // Слой 2: Mean Reversion / RSI-14
    let gains = 0;
    let losses = 0;
    for (let k = t - 13; k <= t; k++) {
      const diff = candles[k].close - candles[k - 1].close;
      if (diff >= 0) gains += diff;
      else losses -= diff;
    }
    const rs = losses === 0 ? 100 : gains / losses;
    const rsi = 100 - 100 / (1 + rs);
    // Контр-трендовый импульс при перепроданности/перекупленности
    const mrScore = clamp100(((50 - rsi) / 30) * 100);

    // Слой 3: Volatility / Range Position (положение закрытия относительно канала 20 баров)
    let hi20 = -Infinity;
    let lo20 = Infinity;
    for (let k = t - 19; k <= t; k++) {
      if (candles[k].high > hi20) hi20 = candles[k].high;
      if (candles[k].low < lo20) lo20 = candles[k].low;
    }
    const pos = hi20 > lo20 ? ((c.close - lo20) / (hi20 - lo20)) * 2 - 1 : 0;
    const breakoutScore = clamp100(pos * 100);

    const layers: Partial<Record<LayerName, number>> = {
      trend_structure: Number(trendScore.toFixed(4)),
      mean_reversion_rsi: Number(mrScore.toFixed(4)),
      volatility_breakout: Number(breakoutScore.toFixed(4)),
    };

    const activeScores: number[] = [trendScore, mrScore, breakoutScore];

    // Режим Price+Flow или Full: добавляем CVD / Taker Flow из klines
    if (mode === 'Price+Flow' || mode === 'Full') {
      let cvdDelta = 0;
      let totalVol = 0;
      for (let k = t - 13; k <= t; k++) {
        const bar = candles[k];
        const buyVol =
          typeof bar.takerBuyBaseVolume === 'number'
            ? bar.takerBuyBaseVolume
            : bar.close >= bar.open
              ? bar.volume * 0.55
              : bar.volume * 0.45;
        const sellVol = Math.max(0, bar.volume - buyVol);
        cvdDelta += buyVol - sellVol;
        totalVol += bar.volume;
      }
      const flowImbalance = totalVol > 0 ? cvdDelta / totalVol : 0;
      const flowScore = clamp100(flowImbalance * 250);
      layers.taker_flow_cvd = Number(flowScore.toFixed(4));
      activeScores.push(flowScore);
    }

    // Режим Full: добавляем OI + L/S positioning (только из прошлых баров <= t)
    if (
      mode === 'Full' &&
      typeof c.openInterest === 'number' &&
      typeof c.longShortRatio === 'number'
    ) {
      const lsWindow: number[] = [];
      const startIdx = Math.max(0, t - 720);
      for (let k = startIdx; k <= t; k++) {
        const v = candles[k].longShortRatio;
        if (typeof v === 'number' && Number.isFinite(v)) {
          lsWindow.push(v);
        }
      }
      const lsNorm = normalizeLongShortRatio(lsWindow, c.longShortRatio);
      const prevOi = candles[t - 1].openInterest ?? c.openInterest;
      const oiChange = prevOi > 0 ? (c.openInterest - prevOi) / prevOi : 0;
      const priceSign = Math.sign(c.close - candles[t - 1].close);
      const oiScore = clamp100(priceSign * oiChange * 2000);
      const positioningScore = clamp100(0.6 * lsNorm.signedScore + 0.4 * oiScore);
      layers.oi_ls_positioning = Number(positioningScore.toFixed(4));
      activeScores.push(positioningScore);
    }

    const compositeScore = Number(
      clamp100(
        activeScores.reduce((acc, v) => acc + v, 0) / activeScores.length
      ).toFixed(4)
    );

    results.push({
      time: c.time,
      barIndex: t,
      mode,
      atr14: atr,
      layers,
      compositeScore,
    });
  }

  return results;
}

// ---------------------------------------------------------------------------
// B2. Форвардная доходность через H баров (H = 4, 16, 48), нормированная на ATR(14)
// ---------------------------------------------------------------------------
export function computeForwardReturnAtr(
  candles: PredictiveCandle[],
  barIndex: number,
  horizon: number,
  atrAtSignal: number
): number | null {
  const targetIdx = barIndex + horizon;
  if (targetIdx >= candles.length || atrAtSignal <= 0) return null;
  return (candles[targetIdx].close - candles[barIndex].close) / atrAtSignal;
}

// ---------------------------------------------------------------------------
// B3. Spearman Rank IC, Hit-Rate, Таблица по децилям, Block Bootstrap CI
// ---------------------------------------------------------------------------
function computeRanks(values: number[]): number[] {
  const n = values.length;
  const indexed = values.map((v, i) => ({ v, i })).sort((a, b) => a.v - b.v);
  const ranks = new Array<number>(n);

  let i = 0;
  while (i < n) {
    let j = i;
    while (j + 1 < n && indexed[j + 1].v === indexed[i].v) {
      j += 1;
    }
    const avgRank = (i + j) / 2 + 1;
    for (let k = i; k <= j; k++) {
      ranks[indexed[k].i] = avgRank;
    }
    i = j + 1;
  }
  return ranks;
}

export function spearmanRankCorrelation(x: number[], y: number[]): number {
  const n = Math.min(x.length, y.length);
  if (n < 3) return 0;

  const rx = computeRanks(x.slice(0, n));
  const ry = computeRanks(y.slice(0, n));

  const meanX = rx.reduce((a, b) => a + b, 0) / n;
  const meanY = ry.reduce((a, b) => a + b, 0) / n;

  let cov = 0;
  let varX = 0;
  let varY = 0;
  for (let i = 0; i < n; i++) {
    const dx = rx[i] - meanX;
    const dy = ry[i] - meanY;
    cov += dx * dy;
    varX += dx * dx;
    varY += dy * dy;
  }

  if (varX <= 1e-12 || varY <= 1e-12) return 0;
  return cov / Math.sqrt(varX * varY);
}

export function computeDecileTable(
  scores: number[],
  forwardReturnsAtr: number[]
): DecileRow[] {
  const n = Math.min(scores.length, forwardReturnsAtr.length);
  if (n === 0) return [];

  const paired = Array.from({ length: n }, (_, i) => ({
    score: scores[i],
    ret: forwardReturnsAtr[i],
  })).sort((a, b) => a.score - b.score);

  const rows: DecileRow[] = [];
  for (let d = 0; d < 10; d++) {
    const start = Math.floor((d * n) / 10);
    const end = Math.floor(((d + 1) * n) / 10);
    const slice = paired.slice(start, end);
    if (slice.length === 0) continue;

    const rets = slice.map((s) => s.ret).sort((a, b) => a - b);
    const meanForwardAtr = rets.reduce((a, b) => a + b, 0) / rets.length;
    const medianForwardAtr = rets[Math.floor(rets.length / 2)];
    const bullishRate =
      rets.filter((r) => r > 0).length / rets.length;

    rows.push({
      decile: d + 1,
      scoreMin: Number(slice[0].score.toFixed(2)),
      scoreMax: Number(slice[slice.length - 1].score.toFixed(2)),
      n: slice.length,
      meanForwardAtr: Number(meanForwardAtr.toFixed(4)),
      medianForwardAtr: Number(medianForwardAtr.toFixed(4)),
      bullishRate: Number(bullishRate.toFixed(4)),
    });
  }
  return rows;
}

export function blockBootstrapIC(
  scores: number[],
  returns: number[],
  blockSize: number,
  iterations = 300,
  seed = 42
): { ciLow: number; ciHigh: number } {
  const n = Math.min(scores.length, returns.length);
  if (n < 10) return { ciLow: 0, ciHigh: 0 };

  const b = Math.max(1, Math.min(blockSize, Math.floor(n / 2)));
  const rng = createRng(seed);
  const bootICs: number[] = [];

  for (let iter = 0; iter < iterations; iter++) {
    const bx: number[] = [];
    const by: number[] = [];
    while (bx.length < n) {
      const start = Math.floor(rng() * (n - b + 1));
      for (let k = 0; k < b && bx.length < n; k++) {
        bx.push(scores[start + k]);
        by.push(returns[start + k]);
      }
    }
    bootICs.push(spearmanRankCorrelation(bx, by));
  }

  bootICs.sort((a, bVal) => a - bVal);
  const lowIdx = Math.floor(0.025 * (bootICs.length - 1));
  const highIdx = Math.floor(0.975 * (bootICs.length - 1));
  return {
    ciLow: Number(bootICs[lowIdx].toFixed(4)),
    ciHigh: Number(bootICs[highIdx].toFixed(4)),
  };
}

// ---------------------------------------------------------------------------
// B4. Block Permutation Test + Поправка Benjamini–Hochberg
// ---------------------------------------------------------------------------
export function blockPermutationTest(
  scores: number[],
  returns: number[],
  blockSize: number,
  permutations = 300,
  seed = 1337
): { observedIC: number; pValue: number } {
  const n = Math.min(scores.length, returns.length);
  const observedIC = spearmanRankCorrelation(scores, returns);
  if (n < 10) return { observedIC, pValue: 1 };

  const b = Math.max(1, Math.min(blockSize, Math.floor(n / 2)));
  const blocks: number[][] = [];
  for (let i = 0; i < n; i += b) {
    blocks.push(scores.slice(i, Math.min(n, i + b)));
  }

  const rng = createRng(seed);
  let extremeCount = 0;
  const absObs = Math.abs(observedIC);

  for (let p = 0; p < permutations; p++) {
    const shuffled = [...blocks];
    for (let i = shuffled.length - 1; i > 0; i--) {
      const j = Math.floor(rng() * (i + 1));
      const tmp = shuffled[i];
      shuffled[i] = shuffled[j];
      shuffled[j] = tmp;
    }
    const permScores: number[] = [];
    for (const blk of shuffled) {
      for (const val of blk) permScores.push(val);
    }
    const permIC = spearmanRankCorrelation(permScores, returns);
    if (Math.abs(permIC) >= absObs) {
      extremeCount += 1;
    }
  }

  const pValue = (1 + extremeCount) / (permutations + 1);
  return {
    observedIC: Number(observedIC.toFixed(6)),
    pValue: Number(pValue.toFixed(6)),
  };
}

export function applyBenjaminiHochberg<T extends { pValueRaw: number }>(
  items: T[],
  alpha = 0.05
): Array<T & { qValueBH: number; isSignificantBH: boolean }> {
  const m = items.length;
  if (m === 0) return [];

  const indexed = items
    .map((item, idx) => ({ item, idx }))
    .sort((a, b) => a.item.pValueRaw - b.item.pValueRaw);

  const rawQ = new Array<number>(m);
  for (let i = 0; i < m; i++) {
    const rank = i + 1;
    rawQ[i] = Math.min(1, (indexed[i].item.pValueRaw * m) / rank);
  }

  for (let i = m - 2; i >= 0; i--) {
    rawQ[i] = Math.min(rawQ[i], rawQ[i + 1]);
  }

  const output = new Array<T & { qValueBH: number; isSignificantBH: boolean }>(m);
  for (let i = 0; i < m; i++) {
    const q = Number(rawQ[i].toFixed(6));
    output[indexed[i].idx] = {
      ...indexed[i].item,
      qValueBH: q,
      isSignificantBH: q < alpha,
    };
  }
  return output;
}

// ---------------------------------------------------------------------------
// B8. Издержки в R и фильтр минимальной дистанции стопа
// ---------------------------------------------------------------------------
export function computeCostInRReport(
  stopDistancesPct: number[], // например [0.004, 0.012, ...]
  roundTripCostPct = ROUND_TRIP_COST_PCT
): CostInRReport {
  const recommendedMinStopPct = Number((roundTripCostPct / 0.15).toFixed(6));
  if (stopDistancesPct.length === 0) {
    return {
      roundTripCostPct,
      avgCostInR: 0,
      shareAbove015R: 0,
      recommendedMinStopPct,
      filteredTradeShare: 0,
    };
  }

  let sumCostR = 0;
  let above015 = 0;
  for (const d of stopDistancesPct) {
    const safeD = Math.max(1e-6, d);
    const costR = roundTripCostPct / safeD;
    sumCostR += costR;
    if (costR > 0.15) above015 += 1;
  }

  const shareAbove015R = above015 / stopDistancesPct.length;
  return {
    roundTripCostPct,
    avgCostInR: Number((sumCostR / stopDistancesPct.length).toFixed(4)),
    shareAbove015R: Number(shareAbove015R.toFixed(4)),
    recommendedMinStopPct,
    filteredTradeShare: Number(shareAbove015R.toFixed(4)),
  };
}

// ---------------------------------------------------------------------------
// B9. Плашка вердикта на странице «Статистика»
// ---------------------------------------------------------------------------
export function determineEdgeVerdict(params: {
  oosSampleCount: number;
  minRequiredSamples?: number;
  minAdjustedQ: number | null;
  oosNetExpectancyR: number | null;
  oosWinRate: number | null;
  randomEntryWinRate: number | null;
  /** Результат на отложенной выборке (оценивается один раз). */
  holdout?: { effectiveN: number; ic: number; pValue: number; netExpectancyR: number; researchIc: number } | null;
  /** true — «подтверждено» возможно только при успешной проверке на холдауте. */
  requireHoldout?: boolean;
}): EdgeVerdictBanner {
  const minSamples = params.minRequiredSamples ?? 200;

  if (
    params.oosSampleCount < minSamples ||
    params.minAdjustedQ === null ||
    params.oosNetExpectancyR === null ||
    params.oosWinRate === null ||
    params.randomEntryWinRate === null
  ) {
    return {
      status: 'INSUFFICIENT_DATA',
      badgeText: 'Недостаточно данных',
      explanation: `На отложенной выборке доступно ${params.oosSampleCount} наблюдений (требуется минимум ${minSamples}). Вероятности не отображаются.`,
      minAdjustedQ: params.minAdjustedQ,
      oosNetExpectancyR: params.oosNetExpectancyR,
      oosWinRate: params.oosWinRate,
      randomEntryWinRate: params.randomEntryWinRate,
    };
  }

  const passesStatSig = params.minAdjustedQ < 0.05;
  const passesNetExp = params.oosNetExpectancyR > 0;
  const beatsRandom = params.oosWinRate > params.randomEntryWinRate;

  // Протокол: «подтверждено» только после успешной проверки на отложенной выборке
  if (passesStatSig && passesNetExp && beatsRandom && params.requireHoldout) {
    const h = params.holdout;
    if (!h) {
      return {
        status: 'NOT_CONFIRMED',
        badgeText: 'Не подтверждено: нет проверки на холдауте',
        explanation: `На периоде отбора есть значимый результат (q=${params.minAdjustedQ.toFixed(4)}, чистое МО=${params.oosNetExpectancyR.toFixed(3)}R), но это ещё НЕ подтверждение: отложенная выборка не оценивалась. Заморозьте код, запишите версию правил и оцените холдаут один раз.`,
        minAdjustedQ: params.minAdjustedQ,
        oosNetExpectancyR: params.oosNetExpectancyR,
        oosWinRate: params.oosWinRate,
        randomEntryWinRate: params.randomEntryWinRate,
      };
    }
    const holdoutOk =
      h.effectiveN >= 30 && h.pValue < 0.05 && h.ic > 0 && h.researchIc > 0 && h.netExpectancyR > 0;
    if (!holdoutOk) {
      return {
        status: h.effectiveN < 30 ? 'INSUFFICIENT_DATA' : 'NOT_CONFIRMED',
        badgeText: h.effectiveN < 30 ? 'Недостаточно данных на холдауте' : 'Холдаут не подтвердил преимущество',
        explanation: `Холдаут: эффективных наблюдений ${h.effectiveN} (нужно ≥ 30), IC=${h.ic.toFixed(4)}, p=${h.pValue.toFixed(4)}, чистое МО=${h.netExpectancyR.toFixed(3)}R. Условие «значимо, знак совпадает с периодом отбора, МО после издержек > 0» не выполнено.`,
        minAdjustedQ: params.minAdjustedQ,
        oosNetExpectancyR: params.oosNetExpectancyR,
        oosWinRate: params.oosWinRate,
        randomEntryWinRate: params.randomEntryWinRate,
      };
    }
  }

  if (passesStatSig && passesNetExp && beatsRandom) {
    return {
      status: 'CONFIRMED',
      badgeText: 'Преимущество подтверждено',
      explanation: `Подтверждено на OOS: q=${params.minAdjustedQ.toFixed(4)} (<0.05 после поправки BH), чистое МО=${params.oosNetExpectancyR.toFixed(3)}R (>0), винрейт ${(params.oosWinRate * 100).toFixed(1)}% выше случайного входа ${(params.randomEntryWinRate * 100).toFixed(1)}%.`,
      minAdjustedQ: params.minAdjustedQ,
      oosNetExpectancyR: params.oosNetExpectancyR,
      oosWinRate: params.oosWinRate,
      randomEntryWinRate: params.randomEntryWinRate,
    };
  }

  const reasons: string[] = [];
  if (!passesStatSig) {
    reasons.push(`q=${params.minAdjustedQ.toFixed(4)} >= 0.05 после поправки BH`);
  }
  if (!passesNetExp) {
    reasons.push(`чистое МО после издержек = ${params.oosNetExpectancyR.toFixed(3)}R <= 0`);
  }
  if (!beatsRandom) {
    reasons.push(
      `винрейт ${(params.oosWinRate * 100).toFixed(1)}% не превосходит случайный вход ${(params.randomEntryWinRate * 100).toFixed(1)}%`
    );
  }

  return {
    status: 'NOT_CONFIRMED',
    badgeText: 'Преимущество не подтверждено',
    explanation: `Статистически значимое преимущество не подтверждено (${reasons.join('; ')}). Используйте только сырой скор без вероятностной интерпретации.`,
    minAdjustedQ: params.minAdjustedQ,
    oosNetExpectancyR: params.oosNetExpectancyR,
    oosWinRate: params.oosWinRate,
    randomEntryWinRate: params.randomEntryWinRate,
  };
}

// ---------------------------------------------------------------------------
// Главный оркестратор теста предсказательной силы по монете / пулу монет
// ---------------------------------------------------------------------------
export function evaluateSymbolPredictivePower(params: {
  symbol: string;
  timeframe: string;
  candles: PredictiveCandle[];
  mode: EvaluationMode;
  horizons?: number[];
  holdoutMonths?: number;
  variantsTestedCount?: number;
  bootstrapIterations?: number;
  permutations?: number;
  roundTripCostPct?: number;
  /**
   * Скоры НАСТОЯЩЕГО движка по барам (barIndex = позиция в params.candles). Если заданы — именно они проверяются
   * (раньше проверялась отдельная упрощённая модель, не имеющая отношения к вердиктам продукта).
   */
  scoredBars?: BarLayerScores[];
  /** Оценить отложенную выборку. Делать ОДИН раз после заморозки кода; по умолчанию false. */
  evaluateHoldout?: boolean;
}): PredictivePowerReport {
  const horizons = params.horizons ?? [4, 16, 48];
  const holdoutMonths = params.holdoutMonths ?? 2;

  // Время может быть в секундах или миллисекундах: раньше при секундах граница холдаута обнулялась и отчёт был пустым
  const toMs = (t: number) => (t < 1e11 ? t * 1000 : t);
  const candlesMs: PredictiveCandle[] = params.candles.map((c) => ({ ...c, time: toMs(c.time) }));
  const visionCoverage = detectVisionCoverage(candlesMs);
  const useEngine = Boolean(params.scoredBars && params.scoredBars.length > 0);

  // Упрощённая модель в режиме Full работает только на периоде с данными архива; для движка индексы не сдвигаем
  const effectiveCandles =
    !useEngine && params.mode === 'Full'
      ? candlesMs.filter((c) => typeof c.openInterest === 'number' && typeof c.longShortRatio === 'number')
      : candlesMs;

  const lastTime = effectiveCandles.length > 0 ? effectiveCandles[effectiveCandles.length - 1].time : 0;
  const holdoutMs = holdoutMonths * 30 * 24 * 3600 * 1000;
  const holdoutCutoffTime = Math.max(0, lastTime - holdoutMs);
  const holdoutStartIdx = effectiveCandles.findIndex((c) => c.time >= holdoutCutoffTime);
  const researchEnd = holdoutStartIdx >= 0 ? holdoutStartIdx : effectiveCandles.length;

  // Период ОТБОРА = всё до холдаута. Это не «вневыборочная» оценка (раньше называлась OOS): правила разрабатывались на этих данных.
  const researchCandles = effectiveCandles.slice(0, researchEnd);
  const scoredBars: BarLayerScores[] = useEngine
    ? (params.scoredBars as BarLayerScores[]).filter((b) => b.barIndex < researchEnd)
    : computeBarScoresNoLookahead(researchCandles, params.mode);

  const engineLayerKeys: LayerName[] = ['engine_htf', 'engine_structure', 'engine_momentum', 'engine_flow'];
  const layerKeys: Array<LayerName | 'composite'> = useEngine
    ? [...engineLayerKeys.filter((k) => scoredBars.some((b) => typeof b.layers[k] === 'number')), 'composite']
    : [
        'trend_structure',
        'mean_reversion_rsi',
        'volatility_breakout',
        ...(params.mode === 'Price+Flow' || params.mode === 'Full' ? (['taker_flow_cvd'] as LayerName[]) : []),
        ...(params.mode === 'Full' ? (['oi_ls_positioning'] as LayerName[]) : []),
        'composite',
      ];

  const collect = (
    bars: BarLayerScores[],
    candleArr: PredictiveCandle[],
    layer: LayerName | 'composite',
    h: number
  ) => {
    const xs: number[] = [];
    const ys: number[] = [];
    for (const bar of bars) {
      const ret = computeForwardReturnAtr(candleArr, bar.barIndex, h, bar.atr14);
      if (ret === null) continue;
      const s = layer === 'composite' ? bar.compositeScore : bar.layers[layer];
      if (typeof s !== 'number') continue;
      xs.push(s);
      ys.push(ret);
    }
    return { xs, ys };
  };

  const rawMetrics: Array<Omit<LayerHorizonMetric, 'qValueBH' | 'isSignificantBH'>> = [];

  for (const h of horizons) {
    for (const layer of layerKeys) {
      const { xs, ys } = collect(scoredBars, researchCandles, layer, h);

      const { observedIC, pValue } = blockPermutationTest(xs, ys, h, params.permutations ?? 200);
      const { ciLow, ciHigh } = blockBootstrapIC(xs, ys, h, params.bootstrapIterations ?? 200);

      let dirTotal = 0;
      let dirHits = 0;
      let scoreUp = 0;
      let retUp = 0;
      let signedSum = 0;
      for (let i = 0; i < xs.length; i++) {
        if (Math.abs(xs[i]) > 1e-6) signedSum += Math.sign(xs[i]) * ys[i];
        if (Math.abs(xs[i]) > 1e-6 && Math.abs(ys[i]) > 1e-6) {
          dirTotal += 1;
          if (Math.sign(xs[i]) === Math.sign(ys[i])) dirHits += 1;
          if (xs[i] > 0) scoreUp += 1;
          if (ys[i] > 0) retUp += 1;
        }
      }
      // Шанс совпадения знаков при независимости: учитывает дрейф рынка (в падающем рынке «50%» — неверная база)
      const pS = dirTotal > 0 ? scoreUp / dirTotal : 0.5;
      const pR = dirTotal > 0 ? retUp / dirTotal : 0.5;
      const chance = pS * pR + (1 - pS) * (1 - pR);

      rawMetrics.push({
        symbol: params.symbol,
        timeframe: params.timeframe,
        mode: params.mode,
        layer,
        horizon: h,
        n: xs.length,
        spearmanIC: Number(observedIC.toFixed(4)),
        ciLow,
        ciHigh,
        directionalHitRate: dirTotal > 0 ? Number((dirHits / dirTotal).toFixed(4)) : 0,
        pValueRaw: pValue,
        deciles: computeDecileTable(xs, ys),
        chanceHitRate: Number(chance.toFixed(4)),
        meanSignedForwardAtr: xs.length > 0 ? Number((signedSum / xs.length).toFixed(4)) : 0,
      });
    }
  }

  const metrics = applyBenjaminiHochberg(rawMetrics, 0.05);

  // Оценка издержек в R на основе типичной стоп-дистанции 1.5 * ATR / Close
  const stopPcts = scoredBars.map(
    (b) => (1.5 * b.atr14) / Math.max(1e-8, researchCandles[b.barIndex]?.close ?? 1)
  );
  const costReport = computeCostInRReport(stopPcts, params.roundTripCostPct ?? ROUND_TRIP_COST_PCT);

  const compositeMetrics = metrics.filter((m) => m.layer === 'composite');
  const minAdjustedQ =
    compositeMetrics.length > 0 ? Math.min(...compositeMetrics.map((m) => m.qValueBH)) : null;

  const h16 = compositeMetrics.find((m) => m.horizon === 16) ?? compositeMetrics[0];
  const oosWinRate = h16 ? h16.directionalHitRate : null;
  const randomEntryWinRate = h16?.chanceHitRate ?? 0.5;
  // Чистое МО из РЕАЛЬНОЙ средней доходности «по знаку скора» (в ATR → в R при стопе 1.5×ATR) минус издержки.
  // Раньше считалось как 2·hit−1−издержки, то есть как будто каждая сделка выигрывает/проигрывает ровно ±1R.
  const oosNetExpectancyR = h16
    ? Number((((h16.meanSignedForwardAtr ?? 0) / 1.5) - costReport.avgCostInR).toFixed(4))
    : null;
  // Перекрывающиеся окна: число независимых наблюдений ≈ n / горизонт
  const effectiveSamples = h16 ? Math.floor(h16.n / h16.horizon) : 0;

  // --- Отложенная выборка: оценивается ТОЛЬКО по явному запросу (один раз после заморозки кода)
  let holdoutReport: HoldoutPredictiveReport | null = null;
  let holdoutForVerdict:
    | { effectiveN: number; ic: number; pValue: number; netExpectancyR: number; researchIc: number }
    | null = null;
  if (params.evaluateHoldout && holdoutStartIdx >= 0) {
    const holdoutBars: BarLayerScores[] = useEngine
      ? (params.scoredBars as BarLayerScores[]).filter((b) => b.barIndex >= holdoutStartIdx)
      : computeBarScoresNoLookahead(effectiveCandles, params.mode).filter((b) => b.barIndex >= holdoutStartIdx);
    const hMetrics: HoldoutHorizonMetric[] = [];
    for (const h of horizons) {
      const { xs, ys } = collect(holdoutBars, effectiveCandles, 'composite', h);
      const { observedIC, pValue } = blockPermutationTest(xs, ys, h, params.permutations ?? 200);
      let signedSum = 0;
      for (let i = 0; i < xs.length; i++) if (Math.abs(xs[i]) > 1e-6) signedSum += Math.sign(xs[i]) * ys[i];
      hMetrics.push({
        horizon: h,
        n: xs.length,
        effectiveN: Math.floor(xs.length / h),
        spearmanIC: Number(observedIC.toFixed(4)),
        pValueRaw: pValue,
        meanSignedForwardAtr: xs.length > 0 ? Number((signedSum / xs.length).toFixed(4)) : 0,
      });
    }
    holdoutReport = { startTime: holdoutCutoffTime, barsCount: holdoutBars.length, metrics: hMetrics };
    const hh = hMetrics.find((m) => m.horizon === 16) ?? hMetrics[0];
    if (hh && h16) {
      holdoutForVerdict = {
        effectiveN: hh.effectiveN,
        ic: hh.spearmanIC,
        pValue: hh.pValueRaw,
        netExpectancyR: Number(((hh.meanSignedForwardAtr / 1.5) - costReport.avgCostInR).toFixed(4)),
        researchIc: h16.spearmanIC,
      };
    }
  }

  const verdict = determineEdgeVerdict({
    oosSampleCount: effectiveSamples,
    minAdjustedQ,
    oosNetExpectancyR,
    oosWinRate,
    randomEntryWinRate,
    holdout: holdoutForVerdict,
    requireHoldout: true,
  });

  return {
    symbol: params.symbol,
    timeframe: params.timeframe,
    mode: params.mode,
    horizons,
    visionCoverage,
    holdoutGuard: {
      holdoutMonths,
      holdoutCutoffTime,
      holdoutTouched: Boolean(params.evaluateHoldout),
      variantsTestedCount: params.variantsTestedCount ?? 1,
    },
    metrics,
    costReport,
    verdict,
    holdout: holdoutReport,
    scoreSource: useEngine ? 'engine' : 'fallback_simple_model',
  };
}

export function poolPredictiveReports(
  reports: PredictivePowerReport[]
): {
  symbolsCount: number;
  pooledMetrics: LayerHorizonMetric[];
  verdict: EdgeVerdictBanner;
} {
  const grouped = new Map<string, LayerHorizonMetric[]>();
  for (const rep of reports) {
    for (const m of rep.metrics) {
      const key = `${m.mode}|${m.layer}|${m.horizon}`;
      const list = grouped.get(key) ?? [];
      list.push(m);
      grouped.set(key, list);
    }
  }

  const rawPooled: Array<Omit<LayerHorizonMetric, 'qValueBH' | 'isSignificantBH'>> = [];
  for (const [, list] of Array.from(grouped.entries())) {
    const totalN = list.reduce((acc, m) => acc + m.n, 0);
    if (totalN === 0) continue;
    const weightedIC = list.reduce((acc, m) => acc + m.spearmanIC * m.n, 0) / totalN;
    const weightedHit = list.reduce((acc, m) => acc + m.directionalHitRate * m.n, 0) / totalN;
    const weightedChance = list.reduce((acc, m) => acc + (m.chanceHitRate ?? 0.5) * m.n, 0) / totalN;
    const weightedSigned = list.reduce((acc, m) => acc + (m.meanSignedForwardAtr ?? 0) * m.n, 0) / totalN;
    // p-value объединяется по Бонферрони (min p × число монет): валидно при ЛЮБОЙ зависимости между монетами.
    // (Раньше бралась медиана p — это не p-value; крипторынок сильно коррелирован, независимость нереалистична.)
    const minP = Math.min(...list.map((m) => m.pValueRaw));
    const pooledP = Math.min(1, minP * list.length);
    // Доверительный интервал: ОГИБАЮЩАЯ по монетам (раньше усреднялись границы, что некорректно)
    const ciLow = Math.min(...list.map((m) => m.ciLow));
    const ciHigh = Math.max(...list.map((m) => m.ciHigh));

    rawPooled.push({
      symbol: `POOLED (${list.length})`,
      timeframe: list[0].timeframe,
      mode: list[0].mode,
      layer: list[0].layer,
      horizon: list[0].horizon,
      n: totalN,
      spearmanIC: Number(weightedIC.toFixed(4)),
      ciLow: Number(ciLow.toFixed(4)),
      ciHigh: Number(ciHigh.toFixed(4)),
      directionalHitRate: Number(weightedHit.toFixed(4)),
      pValueRaw: pooledP,
      deciles: list[0].deciles,
      chanceHitRate: Number(weightedChance.toFixed(4)),
      meanSignedForwardAtr: Number(weightedSigned.toFixed(4)),
    });
  }

  const pooledMetrics = applyBenjaminiHochberg(rawPooled, 0.05);
  const comp = pooledMetrics.filter((m) => m.layer === 'composite');
  const minQ = comp.length > 0 ? Math.min(...comp.map((m) => m.qValueBH)) : null;
  const h16 = comp.find((m) => m.horizon === 16) ?? comp[0];
  const avgCost =
    reports.length > 0 ? reports.reduce((a, r) => a + r.costReport.avgCostInR, 0) / reports.length : 0;
  const oosWin = h16 ? h16.directionalHitRate : null;
  const oosNetExp = h16
    ? Number((((h16.meanSignedForwardAtr ?? 0) / 1.5) - avgCost).toFixed(4))
    : null;
  // Эффективный n: монеты коррелированы, поэтому берём СРЕДНИЙ по монете n/горизонт, а не сумму
  const effN = h16 ? Math.floor(h16.n / Math.max(1, reports.length) / h16.horizon) : 0;

  const verdict = determineEdgeVerdict({
    oosSampleCount: effN,
    minAdjustedQ: minQ,
    oosNetExpectancyR: oosNetExp,
    oosWinRate: oosWin,
    randomEntryWinRate: h16?.chanceHitRate ?? 0.5,
    requireHoldout: true,
    // холдаут объединённо не оценивается: смотрите отчёты по монетам (evaluateHoldout)
    holdout: null,
  });

  return {
    symbolsCount: reports.length,
    pooledMetrics,
    verdict,
  };
}
