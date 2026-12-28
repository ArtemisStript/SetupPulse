import { BacktestMode, BacktestTrade, SetupDirection, Timeframe } from '@/types/setup';
import { getCandleCloseTimeSec, timeframeToSeconds } from './timeframe';

export type UtcSessionCode = 'ASIA' | 'EUROPE' | 'OVERLAP_EU_US' | 'US';

export interface EdgeSample extends BacktestTrade {
  regime: string;
  session: 'Азия (00–08 UTC)' | 'Европа (08–16 UTC)' | 'США (16–24 UTC)';
  scoreBucket: '55–65' | '65–75' | '75+';
  alignedLayersCount: number;
  stopDistancePct: number;
  htfConfirmed: boolean;
  flowConfirmed: boolean;
  structureSwept: boolean;
}

export interface EdgeDiscoverySignalSample {
  symbol: string;
  timeframe: Timeframe;
  barTimeSec: number;
  direction: SetupDirection;
  rawScore: number;
  bucket: string;
  regime: string;
  dayOfWeekUtc: number;
  hourUtc: number;
  session: UtcSessionCode;
  stopDistancePct: number;
  netRR: number;
  costShareOfRiskPct: number;
  atrPct: number;
  layerScores: {
    htf: number;
    structure: number;
    momentum: number;
    derivatives: number;
    orderflow: number;
  };
  outcome: 'WIN' | 'LOSS' | 'TIMEOUT';
  grossR: number;
  costR: number;
  fundingR: number;
  resultR: number;
  isHoldout: boolean;
}

export interface EdgePeriodWindow {
  startTimeSec: number;
  endTimeSec: number;
  label: string;
}

export interface EdgeSliceMetrics {
  tradesCount: number;
  winRatePct: number;
  avgGrossR: number;
  avgNetR: number;
  totalNetR: number;
  tStat: number;
  pValue: number;
}

export interface EdgeSliceRow {
  sliceId: string;
  sliceKey: string;
  dimension: string;
  definition: string;
  symbolSpec: string;
  timeframeSpec: string;
  regimeSpec: string;
  conditionSpec: string;
  searchPeriodLabel: string;
  searchTradesCount: number;
  searchWinRatePct: number;
  searchAvgGrossR: number;
  searchAvgNetR: number;
  searchTotalNetR: number;
  searchTStat: number;
  searchPValue: number;
  searchQValueBH: number;
  confirmTradesCount: number;
  confirmWinRatePct: number;
  confirmAvgGrossR: number;
  confirmAvgNetR: number;
  confirmTotalNetR: number;
  avgNetR: number;
  isSignificantBH: boolean;
  signMatched: boolean;
  isConfirmed: boolean;
}

export interface LayerAblationRow {
  layerId: 'htf' | 'structure' | 'momentum' | 'derivatives' | 'orderflow';
  alignedCount: number;
  unalignedCount: number;
  alignedAvgNetR: number;
  unalignedAvgNetR: number;
  liftAvgNetR: number;
}

export interface EdgeDiscoveryReport {
  mode: BacktestMode;
  searchMonths: number;
  confirmMonths: number;
  searchPeriod: EdgePeriodWindow;
  confirmPeriod: EdgePeriodWindow;
  totalSignals: number;
  totalTestedSlices: number;
  confirmedSlicesCount: number;
  searchSamplesCount: number;
  confirmSamplesCount: number;
  slices: EdgeSliceRow[];
  allSlices: EdgeSliceRow[];
  confirmedSlices: EdgeSliceRow[];
  layerAblation: LayerAblationRow[];
  generatedAt: number;
}

/** Минимум сделок в проверочном периоде, чтобы срез мог считаться подтверждённым */
export const MIN_CONFIRM_TRADES = 30;

/** ln Γ(x) — приближение Ланцоша */
function logGamma(x: number): number {
  const c = [
    76.18009172947146, -86.50532032941677, 24.01409824083091, -1.231739572450155,
    0.1208650973866179e-2, -0.5395239384953e-5,
  ];
  let y = x;
  let tmp = x + 5.5;
  tmp -= (x + 0.5) * Math.log(tmp);
  let ser = 1.000000000190015;
  for (let j = 0; j < 6; j++) ser += c[j] / ++y;
  return -tmp + Math.log((2.5066282746310005 * ser) / x);
}

