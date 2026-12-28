export type EvaluationMode = 'Price-only' | 'Price+Flow' | 'Full';

export interface CalibrationBucket {
  bucket: string;
  count: number;
  winRate: number;
  ciLow?: number;
  ciHigh?: number;
}

export interface Stage27Calibration {
  trainedMode: EvaluationMode;
  totalTrades: number;
  buckets: CalibrationBucket[];
  trainedAtIso: string;
}

export const MIN_CALIBRATION_TRADES_PER_MODE = 200;
export const MIN_CALIBRATION_TRADES_PER_BUCKET = 30;

// ---------------------------------------------------------------------------
// A1. Баннер калибровки (разделение trainedMode и currentMode)
// ---------------------------------------------------------------------------
export interface CalibrationBannerState {
  status: 'applied' | 'mode_mismatch' | 'insufficient_data';
  trainedMode: EvaluationMode | null;
  currentMode: EvaluationMode;
  message: string;
}

export function isCalibrationEligible(
  calibration: Stage27Calibration | null,
  currentMode: EvaluationMode,
  bucketKey: string
): boolean {
  if (!calibration) return false;
  if (calibration.trainedMode !== currentMode) return false;
  if (calibration.totalTrades < MIN_CALIBRATION_TRADES_PER_MODE) return false;
  const bucket = calibration.buckets.find((b) => b.bucket === bucketKey);
  if (!bucket || bucket.count < MIN_CALIBRATION_TRADES_PER_BUCKET) return false;
  return true;
}

export function getCalibrationBannerState(
  calibration: Stage27Calibration | null,
  currentMode: EvaluationMode,
  bucketKey?: string
): CalibrationBannerState {
  if (!calibration) {
    return {
      status: 'insufficient_data',
      trainedMode: null,
      currentMode,
      message: `Калибровка отсутствует; текущий режим ${currentMode} — используется сырой скор`,
    };
  }

  if (calibration.trainedMode !== currentMode) {
    return {
      status: 'mode_mismatch',
      trainedMode: calibration.trainedMode,
      currentMode,
      message: `Калибровка обучена на режиме ${calibration.trainedMode}; текущий режим ${currentMode} — не применяется`,
    };
  }

  const bucket = bucketKey
    ? calibration.buckets.find((b) => b.bucket === bucketKey)
    : undefined;
  const hasEnoughModeTrades =
    calibration.totalTrades >= MIN_CALIBRATION_TRADES_PER_MODE;
  const hasEnoughBucketTrades = bucketKey
    ? Boolean(bucket && bucket.count >= MIN_CALIBRATION_TRADES_PER_BUCKET)
    : calibration.buckets.some((b) => b.count >= MIN_CALIBRATION_TRADES_PER_BUCKET);

  if (!hasEnoughModeTrades || !hasEnoughBucketTrades) {
    return {
      status: 'insufficient_data',
      trainedMode: calibration.trainedMode,
      currentMode,
      message: `Недостаточно сделок для калибровки в режиме ${currentMode} (${calibration.totalTrades}/${MIN_CALIBRATION_TRADES_PER_MODE} на режим, минимум ${MIN_CALIBRATION_TRADES_PER_BUCKET} в корзине) — не применяется`,
    };
  }

  return {
    status: 'applied',
    trainedMode: calibration.trainedMode,
    currentMode,
    message: `Калибровка обучена на режиме ${calibration.trainedMode} и применяется к текущему режиму ${currentMode}`,
  };
}

// ---------------------------------------------------------------------------
// A2. Brier: сырой скор, после калибровки и константный прогноз (базовая частота)
// ---------------------------------------------------------------------------
export interface OosBrierSample {
  rawScore: number; // 0..100
  bucketKey: string;
  won: boolean;
}

export interface BrierReport {
  brierRaw: number;
  brierCalibrated: number | null;
  brierBaseline: number;
  baseRate: number;
  brierSkillScore: number | null;
  calibrationAppliedToOos: boolean;
  oosCount: number;
}

