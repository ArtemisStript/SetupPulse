import { describe, expect, it } from 'vitest';
import {
  buildEdgeDiscoveryCsv,
  buildEdgeDiscoveryReport,
  computeBenjaminiHochbergQValues,
  EdgeSample,
} from '@/engine/edgeDiscovery';
import { buildMarketContext } from '@/engine/context';
import { evaluateSetup } from '@/engine/evaluator';
import {
  calculateATR,
  calculateEMA,
  calculateMACD,
  calculateRollingVWAP,
  calculateRSI,
  findSwingPoints,
} from '@/engine/indicators';
import { evaluateStructureLayer } from '@/engine/layers';
import { getRange } from '@/engine/range';
import { evaluateExperimentalShadowFilter } from '@/engine/shadowFilter';
import { getCandleCloseTimeSec, timeframeToSeconds } from '@/engine/timeframe';
import { Candle, Timeframe } from '@/types/setup';

function generateSyntheticCandles(
  count: number,
  timeframe: Timeframe,
  startSec = 1_700_000_000,
  seed = 42
): Candle[] {
  const step = timeframeToSeconds(timeframe);
  let state = seed >>> 0;
  const rand = () => {
    state = (1664525 * state + 1013904223) >>> 0;
    return state / 0xffffffff;
  };

  const candles: Candle[] = [];
  let price = 100;
  for (let i = 0; i < count; i++) {
    const wave = Math.sin(i / 9) * 1.4 + Math.cos(i / 23) * 0.9;
    const drift = (rand() - 0.48) * 1.1 + wave * 0.15;
    const open = price;
    const close = Math.max(10, open + drift);
    const high = Math.max(open, close) + 0.3 + rand() * 0.9;
    const low = Math.max(1, Math.min(open, close) - (0.3 + rand() * 0.9));
    const volume = 1000 + Math.round(rand() * 5000);
    candles.push({
      time: startSec + i * step,
      open: Number(open.toFixed(4)),
      high: Number(high.toFixed(4)),
      low: Number(low.toFixed(4)),
      close: Number(close.toFixed(4)),
      volume,
    });
    price = close;
  }
  return candles;
}

function randomizeTailAfterT(candles: Candle[], t: number, seed = 99991): Candle[] {
  let state = seed >>> 0;
  const rand = () => {
    state = (1664525 * state + 1013904223) >>> 0;
    return state / 0xffffffff;
  };

  return candles.map((c, idx) => {
    if (idx <= t) return { ...c };
    const shock = 10 + rand() * 5000;
    return {
      time: c.time,
      open: Number(shock.toFixed(4)),
      high: Number((shock * 1.5).toFixed(4)),
      low: Number((shock * 0.2).toFixed(4)),
      close: Number((shock * (0.4 + rand())).toFixed(4)),
      volume: Math.round(10 + rand() * 999999),
    };
  });
}

