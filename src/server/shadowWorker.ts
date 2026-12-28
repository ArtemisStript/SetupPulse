import { HTF_WINDOW_CANDLES, TARGET_WINDOW_CANDLES } from '../config/setupConfig';
import { RULES_VERSION } from '../config/rulesVersion';
import { forwardReturnAtr, MIN_SCORING_WINDOW, scoreBar } from '../engine/barScoring';
import { evaluateSetup } from '../engine/evaluator';
import { Candle, MarketBundle, Timeframe } from '../types/setup';
import {
  buildShadowRecordFromEvaluation,
  resolveShadowTradeOnCandles,
  TIMEFRAME_MS,
} from './shadowEvaluator';
import {
  FORWARD_HORIZONS,
  hasCandleScore,
  insertCandleScore,
  listCandleScoresPendingForward,
  updateCandleForward,
} from './shadowCandleScores';
import {
  getShadowDb,
  insertShadowSignal,
  listShadowSignals,
  updateShadowSignalResolution,
} from './shadowJournalDb';

export interface ShadowWorkerStatus {
  paused: boolean;
  busy: boolean;
  lastTickAt: number | null;
  lastError: string | null;
  symbols: string[];
  timeframes: Timeframe[];
}

const WATCH_SYMBOLS = ['BTCUSDT', 'ETHUSDT', 'SOLUSDT', 'BNBUSDT', 'XRPUSDT', 'DOGEUSDT'];
const WATCH_TIMEFRAMES: Timeframe[] = ['M15', 'H1', 'H4'];

const BINANCE_TF: Record<Timeframe, string> = {
  M5: '5m',
  M15: '15m',
  M30: '30m',
  H1: '1h',
  H4: '4h',
  D1: '1d',
};

let paused = false;
let busy = false;
let lastTickAt: number | null = null;
let lastError: string | null = null;
let intervalHandle: ReturnType<typeof setInterval> | null = null;

export function getShadowWorkerStatus(): ShadowWorkerStatus {
  return {
    paused,
    busy,
    lastTickAt,
    lastError,
    symbols: WATCH_SYMBOLS,
    timeframes: WATCH_TIMEFRAMES,
  };
}

export function pauseShadowWorker(): void {
  paused = true;
}

export function resumeShadowWorker(): void {
  paused = false;
}

// Окно свечей: то же, что в live и бэктесте (600 + запас на догон пропущенных свечей) — иначе EMA/RSI/ATR прогреты по-разному
const CATCHUP_BARS = 48;
const KLINES_LIMIT = Math.max(TARGET_WINDOW_CANDLES + CATCHUP_BARS + 60, HTF_WINDOW_CANDLES + 20);

async function fetchKlines(symbol: string, timeframe: Timeframe, limit = KLINES_LIMIT): Promise<Candle[]> {
  const url = `https://fapi.binance.com/fapi/v1/klines?symbol=${symbol}&interval=${BINANCE_TF[timeframe]}&limit=${limit}`;
  const res = await fetch(url, { cache: 'no-store' });
  if (!res.ok) throw new Error(`Binance klines ${symbol} ${timeframe}: ${res.status}`);
  const raw = (await res.json()) as unknown[][];
  return raw.map((row) => ({
    time: Math.floor(Number(row[0]) / 1000),
    open: Number(row[1]),
    high: Number(row[2]),
    low: Number(row[3]),
    close: Number(row[4]),
    volume: Number(row[5]),
    takerBuyVolume: Number(row[9] ?? 0),
  }));
}