export function fitCalibrationOnIS(
  samples: OosBrierSample[],
  trainedMode: EvaluationMode
): Stage27Calibration {
  const map = new Map<string, { wins: number; total: number }>();
  for (const s of samples) {
    const cur = map.get(s.bucketKey) ?? { wins: 0, total: 0 };
    cur.total += 1;
    if (s.won) cur.wins += 1;
    map.set(s.bucketKey, cur);
  }

  const buckets: CalibrationBucket[] = [];
  for (const [bucket, stats] of Array.from(map.entries())) {
    buckets.push({
      bucket,
      count: stats.total,
      winRate: stats.total > 0 ? stats.wins / stats.total : 0,
    });
  }

  return {
    trainedMode,
    totalTrades: samples.length,
    buckets,
    trainedAtIso: new Date().toISOString(),
  };
}

export function computeBrierReport(
  oosSamples: OosBrierSample[],
  calibration: Stage27Calibration | null,
  currentMode: EvaluationMode
): BrierReport {
  const n = oosSamples.length;
  if (n === 0) {
    return {
      brierRaw: 0,
      brierCalibrated: null,
      brierBaseline: 0,
      baseRate: 0,
      brierSkillScore: null,
      calibrationAppliedToOos: false,
      oosCount: 0,
    };
  }

  const wins = oosSamples.reduce((acc, s) => acc + (s.won ? 1 : 0), 0);
  const baseRate = wins / n;

  let sumRaw = 0;
  let sumBase = 0;
  let sumCal = 0;
  let appliedCount = 0;

  const bucketMap = new Map<string, CalibrationBucket>();
  if (calibration && calibration.trainedMode === currentMode) {
    for (const b of calibration.buckets) {
      bucketMap.set(b.bucket, b);
    }
  }

  for (const s of oosSamples) {
    const y = s.won ? 1 : 0;
    const pRaw = Math.max(0, Math.min(1, s.rawScore / 100));
    sumRaw += (pRaw - y) ** 2;
    sumBase += (baseRate - y) ** 2;

    const b = bucketMap.get(s.bucketKey);
    if (
      calibration &&
      calibration.trainedMode === currentMode &&
      calibration.totalTrades >= MIN_CALIBRATION_TRADES_PER_MODE &&
      b &&
      b.count >= MIN_CALIBRATION_TRADES_PER_BUCKET
    ) {
      sumCal += (b.winRate - y) ** 2;
      appliedCount += 1;
    } else {
      sumCal += (pRaw - y) ** 2;
    }
  }

  const brierRaw = Number((sumRaw / n).toFixed(6));
  const brierBaseline = Number((sumBase / n).toFixed(6));
  const calibrationAppliedToOos = appliedCount > 0;
  const brierCalibrated = calibrationAppliedToOos
    ? Number((sumCal / n).toFixed(6))
    : null;
  const brierSkillScore =
    brierCalibrated !== null && brierBaseline > 0
      ? Number((1 - brierCalibrated / brierBaseline).toFixed(6))
      : null;

  return {
    brierRaw,
    brierCalibrated,
    brierBaseline,
    baseRate: Number(baseRate.toFixed(6)),
    brierSkillScore,
    calibrationAppliedToOos,
    oosCount: n,
  };
}

// ---------------------------------------------------------------------------
// A3. Запрет показа «Вероятность (калибр.)» при <200 сделок и <30 в корзине
// ---------------------------------------------------------------------------
export interface ScoreDisplayModel {
  isCalibrated: boolean;
  label: string;
  primaryValue: string;
  baselineRandomWinRatePct: number;
  secondaryNote: string;
}