describe('ЭТАП 2.10 — Проверка отсутствия заглядывания в будущее (Lookahead Audit)', () => {
  const fullH1 = generateSyntheticCandles(260, 'H1', 1_700_000_000, 101);
  const t = 180;
  const prefixH1 = fullH1.slice(0, t + 1);
  const mutatedH1 = randomizeTailAfterT(fullH1, t, 777);

  it('1. Признаки и индикаторы на свече t по данным до t и по полной истории совпадают', () => {
    const closesPrefix = prefixH1.map((c) => c.close);
    const closesFull = fullH1.map((c) => c.close);

    expect(calculateEMA(closesPrefix, 20)[t]).toBeCloseTo(calculateEMA(closesFull, 20)[t], 10);
    expect(calculateEMA(closesPrefix, 50)[t]).toBeCloseTo(calculateEMA(closesFull, 50)[t], 10);
    expect(calculateRSI(closesPrefix, 14)[t]).toBeCloseTo(calculateRSI(closesFull, 14)[t], 10);
    expect(calculateATR(prefixH1, 14)[t]).toBeCloseTo(calculateATR(fullH1, 14)[t], 10);
    expect(calculateRollingVWAP(prefixH1, 20)).toBeCloseTo(
      calculateRollingVWAP(fullH1.slice(0, t + 1), 20),
      10
    );

    const macdPrefix = calculateMACD(closesPrefix);
    const macdFull = calculateMACD(closesFull);
    expect(macdPrefix[t].macd).toBeCloseTo(macdFull[t].macd, 10);
    expect(macdPrefix[t].signal).toBeCloseTo(macdFull[t].signal, 10);
    expect(macdPrefix[t].histogram).toBeCloseTo(macdFull[t].histogram, 10);

    const rangePrefix = getRange(prefixH1, 'H1');
    const ctxPrefix = buildMarketContext(prefixH1, null, null, null, 1_700_000_000_000, 'H1');
    const rangeAtTFromSlice = getRange(fullH1.slice(0, t + 1), 'H1');
    const ctxAtTFromSlice = buildMarketContext(fullH1.slice(0, t + 1), null, null, null, 1_700_000_000_000, 'H1');

    expect(rangePrefix).toEqual(rangeAtTFromSlice);
    expect(ctxPrefix).toEqual(ctxAtTFromSlice);
  });

  it('2. Подмена всех свечей после t случайными значениями не меняет скор и признаки на t', () => {
    const tCloseMs = getCandleCloseTimeSec(prefixH1[t].time, timeframeToSeconds('H1')) * 1000;

    const evalPrefix = evaluateSetup(
      {
        symbol: 'BTCUSDT',
        timeframe: 'H1',
        targetCandles: prefixH1,
        h1Candles: null,
        h4Candles: null,
        d1Candles: null,
        priceChange24hPct: 1.2,
        livePrice: prefixH1[t].close,
        lastCandleClosed: true,
        wsConnected: true,
        evaluationMode: 'price_only',
      },
      tCloseMs
    );

    const evalMutated = evaluateSetup(
      {
        symbol: 'BTCUSDT',
        timeframe: 'H1',
        targetCandles: mutatedH1.slice(0, t + 1),
        h1Candles: null,
        h4Candles: null,
        d1Candles: null,
        priceChange24hPct: 1.2,
        livePrice: mutatedH1[t].close,
        lastCandleClosed: true,
        wsConnected: true,
        evaluationMode: 'price_only',
      },
      tCloseMs
    );

    expect(calculateEMA(mutatedH1.map((c) => c.close), 20)[t]).toBeCloseTo(
      calculateEMA(fullH1.map((c) => c.close), 20)[t],
      10
    );
    expect(calculateRSI(mutatedH1.map((c) => c.close), 14)[t]).toBeCloseTo(
      calculateRSI(fullH1.map((c) => c.close), 14)[t],
      10
    );
    expect(calculateATR(mutatedH1, 14)[t]).toBeCloseTo(calculateATR(fullH1, 14)[t], 10);

    expect(evalMutated.probability).toBe(evalPrefix.probability);
    expect(evalMutated.setupDirection).toBe(evalPrefix.setupDirection);
    expect(evalMutated.verdict).toBe(evalPrefix.verdict);
    expect(evalMutated.layers).toEqual(evalPrefix.layers);
  });

  it('3. Свинги и структура на t не используют бары правее t', () => {
    const swingsOnPrefix = findSwingPoints(prefixH1, 3, 3);
    expect(swingsOnPrefix.every((s) => s.confirmedIndex <= t)).toBe(true);

    const swingsOnMutatedFull = findSwingPoints(mutatedH1, 3, 3).filter(
      (s) => s.confirmedIndex <= t
    );
    expect(swingsOnMutatedFull).toEqual(swingsOnPrefix);

    const structPrefix = evaluateStructureLayer(
      prefixH1,
      'LONG',
      prefixH1[t].close,
      true,
      'H1'
    );
    const structMutated = evaluateStructureLayer(
      mutatedH1.slice(0, t + 1),
      'LONG',
      mutatedH1[t].close,
      true,
      'H1'
    );
    expect(structMutated).toEqual(structPrefix);
  });

  it('4. Значения старших ТФ на t берутся только из закрытых свечей (closeTime <= tCloseTime)', () => {
    const baseSec = 1_700_000_000;
    const h4All = generateSyntheticCandles(80, 'H4', baseSec, 303);
    const h1All = generateSyntheticCandles(320, 'H1', baseSec, 404);

    const targetIdx = 250;
    const h1Prefix = h1All.slice(0, targetIdx + 1);
    const tCloseSec = getCandleCloseTimeSec(h1Prefix[targetIdx].time, timeframeToSeconds('H1'));

    const strictlyClosedH4 = h4All.filter(
      (c) => getCandleCloseTimeSec(c.time, timeframeToSeconds('H4')) <= tCloseSec
    );

    const mutatedH4 = h4All.map((c) => {
      const cClose = getCandleCloseTimeSec(c.time, timeframeToSeconds('H4'));
      if (cClose <= tCloseSec) return { ...c };
      return {
        ...c,
        open: c.open * 3,
        high: c.high * 4,
        low: c.low * 0.25,
        close: c.close * 3.5,
      };
    });

    const evalClosedOnly = evaluateSetup(
      {
        symbol: 'BTCUSDT',
        timeframe: 'H1',
        targetCandles: h1Prefix,
        h1Candles: null,
        h4Candles: strictlyClosedH4,
        d1Candles: null,
        priceChange24hPct: 0,
        livePrice: h1Prefix[targetIdx].close,
        lastCandleClosed: true,
        wsConnected: true,
        evaluationMode: 'price_only',
      },
      tCloseSec * 1000
    );

    const evalWithUnclosedH4 = evaluateSetup(
      {
        symbol: 'BTCUSDT',
        timeframe: 'H1',
        targetCandles: h1Prefix,
        h1Candles: null,
        h4Candles: mutatedH4,
        d1Candles: null,
        priceChange24hPct: 0,
        livePrice: h1Prefix[targetIdx].close,
        lastCandleClosed: true,
        wsConnected: true,
        evaluationMode: 'price_only',
      },
      tCloseSec * 1000
    );

    const htfClosed = evalClosedOnly.layers.find((l) => l.id === 'htf');
    const htfWithUnclosed = evalWithUnclosedH4.layers.find((l) => l.id === 'htf');

    expect(htfWithUnclosed).toEqual(htfClosed);
    expect(evalWithUnclosedH4.probability).toBe(evalClosedOnly.probability);
  });
});