export async function runShadowWorkerTick(): Promise<void> {
  if (busy) return;
  busy = true;
  lastError = null;
  const db = getShadowDb();
  const nowMs = Date.now();

  try {
    const klinesCache = new Map<string, Candle[]>();
    const getCachedKlines = async (symbol: string, tf: Timeframe) => {
      const key = `${symbol}_${tf}`;
      if (!klinesCache.has(key)) {
        klinesCache.set(key, await fetchKlines(symbol, tf, KLINES_LIMIT));
      }
      return klinesCache.get(key)!;
    };

    for (const symbol of WATCH_SYMBOLS) {
      const [h1, h4, d1] = await Promise.all([
        getCachedKlines(symbol, 'H1'),
        getCachedKlines(symbol, 'H4'),
        getCachedKlines(symbol, 'D1'),
      ]);

      for (const tf of WATCH_TIMEFRAMES) {
        const allCandles = await getCachedKlines(symbol, tf);
        const tfSec = Math.floor(TIMEFRAME_MS[tf] / 1000);
        const nowSec = Math.floor(nowMs / 1000);
        const closedCandles = allCandles.filter((c) => c.time + tfSec <= nowSec);
        if (closedCandles.length < MIN_SCORING_WINDOW) continue;

        const lastClosedCandle = closedCandles[closedCandles.length - 1];
        const closeTimeSec = lastClosedCandle.time + tfSec;
        const closeTimeMs = closeTimeSec * 1000;

        const bundle: MarketBundle = {
          symbol,
          timeframe: tf,
          priceChange24hPct: 0,
          livePrice: lastClosedCandle.close,
          lastCandleClosed: true,
          wsConnected: true,
          targetCandles: closedCandles.slice(-TARGET_WINDOW_CANDLES),
          h1Candles: h1.filter((c) => c.time + Math.floor(TIMEFRAME_MS.H1 / 1000) <= closeTimeSec).slice(-200),
          h4Candles: h4.filter((c) => c.time + Math.floor(TIMEFRAME_MS.H4 / 1000) <= closeTimeSec).slice(-HTF_WINDOW_CANDLES),
          d1Candles: d1.filter((c) => c.time + Math.floor(TIMEFRAME_MS.D1 / 1000) <= closeTimeSec).slice(-HTF_WINDOW_CANDLES),
          derivatives: null,
          orderFlow: null,
          liquidationEvents: [],
        };

        const evalRes = evaluateSetup(bundle, closeTimeMs);
        const shadowCandleMs: Candle = {
          ...lastClosedCandle,
          time: lastClosedCandle.time * 1000,
        };
        const shadowInput = buildShadowRecordFromEvaluation(evalRes, shadowCandleMs);
        if (shadowInput) {
          insertShadowSignal(shadowInput, db);
        }

        // --- ЖУРНАЛ ПО КАЖДОЙ СВЕЧЕ (не только ЛОНГ/ШОРТ): скоры слоёв + позже форвардная доходность.
        // Догоняем пропущенные свечи (сервер мог быть выключен): проверяем последние CATCHUP_BARS закрытых.
        for (let k = Math.max(MIN_SCORING_WINDOW, closedCandles.length - CATCHUP_BARS); k < closedCandles.length; k++) {
          const closeMs = (closedCandles[k].time + tfSec) * 1000;
          if (hasCandleScore(symbol, tf, closeMs, db)) continue;
          const upTo = closedCandles.slice(0, k + 1);
          const po = scoreBar({ symbol, timeframe: tf, candles: upTo, h4Candles: h4, d1Candles: d1, mode: 'price_only' });
          if (!po) continue;
          const pf = scoreBar({ symbol, timeframe: tf, candles: upTo, h4Candles: h4, d1Candles: d1, mode: 'price_flow' });
          insertCandleScore(
            {
              symbol,
              timeframe: tf,
              candleCloseTime: closeMs,
              rulesVersion: RULES_VERSION,
              open: po.open,
              close: po.close,
              atr: po.atr,
              scoreTotal: po.scoreTotal,
              scoreTotalFlow: pf ? pf.scoreTotal : null,
              verdict: po.verdict,
              scoreHtf: po.layers.htf,
              scoreStructure: po.layers.structure,
              scoreMomentum: po.layers.momentum,
              scoreFlow: pf ? pf.layers.flow : null,
            },
            db,
            nowMs
          );
        }
        // Дозапись форвардной доходности (вход по open следующей свечи, выход по close через H баров)
        for (const rec of listCandleScoresPendingForward(symbol, tf, db)) {
          const idx = closedCandles.findIndex((c) => (c.time + tfSec) * 1000 === rec.candleCloseTime);
          if (idx < 0) continue;
          const [h4b, h16b, h48b] = FORWARD_HORIZONS;
          updateCandleForward(
            rec.id,
            {
              fwd4Atr: forwardReturnAtr(closedCandles, idx, rec.atr, h4b),
              fwd16Atr: forwardReturnAtr(closedCandles, idx, rec.atr, h16b),
              fwd48Atr: forwardReturnAtr(closedCandles, idx, rec.atr, h48b),
            },
            db
          );
        }

        const openSignals = listShadowSignals({ symbol, timeframe: tf, status: 'OPEN' }, db);
        const closedCandlesMs = closedCandles.map((c) => ({ ...c, time: c.time * 1000 }));
        for (const sig of openSignals) {
          const patch = resolveShadowTradeOnCandles(sig, closedCandlesMs, nowMs);
          updateShadowSignalResolution(sig.id, patch, db);
        }
      }
    }

    lastTickAt = Date.now();
  } catch (err) {
    lastError = err instanceof Error ? err.message : String(err);
  } finally {
    busy = false;
  }
}

export function ensureShadowWorkerStarted(): void {
  if (intervalHandle) return;
  intervalHandle = setInterval(() => {
    if (!paused) {
      void runShadowWorkerTick();
    }
  }, 60_000);
}