export function formatScoreDisplay(params: {
  rawScore: number;
  bucketKey: string;
  currentMode: EvaluationMode;
  calibration: Stage27Calibration | null;
  randomEntryBaselineWinRate: number; // 0..1 (например, 1 / (1 + RR) или эмпирическая)
}): ScoreDisplayModel {
  const baselinePct = Number((params.randomEntryBaselineWinRate * 100).toFixed(1));
  const eligible = isCalibrationEligible(
    params.calibration,
    params.currentMode,
    params.bucketKey
  );

  if (eligible && params.calibration) {
    const bucket = params.calibration.buckets.find(
      (b) => b.bucket === params.bucketKey
    )!;
    const calPct = Number((bucket.winRate * 100).toFixed(1));
    return {
      isCalibrated: true,
      label: 'Вероятность (калибр.)',
      primaryValue: `${calPct}%`,
      baselineRandomWinRatePct: baselinePct,
      secondaryNote: `Базовая частота случайного входа: ${baselinePct}% (n=${bucket.count})`,
    };
  }

  return {
    isCalibrated: false,
    label: 'Скор (не калиброван)',
    primaryValue: `${Math.round(params.rawScore)} / 100`,
    baselineRandomWinRatePct: baselinePct,
    secondaryNote: `Базовая частота случайного входа: ${baselinePct}%`,
  };
}

// ---------------------------------------------------------------------------
// A4. Глубокий стакан (±0.1% и ±0.5%) с проверкой покрытия
// ---------------------------------------------------------------------------
export interface OrderbookLevel {
  price: number;
  qty: number;
}

export interface OrderbookBandMetrics {
  bandPct: number;
  covered: boolean;
  statusText: string;
  bidNotional: number | null;
  askNotional: number | null;
  imbalance: number | null; // -1..+1
}

export interface DeepOrderbookAnalysis {
  midPrice: number;
  bidCoveragePct: number;
  askCoveragePct: number;
  band01: OrderbookBandMetrics;
  band05: OrderbookBandMetrics;
  layerWeight: number; // 0 если хотя бы одна полоса не покрыта данными
}

export class LocalDiffOrderbook {
  private bids = new Map<number, number>();
  private asks = new Map<number, number>();
  public lastUpdateId = 0;

  public applySnapshot(
    bids: Array<[string | number, string | number]>,
    asks: Array<[string | number, string | number]>,
    lastUpdateId: number
  ): void {
    this.bids.clear();
    this.asks.clear();
    for (const [p, q] of bids) {
      const price = Number(p);
      const qty = Number(q);
      if (qty > 0) this.bids.set(price, qty);
    }
    for (const [p, q] of asks) {
      const price = Number(p);
      const qty = Number(q);
      if (qty > 0) this.asks.set(price, qty);
    }
    this.lastUpdateId = lastUpdateId;
  }

  public applyDiffEvent(event: {
    U: number;
    u: number;
    b: Array<[string | number, string | number]>;
    a: Array<[string | number, string | number]>;
  }): boolean {
    if (event.u <= this.lastUpdateId) return false;
    for (const [p, q] of event.b) {
      const price = Number(p);
      const qty = Number(q);
      if (qty === 0) this.bids.delete(price);
      else this.bids.set(price, qty);
    }
    for (const [p, q] of event.a) {
      const price = Number(p);
      const qty = Number(q);
      if (qty === 0) this.asks.delete(price);
      else this.asks.set(price, qty);
    }
    this.lastUpdateId = event.u;
    return true;
  }

  public getLevels(): { bids: OrderbookLevel[]; asks: OrderbookLevel[] } {
    const bids = Array.from(this.bids.entries())
      .map(([price, qty]) => ({ price, qty }))
      .sort((a, b) => b.price - a.price);
    const asks = Array.from(this.asks.entries())
      .map(([price, qty]) => ({ price, qty }))
      .sort((a, b) => a.price - b.price);
    return { bids, asks };
  }
}

