import { evaluateSetup } from '@/engine/evaluator';
import {
  EdgeSample,
  getScoreBucketLabel,
  getUtcSessionLabel,
} from '@/engine/edgeDiscovery';
import {
  filterClosedHigherTimeframeCandles,
  simulateTradeExecution,
} from '@/engine/backtest';
import { getCandleCloseTimeSec, timeframeToSeconds } from '@/engine/timeframe';
import { TIMEFRAME_CONFIG } from '@/lib/ticker';
import { BacktestMode, Candle, Timeframe } from '@/types/setup';

const FAPI_BASE = 'https://fapi.binance.com';
const SYMBOLS = ['BTCUSDT', 'ETHUSDT', 'SOLUSDT', 'BNBUSDT', 'XRPUSDT', 'DOGEUSDT'];
const TIMEFRAMES: Timeframe[] = ['M15', 'H1', 'H4'];

async function fetchPaginatedKlines(
  symbol: string,
  timeframe: Timeframe,
  startSec: number,
  endSec: number
): Promise<Candle[]> {
  const interval = TIMEFRAME_CONFIG[timeframe]?.binanceInterval ?? timeframe.toLowerCase();
  const map = new Map<number, Candle>();
  let cursorMs = startSec * 1000;
  const endMs = endSec * 1000;

  while (cursorMs < endMs) {
    const url = `${FAPI_BASE}/fapi/v1/klines?symbol=${symbol}&interval=${interval}&startTime=${cursorMs}&endTime=${endMs}&limit=1500`;
    const res = await fetch(url, { cache: 'no-store' });
    if (!res.ok) break;
    const raw = (await res.json()) as unknown[][];
    if (!Array.isArray(raw) || raw.length === 0) break;

    for (const item of raw) {
      const t = Math.floor(Number(item[0]) / 1000);
      map.set(t, {
        time: t,
        open: Number(item[1]),
        high: Number(item[2]),
        low: Number(item[3]),
        close: Number(item[4]),
        volume: Number(item[5]),
        takerBuyVolume: Number(item[9]),
      });
    }

    const lastOpenMs = Number(raw[raw.length - 1][0]);
    if (!Number.isFinite(lastOpenMs) || lastOpenMs <= cursorMs) break;
    cursorMs = lastOpenMs + timeframeToSeconds(timeframe) * 1000;
  }

  return Array.from(map.values()).sort((a, b) => a.time - b.time);
}

export async function collectHistoricalEdgeSamples(
  monthsBack = 6,
  mode: BacktestMode = 'price_only'
): Promise<EdgeSample[]> {
  const nowSec = Math.floor(Date.now() / 1000);
  const startSec = nowSec - monthsBack * 30 * 86400;
  const allSamples: EdgeSample[] = [];

  for (const symbol of SYMBOLS) {
    const d1Candles = await fetchPaginatedKlines(symbol, 'D1', startSec - 220 * 86400, nowSec);
    const h4Candles = await fetchPaginatedKlines(symbol, 'H4', startSec - 220 * 14400, nowSec);

    for (const timeframe of TIMEFRAMES) {
      const tfSec = timeframeToSeconds(timeframe);
      const candles =
        timeframe === 'H4'
          ? h4Candles
          : await fetchPaginatedKlines(symbol, timeframe, startSec - 220 * tfSec, nowSec);

      if (candles.length < 220) continue;

      const step = timeframe === 'M15' ? 4 : timeframe === 'H1' ? 2 : 1;
      let cooldownUntilIdx = 0;

      for (let i = 200; i < candles.length - 49; i += step) {
        if (i < cooldownUntilIdx) continue;
        const bar = candles[i];
        const barCloseSec = getCandleCloseTimeSec(bar.time, tfSec);
        if (barCloseSec < startSec) continue;

        const sliceStart = Math.max(0, i - 249);
        const windowCandles: Candle[] = candles.slice(sliceStart, i + 1);
        const closedH4 = filterClosedHigherTimeframeCandles(
          h4Candles,
          timeframeToSeconds('H4'),
          barCloseSec
        );
        const closedD1 = filterClosedHigherTimeframeCandles(
          d1Candles,
          timeframeToSeconds('D1'),
          barCloseSec
        );

        const evaluation = evaluateSetup(
          {
            symbol,
            timeframe,
            targetCandles: windowCandles,
            h1Candles: null,
            h4Candles: closedH4,
            d1Candles: closedD1,
            priceChange24hPct: 0,
            livePrice: bar.close,
            lastCandleClosed: true,
            wsConnected: true,
            evaluationMode: mode,
          },
          barCloseSec * 1000
        );

        if (evaluation.verdict === 'WAIT' || !evaluation.levels) continue;

        const direction = evaluation.setupDirection;
        const entryPrice = evaluation.levels.entry;
        const stopLoss = evaluation.levels.stopLoss;
        const takeProfit = evaluation.levels.takeProfit;
        const stopDistancePct =
          entryPrice > 0 ? (Math.abs(entryPrice - stopLoss) / entryPrice) * 100 : 0;

        const sim = simulateTradeExecution({
          candles,
          signalBarIdx: i,
          direction,
          stopLoss,
          takeProfit,
          fundingHistory: [],
          maxHoldBars: 48,
        });
        if (!sim) continue;

        const htfLayer = evaluation.layers.find((l) => l.id === 'htf');
        const flowLayer = evaluation.layers.find((l) => l.id === 'orderflow');
        const structureLayer = evaluation.layers.find((l) => l.id === 'structure');

        const htfAligned = htfLayer
          ? direction === 'LONG'
            ? htfLayer.score
            : -htfLayer.score
          : 0;
        const flowAligned = flowLayer
          ? direction === 'LONG'
            ? flowLayer.score
            : -flowLayer.score
          : 0;

        const alignedLayersCount = evaluation.layers.filter((l) => {
          if (!l.available) return false;
          const aligned = direction === 'LONG' ? l.score : -l.score;
          return aligned > 0.25;
        }).length;

        const structureSwept = Boolean(
          structureLayer?.criteria.some((c) => c.id.includes('sweep') && c.status === 'pass')
        );

        const regimeLabel =
          evaluation.context.h4Trend === 'LONG' || evaluation.context.h4Trend === 'SHORT'
            ? 'Тренд'
            : 'Боковик';

        allSamples.push({
          entryTime: sim.entryTime,
          exitTime: sim.exitTime,
          symbol,
          timeframe,
          direction,
          rawProb: evaluation.probability,
          calibratedProb: evaluation.calibratedProbability ?? evaluation.probability,
          entryPrice: sim.entryPrice,
          exitPrice: sim.exitPrice,
          outcome: sim.outcome,
          grossR: sim.grossR,
          costR: sim.costR,
          fundingR: sim.fundingR,
          resultR: sim.resultR,
          equityR: 0,
          regime: regimeLabel,
          session: getUtcSessionLabel(barCloseSec),
          scoreBucket: getScoreBucketLabel(evaluation.probability),
          alignedLayersCount,
          stopDistancePct: Number(stopDistancePct.toFixed(3)),
          htfConfirmed: Boolean(htfLayer?.available && htfAligned > 0.25),
          flowConfirmed: Boolean(flowLayer?.available && flowAligned > 0.25),
          structureSwept,
        });

        cooldownUntilIdx = Math.max(i + 1, sim.exitBarIdx);
      }
    }
  }

  return allSamples;
}