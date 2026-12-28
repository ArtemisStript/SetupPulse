/**
 * Оценка КАЖДОЙ закрытой свечи тем же движком, что даёт вердикты (evaluateSetup), без вето и порога входа.
 * Используется: экспортом скоров для независимой проверки (scripts/export-scores.ts + ic_test.py),
 * теневым журналом по всем свечам и проверкой предсказательной силы.
 *
 * Гарантии: скор на свече t зависит только от данных, доступных на закрытии t (окна индикаторов
 * те же, что в live и бэктесте; старшие ТФ — только закрытые на момент t).
 */
import { HTF_WINDOW_CANDLES, TARGET_WINDOW_CANDLES } from '../config/setupConfig';
import { Candle, DerivativesSnapshot, MarketBundle, OiHistoryPoint, Timeframe } from '../types/setup';
import { evaluateSetup } from './evaluator';
import { calculateATR } from './indicators';
import { timeframeToSeconds } from './timeframe';

/** Минимальное число свечей в окне, при котором скор считается осмысленным (прогрев индикаторов). */
export const MIN_SCORING_WINDOW = 200;

export type BarScoreMode = 'price_only' | 'price_flow';

export interface BarScoreLayers {
  htf: number | null;
  structure: number | null;
  momentum: number | null;
  derivatives: number | null;
  flow: number | null;
}

export interface BarScore {
  symbol: string;
  timeframe: Timeframe;
  /** Время закрытия сигнальной свечи, секунды */
  closeTimeSec: number;
  open: number;
  close: number;
  atr: number;
  /** Знаковый скор −1…+1: (long% − short%) / 100. > 0 — перекос в лонг. */
  scoreTotal: number;
  longProb: number;
  shortProb: number;
  verdict: 'LONG' | 'SHORT' | 'WAIT';
  layers: BarScoreLayers;
  mode: BarScoreMode;
}

export interface ScoreBarParams {
  symbol: string;
  timeframe: Timeframe;
  /** Закрытые свечи целевого ТФ по возрастанию времени; ПОСЛЕДНЯЯ — сигнальная. Будущих свечей быть не должно. */
  candles: Candle[];
  h1Candles?: Candle[] | null;
  h4Candles: Candle[] | null;
  d1Candles: Candle[] | null;
  mode?: BarScoreMode;
  derivatives?: DerivativesSnapshot | null;
  oiHistory?: OiHistoryPoint[] | null;
}

export function scoreBar(params: ScoreBarParams): BarScore | null {
  const { symbol, timeframe, h4Candles, d1Candles } = params;
  const mode: BarScoreMode = params.mode ?? 'price_only';
  const window = params.candles.slice(-TARGET_WINDOW_CANDLES);
  if (window.length < MIN_SCORING_WINDOW) return null;

  const signal = window[window.length - 1];
  const closeTimeSec = signal.time + timeframeToSeconds(timeframe);

  // Старшие ТФ: сначала отбираем свечи, ЗАКРЫТЫЕ на момент сигнала, и только потом берём хвост окна.
  // (Хвост от всего массива с будущими свечами обрезал бы историю для ранних баров.)
  const asOf = (arr: Candle[] | null | undefined, durSec: number, n: number): Candle[] | null =>
    arr ? arr.filter((c) => c.time + durSec <= closeTimeSec).slice(-n) : null;

  const bundle: MarketBundle = {
    symbol,
    timeframe,
    targetCandles: window,
    h1Candles: asOf(params.h1Candles, 3600, 200),
    h4Candles: asOf(h4Candles, 14400, HTF_WINDOW_CANDLES),
    d1Candles: asOf(d1Candles, 86400, HTF_WINDOW_CANDLES),
    priceChange24hPct: 0,
    livePrice: signal.close,
    lastCandleClosed: true,
    wsConnected: true,
    oiHistory: params.oiHistory ?? null,
    derivatives: params.derivatives ?? null,
    orderFlow: null, // CVD считается внутри evaluateSetup по klines (takerBuyVolume)
    liquidationEvents: [],
    // 'full' + derivatives=null = Price+Flow: слой деривативов недоступен и исключается без подстановки нулей
    evaluationMode: mode === 'price_flow' ? 'full' : 'price_only',
  };

  const ev = evaluateSetup(bundle, closeTimeSec * 1000);
  const layerScore = (id: string): number | null => {
    const l = ev.layers.find((x) => x.id === id);
    return l && l.available ? l.score : null;
  };
  const atrArr = calculateATR(window, 14);
  const atr = atrArr[atrArr.length - 1] || 0;

  return {
    symbol,
    timeframe,
    closeTimeSec,
    open: signal.open,
    close: signal.close,
    atr,
    scoreTotal: Number(((ev.longProb - ev.shortProb) / 100).toFixed(4)),
    longProb: ev.longProb,
    shortProb: ev.shortProb,
    verdict: ev.verdict === 'LONG' || ev.verdict === 'SHORT' ? ev.verdict : 'WAIT',
    layers: {
      htf: layerScore('htf'),
      structure: layerScore('structure'),
      momentum: layerScore('momentum'),
      derivatives: layerScore('derivatives'),
      flow: layerScore('orderflow'),
    },
    mode,
  };
}

/**
 * Форвардная доходность в единицах ATR: вход по open СЛЕДУЮЩЕЙ свечи, выход по close свечи idx+H.
 * Положительное значение = рост цены. null — если данных на горизонте ещё нет.
 */
export function forwardReturnAtr(candles: Candle[], idx: number, atr: number, horizonBars: number): number | null {
  if (!(atr > 0)) return null;
  const entryBar = candles[idx + 1];
  const exitBar = candles[idx + horizonBars];
  if (!entryBar || !exitBar) return null;
  return Number(((exitBar.close - entryBar.open) / atr).toFixed(4));
}