function evaluateSingleBand(
  bids: OrderbookLevel[],
  asks: OrderbookLevel[],
  midPrice: number,
  bandPct: number
): OrderbookBandMetrics {
  const lowerBound = midPrice * (1 - bandPct);
  const upperBound = midPrice * (1 + bandPct);
  const minBidPrice = bids[bids.length - 1].price;
  const maxAskPrice = asks[asks.length - 1].price;

  const covered = minBidPrice <= lowerBound && maxAskPrice >= upperBound;
  if (!covered) {
    return {
      bandPct,
      covered: false,
      statusText: 'нет данных',
      bidNotional: null,
      askNotional: null,
      imbalance: null,
    };
  }

  let bidNotional = 0;
  for (const b of bids) {
    if (b.price >= lowerBound) {
      bidNotional += b.price * b.qty;
    } else {
      break;
    }
  }

  let askNotional = 0;
  for (const a of asks) {
    if (a.price <= upperBound) {
      askNotional += a.price * a.qty;
    } else {
      break;
    }
  }

  const denom = bidNotional + askNotional;
  const imbalance = denom > 0 ? (bidNotional - askNotional) / denom : 0;

  return {
    bandPct,
    covered: true,
    statusText: 'OK',
    bidNotional: Number(bidNotional.toFixed(2)),
    askNotional: Number(askNotional.toFixed(2)),
    imbalance: Number(imbalance.toFixed(6)),
  };
}

export function analyzeDeepOrderbook(
  rawBids: OrderbookLevel[],
  rawAsks: OrderbookLevel[],
  baseLayerWeight = 1
): DeepOrderbookAnalysis {
  const bids = [...rawBids].filter((l) => l.qty > 0).sort((a, b) => b.price - a.price);
  const asks = [...rawAsks].filter((l) => l.qty > 0).sort((a, b) => a.price - b.price);

  if (bids.length === 0 || asks.length === 0) {
    const emptyBand = (bandPct: number): OrderbookBandMetrics => ({
      bandPct,
      covered: false,
      statusText: 'нет данных',
      bidNotional: null,
      askNotional: null,
      imbalance: null,
    });
    return {
      midPrice: 0,
      bidCoveragePct: 0,
      askCoveragePct: 0,
      band01: emptyBand(0.001),
      band05: emptyBand(0.005),
      layerWeight: 0,
    };
  }

  const midPrice = (bids[0].price + asks[0].price) / 2;
  const bidCoveragePct = (midPrice - bids[bids.length - 1].price) / midPrice;
  const askCoveragePct = (asks[asks.length - 1].price - midPrice) / midPrice;

  const band01 = evaluateSingleBand(bids, asks, midPrice, 0.001);
  const band05 = evaluateSingleBand(bids, asks, midPrice, 0.005);

  const layerWeight = band01.covered && band05.covered ? baseLayerWeight : 0;

  return {
    midPrice,
    bidCoveragePct,
    askCoveragePct,
    band01,
    band05,
    layerWeight,
  };
}

// ---------------------------------------------------------------------------
// A5. Крупные сделки: 99.5-й перцентиль нотионала за 24ч + точный side по isBuyerMaker
// ---------------------------------------------------------------------------
export interface RawAggTrade {
  id: number;
  price: number;
  qty: number;
  time: number;
  isBuyerMaker: boolean; // Binance: true => Taker SELL, false => Taker BUY
}

export interface WhaleTradesReport {
  thresholdNotional: number;
  thresholdSource: 'p99_5_24h' | 'ticker_absolute';
  totalTrades24h: number;
  whaleBuyCount: number;
  whaleSellCount: number;
  whaleBuyNotional: number;
  whaleSellNotional: number;
  netDeltaNotional: number;
  imbalance: number; // -1..+1
}