/** Регуляризованная неполная бета I_x(a, b) (цепная дробь, Numerical Recipes) */
function regularizedIncompleteBeta(x: number, a: number, b: number): number {
  if (x <= 0) return 0;
  if (x >= 1) return 1;
  const bt = Math.exp(logGamma(a + b) - logGamma(a) - logGamma(b) + a * Math.log(x) + b * Math.log(1 - x));
  const betacf = (xx: number, aa: number, bb: number): number => {
    const MAXIT = 200;
    const EPS = 3e-14;
    const FPMIN = 1e-300;
    const qab = aa + bb;
    const qap = aa + 1;
    const qam = aa - 1;
    let c2 = 1;
    let d = 1 - (qab * xx) / qap;
    if (Math.abs(d) < FPMIN) d = FPMIN;
    d = 1 / d;
    let h = d;
    for (let m = 1; m <= MAXIT; m++) {
      const m2 = 2 * m;
      let aaa = (m * (bb - m) * xx) / ((qam + m2) * (aa + m2));
      d = 1 + aaa * d;
      if (Math.abs(d) < FPMIN) d = FPMIN;
      c2 = 1 + aaa / c2;
      if (Math.abs(c2) < FPMIN) c2 = FPMIN;
      d = 1 / d;
      h *= d * c2;
      aaa = (-(aa + m) * (qab + m) * xx) / ((aa + m2) * (qap + m2));
      d = 1 + aaa * d;
      if (Math.abs(d) < FPMIN) d = FPMIN;
      c2 = 1 + aaa / c2;
      if (Math.abs(c2) < FPMIN) c2 = FPMIN;
      d = 1 / d;
      const del = d * c2;
      h *= del;
      if (Math.abs(del - 1) < EPS) break;
    }
    return h;
  };
  return x < (a + 1) / (a + b + 2)
    ? (bt * betacf(x, a, b)) / a
    : 1 - (bt * betacf(1 - x, b, a)) / b;
}

/** Односторонний p-value Стьюдента: P(T > t) при df степенях свободы. */
export function studentTUpperTail(t: number, df: number): number {
  if (!(df > 0)) return 1;
  const x = df / (df + t * t);
  const tail = 0.5 * regularizedIncompleteBeta(x, df / 2, 0.5);
  return t >= 0 ? tail : 1 - tail;
}

export function classifyUtcSession(hourUtc: number): UtcSessionCode {
  const h = ((Math.floor(hourUtc) % 24) + 24) % 24;
  if (h >= 7 && h < 13) return 'EUROPE';
  if (h >= 13 && h < 17) return 'OVERLAP_EU_US';
  if (h >= 17 && h < 21) return 'US';
  return 'ASIA';
}

export function computeOneSidedExpectancyStats(returnsR: number[]): {
  tStat: number;
  pValue: number;
} {
  const n = returnsR.length;
  if (n < 5) {
    return { tStat: 0, pValue: 1 };
  }
  const mean = returnsR.reduce((s, v) => s + v, 0) / n;
  if (mean <= 0) {
    return { tStat: 0, pValue: 1 };
  }
  const variance =
    returnsR.reduce((s, v) => s + (v - mean) * (v - mean), 0) / Math.max(1, n - 1);
  const std = Math.sqrt(variance);
  if (std <= 1e-9) {
    return { tStat: 99, pValue: 1e-12 };
  }
  const tStat = mean / (std / Math.sqrt(n));
  // Распределение Стьюдента (n−1 степеней свободы): нормальное приближение при n 5–30 занижало p-value
  // и пропускало шумовые срезы.
  const pValue = Math.max(1e-12, Math.min(1, studentTUpperTail(tStat, n - 1)));
  return {
    tStat: Number(tStat.toFixed(3)),
    pValue: Number(pValue.toFixed(6)),
  };
}

/**
 * Односторонний p-value проверки H0: E[netR] <= 0 против H1: E[netR] > 0.
 */
export function computeOneSidedExpectancyPValue(returnsR: number[]): number {
  return computeOneSidedExpectancyStats(returnsR).pValue;
}

