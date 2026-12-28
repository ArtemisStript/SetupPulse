import type { Stage27BacktestSummary, Stage27SetupOverlay } from '@/engine/stage27Integration';
export type Timeframe = 'M5' | 'M15' | 'M30' | 'H1' | 'H4' | 'D1';

export type BacktestMode = 'price_only' | 'full';

export interface Candle {
  time: number;
  open: number;
  high: number;
  low: number;
  close: number;
  volume: number;
  takerBuyVolume?: number;
}

export type VerdictType = 'LONG' | 'SHORT' | 'WAIT';
export type SetupDirection = 'LONG' | 'SHORT';
export type CriterionStatus = 'pass' | 'partial' | 'fail' | 'nodata';
export type LayerId = 'htf' | 'structure' | 'momentum' | 'derivatives' | 'orderflow';

export interface ChainCriterion {
  id: string;
  layerId: LayerId;
  title: string;
  weightPct: number;
  status: CriterionStatus;
  explanation: string;
}

export interface LayerResult {
  id: LayerId;
  name: string;
  baseWeight: number;
  effectiveWeight: number;
  available: boolean;
  score: number;
  confidence: number;
  summary: string;
  criteria: ChainCriterion[];
}

export interface LayerContribution {
  layerId: LayerId;
  name: string;
  available: boolean;
  score: number;
  confidence: number;
  effectiveWeight: number;
  contributionPct: number;
}

export interface CalculationBreakdown {
  formulaText: string;
  reservedPhase3Pct: number;
  layerContributions: LayerContribution[];
  rawLongPct: number;
  rawShortPct: number;
  conflictPenaltyPct: number;
  vetoReasons: string[];
  derivativesConflictNote: string | null;
  finalLongPct: number;
  finalShortPct: number;
  finalNeutralPct: number;
}

export interface LiquidationEvent {
  time: number;
  side: 'BUY' | 'SELL';
  price: number;
  usdValue: number;
}

export interface OiHistoryPoint {
  time: number;
  sumOpenInterest: number;
  longShortRatio?: number | null;
}

export interface FundingHistoryPoint {
  time: number;
  rate: number;
}

export interface DerivativesSnapshot {
  fundingRate: number | null;
  fundingIntervalHours?: number | null;
  openInterest: number | null;
  oiChangePct: number | null;
  longShortRatio: number | null;
  lsHistory30d?: number[] | null;
  longLiquidationUsd15m: number;
  shortLiquidationUsd15m: number;
  liquidationEventsCount: number;
  fundingUpdatedAt?: number | null;
  oiUpdatedAt?: number | null;
  lsUpdatedAt?: number | null;
  liqUpdatedAt?: number | null;
}

export interface DepthBandSample {
  timestampMs: number;
  midPrice: number;
  bidVol01: number;
  askVol01: number;
  imbalance01: number;
  bidVol05: number;
  askVol05: number;
  imbalance05: number;
  covered05?: boolean;
}

export interface TradeSample {
  timeMs: number;
  price: number;
  qty: number;
  isBuyerMaker: boolean;
}

export interface OrderFlowSnapshot {
  bidVol01: number;
  askVol01: number;
  imbalance01: number;
  bidVol05: number;
  askVol05: number;
  imbalance05: number;
  covered05?: boolean;
  bookImbalance: number;
  depthSamplesCount: number;
  windowMinutes: number;
  cvdDelta: number;
  takerBuyVolume: number;
  takerSellVolume: number;
  takerBuySellRatio: number;
  medianTradeVol: number;
  whaleThresholdVol: number;
  largeBuysCount: number;
  largeSellsCount: number;
  largeBuyVol: number;
  largeSellVol: number;
  bookConfirmedByBacktest?: boolean;
  historicalKlineOnly?: boolean;
  depthHistory30s?: DepthBandSample[];
  recentTrades?: TradeSample[];
  available: boolean;
}

export interface ChartZoneMarker {
  price: number;
  label: string;
  kind: 'liq_long' | 'liq_short' | 'stop_cluster';
  swept?: boolean;
}

export interface TradeLevels {
  entry: number;
  stopLoss: number;
  takeProfit: number;
  rr: number;
  grossRR: number;
  narrowStopWarning: boolean;
  swingHigh: number;
  swingLow: number;
  riskPct: number;
  rewardPct: number;
  sweptLiquidity: number | null;
  bosLevel: number;
  atr: number;
  zoneMarkers: ChartZoneMarker[];
}

export type TrendDirection = 'LONG' | 'SHORT' | 'FLAT' | 'нет данных';

export interface MarketContext {
  session: string;
  h1Trend: TrendDirection;
  h4Trend: TrendDirection;
  d1Trend: TrendDirection;
  rangeZone: 'Дёшево' | 'Баланс' | 'Дорого' | 'нет данных';
  rangePct: number | null;
  dailyAtrPct: number | null;
  candleVolRatio: number | null;
  candleVolLabel: string;
  fundingRatePct: number | null;
  oiChangePct: number | null;
  longShortRatio: number | null;
  lsHistory30d?: number[] | null;
  fundingUpdatedAt: number | null;
  oiUpdatedAt: number | null;
  lsUpdatedAt: number | null;
}

export interface HistoricalBucketStat {
  bucket: '50-60' | '60-70' | '70-80' | '80+';
  count: number;
  wins: number;
  winRatePct: number;
  avgR: number;
  expectedMidPct: number;
  calibratedPct: number;
}

export interface StoredCalibration {
  mode: BacktestMode;
  buckets: HistoricalBucketStat[];
  trainedAt: number;
}

export interface HistoricalLookupInfo {
  bucket: '50-60' | '60-70' | '70-80' | '80+';
  sampleSize: number;
  empiricalWinRatePct: number | null;
  calibratedProbPct: number | null;
  overconfident: boolean;
}