export function analyzeWhaleTrades(
  trades24h: RawAggTrade[],
  tickerAbsoluteFloorNotional = 0
): WhaleTradesReport {
  if (trades24h.length === 0) {
    return {
      thresholdNotional: tickerAbsoluteFloorNotional,
      thresholdSource: 'ticker_absolute',
      totalTrades24h: 0,
      whaleBuyCount: 0,
      whaleSellCount: 0,
      whaleBuyNotional: 0,
      whaleSellNotional: 0,
      netDeltaNotional: 0,
      imbalance: 0,
    };
  }

  const notionals = trades24h
    .map((t) => t.price * t.qty)
    .sort((a, b) => a - b);

  // Топ 0.5% сделок => 99.5-й перцентиль
  const idx = Math.min(
    notionals.length - 1,
    Math.floor(0.995 * (notionals.length - 1))
  );
  const p995 = notionals[idx];
  const usePercentile = notionals.length >= 200 && p995 >= tickerAbsoluteFloorNotional;
  const thresholdNotional = usePercentile ? p995 : Math.max(p995, tickerAbsoluteFloorNotional);

  let whaleBuyCount = 0;
  let whaleSellCount = 0;
  let whaleBuyNotional = 0;
  let whaleSellNotional = 0;

  for (const t of trades24h) {
    const notional = t.price * t.qty;
    if (notional < thresholdNotional) continue;
    // ВАЖНО: без искусственного выравнивания 50/50!
    // На Binance aggTrades: isBuyerMaker === false означает рыночную покупку (Taker Buy).
    if (!t.isBuyerMaker) {
      whaleBuyCount += 1;
      whaleBuyNotional += notional;
    } else {
      whaleSellCount += 1;
      whaleSellNotional += notional;
    }
  }

  const totalNotional = whaleBuyNotional + whaleSellNotional;
  const netDeltaNotional = whaleBuyNotional - whaleSellNotional;
  const imbalance = totalNotional > 0 ? netDeltaNotional / totalNotional : 0;

  return {
    thresholdNotional: Number(thresholdNotional.toFixed(2)),
    thresholdSource: usePercentile ? 'p99_5_24h' : 'ticker_absolute',
    totalTrades24h: trades24h.length,
    whaleBuyCount,
    whaleSellCount,
    whaleBuyNotional: Number(whaleBuyNotional.toFixed(2)),
    whaleSellNotional: Number(whaleSellNotional.toFixed(2)),
    netDeltaNotional: Number(netDeltaNotional.toFixed(2)),
    imbalance: Number(imbalance.toFixed(6)),
  };
}

// ---------------------------------------------------------------------------
// A6. L/S ratio: перцентиль и z-score за 30 дней; константа => балл 0
// ---------------------------------------------------------------------------
export interface LongShortNormalizedResult {
  currentValue: number;
  percentile: number; // 0..100
  zScore: number;
  skew: 'CROWDED_LONG' | 'CROWDED_SHORT' | 'NEUTRAL';
  signedScore: number; // -100..+100 (контр-трендовый при перекосе >90% / <10%)
  isConstantOrInsufficient: boolean;
}