/**
 * Процедура Benjamini–Hochberg (step-up FDR) по ВСЕМУ семейству из M проверенных гипотез.
 */
export function computeBenjaminiHochbergQValues(pValues: number[]): number[] {
  const m = pValues.length;
  if (m === 0) return [];
  const indexed = pValues.map((p, idx) => ({ p, idx })).sort((a, b) => a.p - b.p);
  const rawQ = new Array<number>(m);
  for (let rank = 1; rank <= m; rank++) {
    rawQ[rank - 1] = Math.min(1, (indexed[rank - 1].p * m) / rank);
  }
  for (let i = m - 2; i >= 0; i--) {
    rawQ[i] = Math.min(rawQ[i], rawQ[i + 1]);
  }
  const qValues = new Array<number>(m);
  for (let i = 0; i < m; i++) {
    qValues[indexed[i].idx] = Number(rawQ[i].toFixed(6));
  }
  return qValues;
}

export const applyBenjaminiHochberg = computeBenjaminiHochbergQValues;

export function formatUtcDateIso(sec: number): string {
  if (!Number.isFinite(sec) || sec <= 0) return '—';
  return new Date(sec * 1000).toISOString().slice(0, 10);
}

export function formatPeriodLabel(startSec: number, endSec: number): string {
  return `${formatUtcDateIso(startSec)} — ${formatUtcDateIso(endSec)}`;
}

function summarizeSampleSet(samples: EdgeSample[]): EdgeSliceMetrics {
  const n = samples.length;
  if (n === 0) {
    return {
      tradesCount: 0,
      winRatePct: 0,
      avgGrossR: 0,
      avgNetR: 0,
      totalNetR: 0,
      tStat: 0,
      pValue: 1,
    };
  }
  const wins = samples.filter((s) => s.outcome === 'WIN').length;
  const totalGrossR = samples.reduce((acc, s) => acc + s.grossR, 0);
  const totalNetR = samples.reduce((acc, s) => acc + s.resultR, 0);
  const { tStat, pValue } = computeOneSidedExpectancyStats(samples.map((s) => s.resultR));

  return {
    tradesCount: n,
    winRatePct: Number(((wins / n) * 100).toFixed(1)),
    avgGrossR: Number((totalGrossR / n).toFixed(3)),
    avgNetR: Number((totalNetR / n).toFixed(3)),
    totalNetR: Number(totalNetR.toFixed(2)),
    tStat,
    pValue,
  };
}

interface CandidateSliceDefinition {
  sliceKey: string;
  dimension: string;
  symbolSpec: string;
  timeframeSpec: string;
  regimeSpec: string;
  conditionSpec: string;
  predicate: (s: EdgeSample) => boolean;
}

