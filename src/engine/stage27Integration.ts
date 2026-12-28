import { ROUND_TRIP_COST_PCT } from '../config/setupConfig';
import {
  analyzeDeepOrderbook,
  analyzeWhaleTrades,
  BrierReport,
  buildThreeScenarios,
  CalibrationBannerState,
  computeBrierReport,
  DeepOrderbookAnalysis,
  EvaluationMode,
  fitCalibrationOnIS,
  formatScoreDisplay,
  getCalibrationBannerState,
  LongShortNormalizedResult,
  normalizeLongShortRatio,
  OosBrierSample,
  OrderbookLevel,
  RawAggTrade,
  ScenarioStopOutput,
  ScoreDisplayModel,
  Stage27Calibration,
  WhaleTradesReport,
} from './stage27Fixes';
import {
  BarLayerScores,
  computeCostInRReport,
  CostInRReport,
  determineEdgeVerdict,
  EdgeVerdictBanner,
  evaluateSymbolPredictivePower,
  PredictiveCandle,
  PredictivePowerReport,
} from './predictivePower';

export interface Stage27SetupOverlayInput {
  rawScore: number;
  bucketKey: string;
  currentMode: EvaluationMode;
  calibration: Stage27Calibration | null;
  randomEntryBaselineWinRate: number;
  orderbook?: {
    bids: OrderbookLevel[];
    asks: OrderbookLevel[];
    baseWeight?: number;
  };
  trades24h?: RawAggTrade[];
  tickerAbsoluteWhaleFloor?: number;
  longShort?: {
    history30d: number[];
    currentValue: number;
  };
  scenariosInput?: {
    direction: 'LONG' | 'SHORT';
    atr: number;
    entries: [number, number, number];
    structuralExtrema: [number, number, number];
    targets: [number, number, number];
    kMultipliers?: [number, number, number];
  };
}

export interface Stage27SetupOverlay {
  calibrationBanner: CalibrationBannerState;
  scoreDisplay: ScoreDisplayModel;
  orderbookAnalysis: DeepOrderbookAnalysis | null;
  whaleReport: WhaleTradesReport | null;
  lsNormalized: LongShortNormalizedResult | null;
  scenarios: [ScenarioStopOutput, ScenarioStopOutput, ScenarioStopOutput] | null;
}

export function buildStage27SetupOverlay(
  input: Stage27SetupOverlayInput
): Stage27SetupOverlay {
  const calibrationBanner = getCalibrationBannerState(
    input.calibration,
    input.currentMode,
    input.bucketKey
  );

  const scoreDisplay = formatScoreDisplay({
    rawScore: input.rawScore,
    bucketKey: input.bucketKey,
    currentMode: input.currentMode,
    calibration: input.calibration,
    randomEntryBaselineWinRate: input.randomEntryBaselineWinRate,
  });

  const orderbookAnalysis = input.orderbook
    ? analyzeDeepOrderbook(
        input.orderbook.bids,
        input.orderbook.asks,
        input.orderbook.baseWeight ?? 1
      )
    : null;

  const whaleReport = input.trades24h
    ? analyzeWhaleTrades(
        input.trades24h,
        input.tickerAbsoluteWhaleFloor ?? 0
      )
    : null;

  const lsNormalized = input.longShort
    ? normalizeLongShortRatio(
        input.longShort.history30d,
        input.longShort.currentValue
      )
    : null;

  const scenarios = input.scenariosInput
    ? buildThreeScenarios(input.scenariosInput)
    : null;

  return {
    calibrationBanner,
    scoreDisplay,
    orderbookAnalysis,
    whaleReport,
    lsNormalized,
    scenarios,
  };
}

export interface Stage27BacktestSummaryInput {
  symbol: string;
  timeframe: string;
  currentMode: EvaluationMode;
  isSamples?: OosBrierSample[];
  existingCalibration?: Stage27Calibration | null;
  oosSamples: OosBrierSample[];
  stopDistancesPct: number[];
  roundTripCostPct?: number;
  candlesForPredictive?: PredictiveCandle[];
  variantsTestedCount?: number;
  /** Скоры настоящего движка по барам (индексы — позиции в candlesForPredictive) */
  scoredBars?: BarLayerScores[];
  /** Оценивать отложенную выборку (один раз после заморозки кода); по умолчанию нет */
  evaluateHoldout?: boolean;
}

export interface Stage27BacktestSummary {
  calibration: Stage27Calibration | null;
  calibrationBanner: CalibrationBannerState;
  brierReport: BrierReport;
  costReport: CostInRReport;
  predictiveReport: PredictivePowerReport | null;
  verdict: EdgeVerdictBanner;
}

export function buildStage27BacktestSummary(
  input: Stage27BacktestSummaryInput
): Stage27BacktestSummary {
  const calibration =
    input.isSamples && input.isSamples.length > 0
      ? fitCalibrationOnIS(input.isSamples, input.currentMode)
      : input.existingCalibration ?? null;

  const calibrationBanner = getCalibrationBannerState(
    calibration,
    input.currentMode
  );

  const brierReport = computeBrierReport(
    input.oosSamples,
    calibration,
    input.currentMode
  );

  const costReport = computeCostInRReport(
    input.stopDistancesPct,
    input.roundTripCostPct ?? ROUND_TRIP_COST_PCT
  );

  const predictiveReport =
    input.candlesForPredictive && input.candlesForPredictive.length > 100
      ? evaluateSymbolPredictivePower({
          symbol: input.symbol,
          timeframe: input.timeframe,
          candles: input.candlesForPredictive,
          mode: input.currentMode,
          horizons: [4, 16, 48],
          holdoutMonths: 2,
          variantsTestedCount: input.variantsTestedCount ?? 1,
          roundTripCostPct: input.roundTripCostPct ?? ROUND_TRIP_COST_PCT,
          scoredBars: input.scoredBars,
          evaluateHoldout: input.evaluateHoldout ?? false,
        })
      : null;

  const verdict =
    predictiveReport?.verdict ??
    determineEdgeVerdict({
      oosSampleCount: input.oosSamples.length,
      minAdjustedQ: null,
      oosNetExpectancyR: null,
      oosWinRate: input.oosSamples.length > 0 ? brierReport.baseRate : null,
      randomEntryWinRate: 0.5,
    });

  return {
    calibration,
    calibrationBanner,
    brierReport,
    costReport,
    predictiveReport,
    verdict,
  };
}