export function normalizeLongShortRatio(
  history30d: number[],
  currentValue: number
): LongShortNormalizedResult {
  const n = history30d.length;
  if (n < 10) {
    return {
      currentValue,
      percentile: 50,
      zScore: 0,
      skew: 'NEUTRAL',
      signedScore: 0,
      isConstantOrInsufficient: true,
    };
  }

  const mean = history30d.reduce((acc, v) => acc + v, 0) / n;
  const variance =
    history30d.reduce((acc, v) => acc + (v - mean) ** 2, 0) / n;
  const stdDev = Math.sqrt(variance);

  // Постоянное значение L/S не должно давать ненулевой балл
  if (stdDev < 1e-8) {
    return {
      currentValue,
      percentile: 50,
      zScore: 0,
      skew: 'NEUTRAL',
      signedScore: 0,
      isConstantOrInsufficient: true,
    };
  }

  let lessCount = 0;
  let equalCount = 0;
  for (const v of history30d) {
    if (v < currentValue) lessCount += 1;
    else if (Math.abs(v - currentValue) < 1e-12) equalCount += 1;
  }

  const percentile = ((lessCount + 0.5 * equalCount) / n) * 100;
  const zScore = (currentValue - mean) / stdDev;

  // Перекос = верхние 10% (>=90) или нижние 10% (<=10)
  if (percentile >= 90) {
    const intensity = Math.min(1, (percentile - 90) / 10);
    return {
      currentValue,
      percentile: Number(percentile.toFixed(2)),
      zScore: Number(zScore.toFixed(4)),
      skew: 'CROWDED_LONG',
      signedScore: Number((-intensity * 100).toFixed(2)),
      isConstantOrInsufficient: false,
    };
  }

  if (percentile <= 10) {
    const intensity = Math.min(1, (10 - percentile) / 10);
    return {
      currentValue,
      percentile: Number(percentile.toFixed(2)),
      zScore: Number(zScore.toFixed(4)),
      skew: 'CROWDED_SHORT',
      signedScore: Number((intensity * 100).toFixed(2)),
      isConstantOrInsufficient: false,
    };
  }

  return {
    currentValue,
    percentile: Number(percentile.toFixed(2)),
    zScore: Number(zScore.toFixed(4)),
    skew: 'NEUTRAL',
    signedScore: 0,
    isConstantOrInsufficient: false,
  };
}

// ---------------------------------------------------------------------------
// A7. Единое правило стопа сценариев: структурный экстремум ± k * ATR
// ---------------------------------------------------------------------------
export interface ScenarioStopInput {
  scenarioId: 1 | 2 | 3;
  name: string;
  direction: 'LONG' | 'SHORT';
  entryPrice: number;
  structuralExtremum: number; // swingLow для LONG, swingHigh для SHORT
  atr: number;
  kAtr: number;
  targetPrice: number;
}

export interface ScenarioStopOutput extends ScenarioStopInput {
  stopLoss: number;
  stopDistance: number;
  rr: number;
}

export function computeScenarioStop(input: ScenarioStopInput): ScenarioStopOutput {
  const buffer = input.kAtr * input.atr;
  const stopLoss =
    input.direction === 'LONG'
      ? input.structuralExtremum - buffer
      : input.structuralExtremum + buffer;

  const stopDistance =
    input.direction === 'LONG'
      ? Math.max(1e-8, input.entryPrice - stopLoss)
      : Math.max(1e-8, stopLoss - input.entryPrice);

  const rewardDistance =
    input.direction === 'LONG'
      ? Math.max(0, input.targetPrice - input.entryPrice)
      : Math.max(0, input.entryPrice - input.targetPrice);

  return {
    ...input,
    stopLoss: Number(stopLoss.toFixed(6)),
    stopDistance: Number(stopDistance.toFixed(6)),
    rr: Number((rewardDistance / stopDistance).toFixed(4)),
  };
}

export function buildThreeScenarios(params: {
  direction: 'LONG' | 'SHORT';
  atr: number;
  entries: [number, number, number];
  structuralExtrema: [number, number, number];
  targets: [number, number, number];
  kMultipliers?: [number, number, number];
}): [ScenarioStopOutput, ScenarioStopOutput, ScenarioStopOutput] {
  const ks = params.kMultipliers ?? [0.5, 0.75, 1.0];
  const names = [
    'Сценарий 1 (Базовый)',
    'Сценарий 2 (Ретест зоны)',
    'Сценарий 3 (Глубокий свип)',
  ];

  return [0, 1, 2].map((i) =>
    computeScenarioStop({
      scenarioId: (i + 1) as 1 | 2 | 3,
      name: names[i],
      direction: params.direction,
      entryPrice: params.entries[i],
      structuralExtremum: params.structuralExtrema[i],
      atr: params.atr,
      kAtr: ks[i],
      targetPrice: params.targets[i],
    })
  ) as [ScenarioStopOutput, ScenarioStopOutput, ScenarioStopOutput];
}