function buildPredefinedSliceFamily(): CandidateSliceDefinition[] {
  const defs: CandidateSliceDefinition[] = [];

  const symbols = ['BTCUSDT', 'ETHUSDT', 'SOLUSDT', 'BNBUSDT', 'XRPUSDT', 'DOGEUSDT'];
  const timeframes: Timeframe[] = ['M15', 'H1', 'H4'];
  const regimes = ['Тренд', 'Боковик', 'Высокая волатильность', 'Сжатие'];
  const sessions: EdgeSample['session'][] = [
    'Азия (00–08 UTC)',
    'Европа (08–16 UTC)',
    'США (16–24 UTC)',
  ];
  const scoreBuckets: EdgeSample['scoreBucket'][] = ['55–65', '65–75', '75+'];

  defs.push({
    sliceKey: 'all_signals',
    dimension: 'Базовый поток',
    symbolSpec: 'Все пары',
    timeframeSpec: 'Все ТФ',
    regimeSpec: 'Все режимы',
    conditionSpec: 'Все сигналы без доп. фильтров',
    predicate: () => true,
  });

  for (const sym of symbols) {
    defs.push({
      sliceKey: `symbol_${sym}`,
      dimension: 'Монета',
      symbolSpec: sym,
      timeframeSpec: 'Все ТФ',
      regimeSpec: 'Все режимы',
      conditionSpec: `Монета = ${sym}`,
      predicate: (s) => s.symbol === sym,
    });
  }

  for (const tf of timeframes) {
    defs.push({
      sliceKey: `tf_${tf}`,
      dimension: 'Таймфрейм',
      symbolSpec: 'Все пары',
      timeframeSpec: tf,
      regimeSpec: 'Все режимы',
      conditionSpec: `Таймфрейм = ${tf}`,
      predicate: (s) => s.timeframe === tf,
    });
  }

  for (const reg of regimes) {
    defs.push({
      sliceKey: `regime_${reg}`,
      dimension: 'Режим рынка',
      symbolSpec: 'Все пары',
      timeframeSpec: 'Все ТФ',
      regimeSpec: reg,
      conditionSpec: `Режим = ${reg}`,
      predicate: (s) => s.regime === reg,
    });
  }

  for (const sess of sessions) {
    defs.push({
      sliceKey: `session_${sess}`,
      dimension: 'Сессия UTC',
      symbolSpec: 'Все пары',
      timeframeSpec: 'Все ТФ',
      regimeSpec: 'Все режимы',
      conditionSpec: `Сессия = ${sess}`,
      predicate: (s) => s.session === sess,
    });
  }

  for (const b of scoreBuckets) {
    defs.push({
      sliceKey: `score_${b}`,
      dimension: 'Диапазон скора',
      symbolSpec: 'Все пары',
      timeframeSpec: 'Все ТФ',
      regimeSpec: 'Все режимы',
      conditionSpec: `Скор в бакете ${b}`,
      predicate: (s) => s.scoreBucket === b,
    });
  }

  defs.push(
    {
      sliceKey: 'dir_long',
      dimension: 'Направление',
      symbolSpec: 'Все пары',
      timeframeSpec: 'Все ТФ',
      regimeSpec: 'Все режимы',
      conditionSpec: 'Только LONG',
      predicate: (s) => s.direction === 'LONG',
    },
    {
      sliceKey: 'dir_short',
      dimension: 'Направление',
      symbolSpec: 'Все пары',
      timeframeSpec: 'Все ТФ',
      regimeSpec: 'Все режимы',
      conditionSpec: 'Только SHORT',
      predicate: (s) => s.direction === 'SHORT',
    }
  );

  defs.push(
    {
      sliceKey: 'stop_wide',
      dimension: 'Правило фильтра',
      symbolSpec: 'Все пары',
      timeframeSpec: 'Все ТФ',
      regimeSpec: 'Все режимы',
      conditionSpec: 'Стоп >= 0.80% от цены входа',
      predicate: (s) => s.stopDistancePct >= 0.8,
    },
    {
      sliceKey: 'stop_narrow',
      dimension: 'Правило фильтра',
      symbolSpec: 'Все пары',
      timeframeSpec: 'Все ТФ',
      regimeSpec: 'Все режимы',
      conditionSpec: 'Стоп < 0.80% от цены входа',
      predicate: (s) => s.stopDistancePct < 0.8,
    },
    {
      sliceKey: 'shadow_filter_draft',
      dimension: 'Правило фильтра',
      symbolSpec: 'Все пары',
      timeframeSpec: 'Все ТФ',
      regimeSpec: 'Все режимы',
      conditionSpec: 'Стоп >= 0.80% И (подтверждён тренд ИЛИ поток)',
      predicate: (s) => s.stopDistancePct >= 0.8 && (s.htfConfirmed || s.flowConfirmed),
    },
    {
      sliceKey: 'htf_confirmed',
      dimension: 'Правило фильтра',
      symbolSpec: 'Все пары',
      timeframeSpec: 'Все ТФ',
      regimeSpec: 'Все режимы',
      conditionSpec: 'Подтверждён тренд старших ТФ (HTF)',
      predicate: (s) => s.htfConfirmed,
    },
    {
      sliceKey: 'flow_confirmed',
      dimension: 'Правило фильтра',
      symbolSpec: 'Все пары',
      timeframeSpec: 'Все ТФ',
      regimeSpec: 'Все режимы',
      conditionSpec: 'Подтверждён поток ордеров (Flow)',
      predicate: (s) => s.flowConfirmed,
    },
    {
      sliceKey: 'structure_swept',
      dimension: 'Правило фильтра',
      symbolSpec: 'Все пары',
      timeframeSpec: 'Все ТФ',
      regimeSpec: 'Все режимы',
      conditionSpec: 'Снятие ликвидности (Sweep)',
      predicate: (s) => s.structureSwept,
    },
    {
      sliceKey: 'aligned_ge_3',
      dimension: 'Правило фильтра',
      symbolSpec: 'Все пары',
      timeframeSpec: 'Все ТФ',
      regimeSpec: 'Все режимы',
      conditionSpec: 'Согласовано >= 3 слоёв из 5',
      predicate: (s) => s.alignedLayersCount >= 3,
    },
    {
      sliceKey: 'aligned_ge_4',
      dimension: 'Правило фильтра',
      symbolSpec: 'Все пары',
      timeframeSpec: 'Все ТФ',
      regimeSpec: 'Все режимы',
      conditionSpec: 'Согласовано >= 4 слоёв из 5',
      predicate: (s) => s.alignedLayersCount >= 4,
    }
  );

  for (const sym of symbols) {
    for (const tf of timeframes) {
      defs.push({
        sliceKey: `sym_tf_${sym}_${tf}`,
        dimension: 'Монета × ТФ',
        symbolSpec: sym,
        timeframeSpec: tf,
        regimeSpec: 'Все режимы',
        conditionSpec: `${sym} на ${tf}`,
        predicate: (s) => s.symbol === sym && s.timeframe === tf,
      });
    }
  }

  for (const reg of regimes) {
    defs.push({
      sliceKey: `regime_wide_${reg}`,
      dimension: 'Режим × Стоп >= 0.8%',
      symbolSpec: 'Все пары',
      timeframeSpec: 'Все ТФ',
      regimeSpec: reg,
      conditionSpec: `${reg} + стоп >= 0.80%`,
      predicate: (s) => s.regime === reg && s.stopDistancePct >= 0.8,
    });
  }

  return defs;
}