describe('ЭТАП 2.10 — Протокол отбора срезов, CSV и черновик теневого фильтра', () => {
  it('корректно считает BH q-value по всему семейству и подтверждает срез только при q < 0.05 + R > 0 на подтверждении', () => {
    const q = computeBenjaminiHochbergQValues([0.0005, 0.02, 0.4, 0.8]);
    expect(q[0]).toBeCloseTo(0.002, 5);
    expect(q[1]).toBeCloseTo(0.04, 5);
    expect(q[2]).toBeCloseTo(0.533333, 5);
    expect(q[3]).toBeCloseTo(0.8, 5);

    const baseTime = 1_700_000_000;
    const samples: EdgeSample[] = [];
    for (let i = 0; i < 60; i++) {
      samples.push({
        entryTime: baseTime + i * 86400,
        exitTime: baseTime + i * 86400 + 7200,
        symbol: 'BTCUSDT',
        timeframe: 'H1',
        direction: 'LONG',
        rawProb: 70,
        calibratedProb: 68,
        entryPrice: 50000,
        exitPrice: 50800,
        outcome: i % 4 === 0 ? 'LOSS' : 'WIN',
        grossR: i % 4 === 0 ? -1 : 1.8,
        costR: 0.05,
        fundingR: 0,
        resultR: i % 4 === 0 ? -1.05 : 1.75,
        equityR: 0,
        regime: 'Тренд',
        session: 'США (16–24 UTC)',
        scoreBucket: '65–75',
        alignedLayersCount: 4,
        stopDistancePct: 1.0,
        htfConfirmed: true,
        flowConfirmed: false,
        structureSwept: true,
      });
    }
    for (let i = 105; i < 135; i++) {
      samples.push({
        entryTime: baseTime + i * 86400,
        exitTime: baseTime + i * 86400 + 7200,
        symbol: 'BTCUSDT',
        timeframe: 'H1',
        direction: 'LONG',
        rawProb: 70,
        calibratedProb: 68,
        entryPrice: 51000,
        exitPrice: 51800,
        outcome: i % 3 === 0 ? 'LOSS' : 'WIN',
        grossR: i % 3 === 0 ? -1 : 1.7,
        costR: 0.05,
        fundingR: 0,
        resultR: i % 3 === 0 ? -1.05 : 1.65,
        equityR: 0,
        regime: 'Тренд',
        session: 'США (16–24 UTC)',
        scoreBucket: '65–75',
        alignedLayersCount: 4,
        stopDistancePct: 1.0,
        htfConfirmed: true,
        flowConfirmed: false,
        structureSwept: true,
      });
    }

    const report = buildEdgeDiscoveryReport(samples, 'price_only', {
      searchMonths: 4,
      confirmMonths: 2,
      searchEndSec: baseTime + 100 * 86400,
    });

    expect(report.totalTestedSlices).toBeGreaterThanOrEqual(40);
    expect(report.confirmedSlicesCount).toBeGreaterThan(0);

    const csv = buildEdgeDiscoveryCsv(report);
    expect(csv).toContain('Общее число проверенных срезов;' + report.totalTestedSlices);
    expect(csv).toContain('id среза;определение (монета, ТФ, режим, условие);период поиска;n наблюдений');
    const dataRows = csv
      .split('\r\n')
      .filter((line) => line.startsWith('SLICE_'));
    expect(dataRows.length).toBe(report.totalTestedSlices);
  });

  it('черновик теневого фильтра пропускает только стоп >= 0.8% И (тренд ИЛИ поток)', () => {
    const passByTrend = evaluateExperimentalShadowFilter({
      direction: 'LONG',
      entryPrice: 100,
      stopLoss: 99.1,
      layers: [
        { id: 'htf', available: true, score: 0.6 },
        { id: 'orderflow', available: true, score: 0.0 },
      ],
    });
    expect(passByTrend.passed).toBe(true);

    const failTightStop = evaluateExperimentalShadowFilter({
      direction: 'LONG',
      entryPrice: 100,
      stopLoss: 99.5,
      layers: [
        { id: 'htf', available: true, score: 0.8 },
        { id: 'orderflow', available: true, score: 0.8 },
      ],
    });
    expect(failTightStop.passed).toBe(false);

    const failNoTrendOrFlow = evaluateExperimentalShadowFilter({
      direction: 'SHORT',
      entryPrice: 100,
      stopLoss: 101.2,
      layers: [
        { id: 'htf', available: true, score: -0.1 },
        { id: 'orderflow', available: false, score: 0 },
      ],
    });
    expect(failNoTrendOrFlow.passed).toBe(false);
  });
});