export interface EntryScenarioRuleItem {
  id: 1 | 2 | 3;
  name: string;
  direction: SetupDirection;
  entryPrice: number;
  stopLoss: number;
  takeProfit: number;
  grossRR: number;
  netRR: number;
  costShareOfRiskPct: number;
  passed: boolean;
  rejectReason: string | null;
}

export interface SetupEvaluation {
  symbol: string;
  timeframe: Timeframe;
  timestamp: number;
  currentPrice: number;
  priceChange24hPct: number;
  setupDirection: SetupDirection;
  verdict: VerdictType;
  verdictLabel: string;
  actionHint: string;
  isStale: boolean;
  activeMode: BacktestMode;
  isCalibrated: boolean;
  calibrationModeNote: string | null;
  probability: number;
  calibratedProbability: number | null;
  longProb: number;
  shortProb: number;
  neutralProb: number;
  hasConflict: boolean;
  layers: LayerResult[];
  chain: ChainCriterion[];
  levels: TradeLevels | null;
  context: MarketContext;
  candles: Candle[];
  liquidationEvents: LiquidationEvent[];
  calcBreakdown: CalculationBreakdown;
  entryConditions: string[];
  entryScenarios?: EntryScenarioRuleItem[];
  historicalLookup: HistoricalLookupInfo | null;
}

export interface MarketBundle {
  symbol: string;
  timeframe: Timeframe;
  targetCandles: Candle[];
  h1Candles: Candle[] | null;
  h4Candles: Candle[] | null;
  d1Candles: Candle[] | null;
  priceChange24hPct: number;
  livePrice?: number;
  lastCandleClosed?: boolean;
  wsConnected?: boolean;
  oiHistory?: OiHistoryPoint[] | null;
  liquidationEvents?: LiquidationEvent[];
  derivatives?: DerivativesSnapshot | null;
  orderFlow?: OrderFlowSnapshot | null;
  evaluationMode?: BacktestMode;
  calibration?: StoredCalibration | null;
  calibrationBuckets?: HistoricalBucketStat[] | null;
}

export interface RecentCheck {
  symbol: string;
  timeframe: Timeframe;
  verdict: VerdictType;
  probability: number;
  calibratedProbability?: number | null;
  isCalibrated?: boolean;
  timestamp: number;
}

export interface SignalJournalEntry {
  id: string;
  openedAt: number;
  closedAt: number | null;
  symbol: string;
  timeframe: Timeframe;
  direction: SetupDirection;
  entry: number;
  stopLoss: number;
  takeProfit: number;
  rr: number;
  probability: number;
  calibratedProbability?: number | null;
  isCalibrated?: boolean;
  status: 'OPEN' | 'WIN_TP' | 'LOSS_SL' | 'TIMEOUT';
  exitPrice: number | null;
  resultR: number | null;
}

export interface BacktestTrade {
  entryTime: number;
  exitTime: number;
  symbol: string;
  timeframe: Timeframe;
  direction: SetupDirection;
  rawProb: number;
  calibratedProb: number;
  entryPrice: number;
  exitPrice: number;
  outcome: 'WIN' | 'LOSS' | 'TIMEOUT';
  grossR: number;
  costR: number;
  fundingR: number;
  resultR: number;
  equityR: number;
  isHoldout?: boolean;
}

export interface WilsonInterval {
  lowPct: number;
  highPct: number;
}

export interface BaselineMetrics {
  name: string;
  description: string;
  tradesCount: number;
  winRatePct: number;
  wilson95: WilsonInterval;
  avgR: number;
  expectancyR: number;
  totalR: number;
  profitFactor: number;
  maxDrawdownR: number;
  returnPct?: number;
}

export interface MonthlyBreakdownRow {
  month: string;
  tradesCount: number;
  wins: number;
  winRatePct: number;
  netR: number;
  fundingR: number;
  isHoldout: boolean;
}

export interface LayerCoverageInfo {
  layerName: string;
  hasHistory: boolean;
  source: string;
  usageNote: string;
}

export interface HoldoutMetrics {
  periodStart: number | null;
  periodEnd: number | null;
  months: number;
  tradesCount: number;
  winRatePct: number;
  wilson95: WilsonInterval;
  avgR: number;
  expectancyR: number;
  totalR: number;
  profitFactor: number;
  maxDrawdownR: number;
  brierScoreRaw: number | null;
  brierScoreCalibrated: number | null;
}

export interface BacktestReport {
  symbol: string;
  timeframe: Timeframe;
  mode: BacktestMode;
  modeLabel: string;
  months: number;
  coverageStart: number | null;
  coverageEnd: number | null;
  coverageDays: number;
  totalCandles: number;
  layerCoverage: LayerCoverageInfo[];
  trainTradesCount: number;
  testTradesCount: number;
  winRatePct: number;
  wilson95: WilsonInterval;
  avgR: number;
  expectancyR: number;
  totalR: number;
  totalFundingR: number;
  maxDrawdownR: number;
  profitFactor: number;
  brierScoreRaw: number | null;
  brierScoreCalibrated: number | null;
  searchedParamsCount: number | null;
  searchedParamsNote: string;
  baselines: {
    randomEntry: BaselineMetrics;
    emaTrend: BaselineMetrics;
    buyAndHold: BaselineMetrics;
    beatsRandom: boolean;
  };
  holdout: HoldoutMetrics;
  monthlyBreakdown: MonthlyBreakdownRow[];
  buckets: HistoricalBucketStat[];
  stage27?: Stage27BacktestSummary;
  equityCurve: { index: number; time: number; equityR: number }[];
  recentTrades: BacktestTrade[];
  honestSummary: string;
}