export function buildEdgeDiscoveryReport(
  samples: EdgeSample[],
  mode: BacktestMode = 'price_only',
  options?: {
    searchMonths?: number;
    confirmMonths?: number;
    searchEndSec?: number;
    holdoutFlags?: boolean[];
  }
): EdgeDiscoveryReport {
  const indexedSamples = samples.map((s, idx) => ({
    sample: s,
    explicitHoldout: options?.holdoutFlags ? Boolean(options.holdoutFlags[idx]) : null,
  }));

  const sorted = [...indexedSamples].sort((a, b) => a.sample.entryTime - b.sample.entryTime);
  const searchMonths = Math.max(1, Math.round(options?.searchMonths ?? 4));
  const confirmMonths = Math.max(1, Math.round(options?.confirmMonths ?? 2));

  const minTimeSec = sorted.length > 0 ? sorted[0].sample.entryTime : 0;
  const maxTimeSec = sorted.length > 0 ? sorted[sorted.length - 1].sample.entryTime : 0;

  let boundarySec = options?.searchEndSec ?? 0;
  if (!boundarySec && maxTimeSec > minTimeSec) {
    const totalRatio = searchMonths / (searchMonths + confirmMonths);
    boundarySec = Math.floor(minTimeSec + (maxTimeSec - minTimeSec) * totalRatio);
  }

  const hasExplicitHoldout = sorted.some((x) => x.explicitHoldout !== null);

  const searchSamples = hasExplicitHoldout
    ? sorted.filter((x) => !x.explicitHoldout).map((x) => x.sample)
    : sorted.filter((x) => x.sample.entryTime <= boundarySec).map((x) => x.sample);

  const confirmSamples = hasExplicitHoldout
    ? sorted.filter((x) => Boolean(x.explicitHoldout)).map((x) => x.sample)
    : sorted.filter((x) => x.sample.entryTime > boundarySec).map((x) => x.sample);

  const searchStartSec = searchSamples.length > 0 ? searchSamples[0].entryTime : minTimeSec;
  const searchEndActualSec =
    searchSamples.length > 0
      ? searchSamples[searchSamples.length - 1].entryTime
      : boundarySec;

  const searchPeriod: EdgePeriodWindow = {
    startTimeSec: searchStartSec,
    endTimeSec: hasExplicitHoldout ? searchEndActualSec : boundarySec,
    label: formatPeriodLabel(
      searchStartSec,
      hasExplicitHoldout ? searchEndActualSec : boundarySec
    ),
  };

  const confirmStartSec =
    confirmSamples.length > 0 ? confirmSamples[0].entryTime : boundarySec + 1;
  const confirmPeriod: EdgePeriodWindow = {
    startTimeSec: confirmStartSec,
    endTimeSec: maxTimeSec,
    label: formatPeriodLabel(confirmStartSec, maxTimeSec),
  };

  const sliceDefs = buildPredefinedSliceFamily();
  const totalTestedSlices = sliceDefs.length;

  const rawEvaluations = sliceDefs.map((def, idx) => {
    const searchSubset = searchSamples.filter(def.predicate);
    const confirmSubset = confirmSamples.filter(def.predicate);
    const searchMetrics = summarizeSampleSet(searchSubset);
    const confirmMetrics = summarizeSampleSet(confirmSubset);

    const definition = `Монета: ${def.symbolSpec} | ТФ: ${def.timeframeSpec} | Режим: ${def.regimeSpec} | Условие: ${def.conditionSpec}`;
    const sliceId = `SLICE_${String(idx + 1).padStart(2, '0')}`;

    return {
      sliceId,
      sliceKey: def.sliceKey,
      dimension: def.dimension,
      definition,
      symbolSpec: def.symbolSpec,
      timeframeSpec: def.timeframeSpec,
      regimeSpec: def.regimeSpec,
      conditionSpec: def.conditionSpec,
      searchMetrics,
      confirmMetrics,
    };
  });

  // Поправка Benjamini–Hochberg по ВСЕМУ семейству из M проверенных срезов
  const qValues = computeBenjaminiHochbergQValues(
    rawEvaluations.map((item) => item.searchMetrics.pValue)
  );

  const allSlices: EdgeSliceRow[] = rawEvaluations
    .map((item, idx) => {
      const qVal = qValues[idx] ?? 1;
      const sNet = item.searchMetrics.avgNetR;
      const cNet = item.confirmMetrics.avgNetR;
      const signMatched =
        item.searchMetrics.tradesCount > 0 &&
        item.confirmMetrics.tradesCount > 0 &&
        sNet !== 0 &&
        cNet !== 0 &&
        Math.sign(sNet) === Math.sign(cNet);

      const isSignificantBH = qVal < 0.05 && sNet > 0;
      // Подтверждение: минимум 30 сделок в проверочном периоде, положительное МО и собственная значимость
      // (раньше хватало одной прибыльной сделки).
      const isConfirmed =
        isSignificantBH &&
        item.confirmMetrics.tradesCount >= MIN_CONFIRM_TRADES &&
        cNet > 0 &&
        item.confirmMetrics.pValue < 0.05;

      return {
        sliceId: item.sliceId,
        sliceKey: item.sliceKey,
        dimension: item.dimension,
        definition: item.definition,
        symbolSpec: item.symbolSpec,
        timeframeSpec: item.timeframeSpec,
        regimeSpec: item.regimeSpec,
        conditionSpec: item.conditionSpec,
        searchPeriodLabel: searchPeriod.label,
        searchTradesCount: item.searchMetrics.tradesCount,
        searchWinRatePct: item.searchMetrics.winRatePct,
        searchAvgGrossR: item.searchMetrics.avgGrossR,
        searchAvgNetR: item.searchMetrics.avgNetR,
        searchTotalNetR: item.searchMetrics.totalNetR,
        searchTStat: item.searchMetrics.tStat,
        searchPValue: item.searchMetrics.pValue,
        searchQValueBH: qVal,
        confirmTradesCount: item.confirmMetrics.tradesCount,
        confirmWinRatePct: item.confirmMetrics.winRatePct,
        confirmAvgGrossR: item.confirmMetrics.avgGrossR,
        confirmAvgNetR: item.confirmMetrics.avgNetR,
        confirmTotalNetR: item.confirmMetrics.totalNetR,
        avgNetR: item.searchMetrics.avgNetR,
        isSignificantBH,
        signMatched,
        isConfirmed,
      };
    })
    .sort((a, b) => {
      if (a.isConfirmed !== b.isConfirmed) return a.isConfirmed ? -1 : 1;
      if (a.searchQValueBH !== b.searchQValueBH) return a.searchQValueBH - b.searchQValueBH;
      if (a.searchPValue !== b.searchPValue) return a.searchPValue - b.searchPValue;
      return b.searchAvgNetR - a.searchAvgNetR;
    });

  const confirmedSlices = allSlices.filter((s) => s.isConfirmed);

  return {
    mode,
    searchMonths,
    confirmMonths,
    searchPeriod,
    confirmPeriod,
    totalSignals: samples.length,
    totalTestedSlices,
    confirmedSlicesCount: confirmedSlices.length,
    searchSamplesCount: searchSamples.length,
    confirmSamplesCount: confirmSamples.length,
    slices: allSlices,
    allSlices,
    confirmedSlices,
    layerAblation: [],
    generatedAt: Date.now(),
  };
}

export function analyzeEdgeDiscoverySamples(params: {
  samples: EdgeDiscoverySignalSample[];
  mode: BacktestMode;
  months?: number;
  symbols?: string[];
  timeframes?: Timeframe[];
  searchMonths?: number;
  confirmMonths?: number;
}): EdgeDiscoveryReport {
  const { samples, mode } = params;
  const searchMonths = params.searchMonths ?? Math.max(1, Math.round(((params.months ?? 6) * 2) / 3));
  const confirmMonths = params.confirmMonths ?? Math.max(1, (params.months ?? 6) - searchMonths);

  const mapped: EdgeSample[] = samples.map((s) => {
    const sign = s.direction === 'LONG' ? 1 : -1;
    const htfAligned = s.layerScores.htf * sign;
    const flowAligned = s.layerScores.orderflow * sign;
    const layersArr = [
      s.layerScores.htf,
      s.layerScores.structure,
      s.layerScores.momentum,
      s.layerScores.derivatives,
      s.layerScores.orderflow,
    ];
    const alignedLayersCount = layersArr.filter((v) => v * sign > 0.25).length;

    const regimeMap: Record<string, string> = {
      TREND: 'Тренд',
      RANGE: 'Боковик',
      HIGH_VOL: 'Высокая волатильность',
      COMPRESSION: 'Сжатие',
    };

    return {
      entryTime: s.barTimeSec,
      exitTime: s.barTimeSec + 3600,
      symbol: s.symbol,
      timeframe: s.timeframe,
      direction: s.direction,
      rawProb: s.rawScore,
      calibratedProb: s.rawScore,
      entryPrice: 100,
      exitPrice: 100,
      outcome: s.outcome,
      grossR: s.grossR,
      costR: s.costR,
      fundingR: s.fundingR,
      resultR: s.resultR,
      equityR: 0,
      regime: regimeMap[s.regime] ?? s.regime,
      session: getUtcSessionLabel(s.barTimeSec),
      scoreBucket: getScoreBucketLabel(s.rawScore),
      alignedLayersCount,
      stopDistancePct: s.stopDistancePct,
      htfConfirmed: htfAligned > 0.25,
      flowConfirmed: flowAligned > 0.25,
      structureSwept: false,
    };
  });

  const report = buildEdgeDiscoveryReport(mapped, mode, {
    searchMonths,
    confirmMonths,
    holdoutFlags: samples.map((s) => s.isHoldout),
  });

  const layerIds: Array<'htf' | 'structure' | 'momentum' | 'derivatives' | 'orderflow'> = [
    'htf',
    'structure',
    'momentum',
    'derivatives',
    'orderflow',
  ];

  const layerAblation: LayerAblationRow[] = layerIds.map((layerId) => {
    const aligned = samples.filter((s) => {
      const sign = s.direction === 'LONG' ? 1 : -1;
      return s.layerScores[layerId] * sign > 0.25;
    });
    const unaligned = samples.filter((s) => {
      const sign = s.direction === 'LONG' ? 1 : -1;
      return s.layerScores[layerId] * sign <= 0.25;
    });

    const alignedAvgNetR =
      aligned.length > 0
        ? aligned.reduce((acc, s) => acc + s.resultR, 0) / aligned.length
        : 0;
    const unalignedAvgNetR =
      unaligned.length > 0
        ? unaligned.reduce((acc, s) => acc + s.resultR, 0) / unaligned.length
        : 0;

    return {
      layerId,
      alignedCount: aligned.length,
      unalignedCount: unaligned.length,
      alignedAvgNetR: Number(alignedAvgNetR.toFixed(3)),
      unalignedAvgNetR: Number(unalignedAvgNetR.toFixed(3)),
      liftAvgNetR: Number((alignedAvgNetR - unalignedAvgNetR).toFixed(3)),
    };
  });

  return {
    ...report,
    layerAblation,
  };
}

function escapeCsvField(val: string | number): string {
  const str = String(val);
  if (str.includes(';') || str.includes('"') || str.includes('\n')) {
    return `"${str.replace(/"/g, '""')}"`;
  }
  return str;
}

/**
 * Экспорт ВСЕХ проверенных срезов отчёта EdgeDiscovery в CSV (разделитель ';', UTF-8 BOM).
 */
export function buildEdgeDiscoveryCsv(report: EdgeDiscoveryReport): string {
  const lines: string[] = [];

  lines.push(`Общее число проверенных срезов;${report.totalTestedSlices}`);
  lines.push(
    `Подтверждённых срезов (q < 0.05 на поиске и R > 0 на подтверждении);${report.confirmedSlicesCount}`
  );
  lines.push(`Период поиска;${report.searchPeriod.label}`);
  lines.push(`Период подтверждения;${report.confirmPeriod.label}`);
  lines.push(
    `Сделок в периоде поиска / подтверждения;${report.searchSamplesCount} / ${report.confirmSamplesCount}`
  );
  lines.push('');

  const headers = [
    'id среза',
    'определение (монета, ТФ, режим, условие)',
    'период поиска',
    'n наблюдений',
    'метрика (средний R до издержек)',
    'p',
    'q (Benjamini–Hochberg по ВСЕМУ семейству)',
    'оценка на сделку после издержек',
    'результат на отложенном периоде',
    'знак совпал (да/нет)',
    'статус',
  ];
  lines.push(headers.map(escapeCsvField).join(';'));

  for (const row of report.allSlices) {
    const confirmResultStr =
      row.confirmTradesCount > 0
        ? `${row.confirmAvgNetR >= 0 ? '+' : ''}${row.confirmAvgNetR.toFixed(3)}R (n=${row.confirmTradesCount}, WR=${row.confirmWinRatePct.toFixed(1)}%)`
        : 'н/д (n=0)';

    const record = [
      row.sliceId,
      row.definition,
      row.searchPeriodLabel,
      row.searchTradesCount,
      row.searchTradesCount > 0
        ? `${row.searchAvgGrossR >= 0 ? '+' : ''}${row.searchAvgGrossR.toFixed(3)}R`
        : '—',
      row.searchPValue.toFixed(6),
      row.searchQValueBH.toFixed(6),
      row.searchTradesCount > 0
        ? `${row.searchAvgNetR >= 0 ? '+' : ''}${row.searchAvgNetR.toFixed(3)}R`
        : '—',
      confirmResultStr,
      row.signMatched ? 'да' : 'нет',
      row.isConfirmed ? 'Подтверждён' : 'Не подтверждён',
    ];
    lines.push(record.map(escapeCsvField).join(';'));
  }

  return '\uFEFF' + lines.join('\r\n');
}

export function getUtcSessionLabel(
  timestampSec: number
): 'Азия (00–08 UTC)' | 'Европа (08–16 UTC)' | 'США (16–24 UTC)' {
  const hour = new Date(timestampSec * 1000).getUTCHours();
  if (hour < 8) return 'Азия (00–08 UTC)';
  if (hour < 16) return 'Европа (08–16 UTC)';
  return 'США (16–24 UTC)';
}

export function getScoreBucketLabel(rawProb: number): '55–65' | '65–75' | '75+' {
  if (rawProb >= 75) return '75+';
  if (rawProb >= 65) return '65–75';
  return '55–65';
}

export function filterClosedHigherTimeframeCandlesForEdge(
  candles: { time: number }[] | null,
  tf: Timeframe,
  cutoffSec: number
) {
  if (!candles || candles.length === 0) return null;
  const tfSec = timeframeToSeconds(tf);
  const filtered = candles.filter((c) => getCandleCloseTimeSec(c.time, tfSec) <= cutoffSec);
  return filtered.length > 0 ? filtered : null;
}