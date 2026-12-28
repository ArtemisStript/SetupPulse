import { describe, expect, it } from 'vitest';
import { deflateRawSync } from 'zlib';
import { Candle, DepthBandSample, TradeSample } from '@/types/setup';
import { evaluateSetup } from '../evaluator';
import { getRange } from '../range';
import {
  calculateNetRR,
  calculateStopAndTarget,
  computeRRScoreContribution,
} from '../risk';
import { evaluateDerivativesLayer, normalizeFundingTo8h } from '../derivatives';
import { findSwingPoints } from '../indicators';
import {
  buildModelLiquidationZones,
  isLevelSweptAfter,
} from '../layers';
import {
  averageDepthBands30s,
  buildOrderFlowSnapshot,
  computeDepthBands,
  evaluateOrderFlowLayer,
} from '../orderflow';
import {
  computeBrierScore,
  computeWilsonCI,
  filterClosedHigherTimeframeCandles,
  runWalkForwardBacktest,
  simulateTradeExecution,
} from '../backtest';
import { extractCsvFromZipBuffer } from '@/lib/zip';

function generateTrendCandles(
  count: number,
  startPrice: number,
  stepPerBar: number,
  volatility = 2
): Candle[] {
  const candles: Candle[] = [];
  let price = startPrice;
  for (let i = 0; i < count; i++) {
    const wave = Math.sin(i * 0.55) * volatility * 2.5;
    const open = price + wave;
    const close = price + stepPerBar + wave * 0.8;
    const vol = 1000 + i * 10;
    candles.push({
      time: 1700000000 + i * 3600,
      open: Number(open.toFixed(2)),
      high: Number((Math.max(open, close) + volatility).toFixed(2)),
      low: Number((Math.min(open, close) - volatility).toFixed(2)),
      close: Number(close.toFixed(2)),
      volume: vol,
      takerBuyVolume: Number((vol * (stepPerBar >= 0 ? 0.58 : 0.42)).toFixed(2)),
    });
    price += stepPerBar;
  }
  return candles;
}

describe('SetupPulse — Core, Live & Backtest Audit Verification', () => {
  it('1. Builds model liquidation zones (25x/50x/100x) from OI growth candles and keeps them static across ticks', () => {
    const candles = generateTrendCandles(40, 100, 0.01, 0.05);
    const targetCandle = candles[30];
    const oiHistory = [
      { time: candles[29].time, sumOpenInterest: 10000 },
      { time: targetCandle.time, sumOpenInterest: 15000 },
    ];

    const zones = buildModelLiquidationZones(candles, oiHistory);
    expect(zones.length).toBe(6);
    expect(zones.every((z) => z.label.includes('модельная оценка'))).toBe(true);
    expect(zones.some((z) => z.price === Number((targetCandle.close * 1.02).toFixed(4)))).toBe(true);
    expect(zones.some((z) => z.price === Number((targetCandle.close * 0.98).toFixed(4)))).toBe(true);

    const evalTick1 = evaluateSetup({
      symbol: 'BTCUSDT',
      timeframe: 'H1',
      targetCandles: candles,
      h1Candles: candles,
      h4Candles: candles,
      d1Candles: candles,
      priceChange24hPct: 1,
      livePrice: candles[candles.length - 1].close,
      oiHistory,
    });

    const evalTick2 = evaluateSetup({
      symbol: 'BTCUSDT',
      timeframe: 'H1',
      targetCandles: candles,
      h1Candles: candles,
      h4Candles: candles,
      d1Candles: candles,
      priceChange24hPct: 1,
      livePrice: candles[candles.length - 1].close + 0.5,
      oiHistory,
    });

    const modelZones1 = evalTick1.levels!.zoneMarkers.filter((z) =>
      z.label.includes('модельная оценка')
    );
    const modelZones2 = evalTick2.levels!.zoneMarkers.filter((z) =>
      z.label.includes('модельная оценка')
    );
    expect(modelZones1).toEqual(modelZones2);
  });

  it('2. Filters out swept liquidity levels after formation', () => {
    const candles: Candle[] = [
      { time: 1000, open: 100, high: 105, low: 99, close: 102, volume: 100 },
      { time: 2000, open: 102, high: 103, low: 98, close: 100, volume: 100 },
      { time: 3000, open: 100, high: 106, low: 99, close: 104, volume: 100 },
    ];

    expect(isLevelSweptAfter(candles, 0, 105, 'above')).toBe(true);
    expect(isLevelSweptAfter(candles, 0, 108, 'above')).toBe(false);
    expect(isLevelSweptAfter(candles, 1, 98, 'below')).toBe(false);
  });

  it('3. Computes orderbook imbalance in ±0.1% and ±0.5% bands averaged over 30s and halves book weight proportionally', () => {
    const sample1 = computeDepthBands(
      [
        [99.95, 10],
        [99.70, 20],
        [98.00, 500],
      ],
      [
        [100.05, 5],
        [100.30, 10],
        [102.00, 500],
      ],
      100_000
    );

    expect(sample1.midPrice).toBe(100);
    expect(sample1.bidVol01).toBe(10);
    expect(sample1.askVol01).toBe(5);
    expect(sample1.bidVol05).toBe(30);
    expect(sample1.askVol05).toBe(15);

    const sample2: DepthBandSample = {
      ...sample1,
      timestampMs: 115_000,
    };
    const oldSample: DepthBandSample = {
      ...sample1,
      bidVol01: 999,
      timestampMs: 70_000,
    };

    const avg = averageDepthBands30s([oldSample, sample1, sample2], 120_000);
    expect(avg.sampleCount).toBe(2);
    expect(avg.bidVol01).toBe(10);

    const flowSnap = buildOrderFlowSnapshot({
      depthSamples: [sample1, sample2],
      trades: [],
      timeframe: 'M15',
      targetCandles: generateTrendCandles(10, 100, 0.1),
      nowMs: 120_000,
      bookConfirmedByBacktest: false,
    });
    const layer = evaluateOrderFlowLayer(flowSnap, 'LONG');
    const bookCrit = layer.criteria.find((c) => c.id === 'of-book')!;
    const cvdCrit = layer.criteria.find((c) => c.id === 'of-cvd')!;
    const whaleCrit = layer.criteria.find((c) => c.id === 'of-whales')!;

    expect(bookCrit.weightPct).toBe(2.5);
    expect(cvdCrit.weightPct).toBe(7.5);
    expect(whaleCrit.weightPct).toBe(5.0);
  });

  it('4. Binds order flow window to current + previous candle (N min) and detects whales relative to median volume', () => {
    const candles: Candle[] = [
      { time: 1000, open: 100, high: 101, low: 99, close: 100, volume: 10 },
      { time: 1900, open: 100, high: 102, low: 100, close: 101, volume: 10 },
    ];

    const trades: TradeSample[] = [
      { timeMs: 500_000, price: 100, qty: 100, isBuyerMaker: false },
      { timeMs: 1_100_000, price: 100, qty: 2, isBuyerMaker: false },
      { timeMs: 1_200_000, price: 100, qty: 2, isBuyerMaker: true },
      { timeMs: 1_300_000, price: 100, qty: 2, isBuyerMaker: false },
      { timeMs: 1_950_000, price: 101, qty: 12, isBuyerMaker: false },
    ];

    const snap = buildOrderFlowSnapshot({
      depthSamples: [],
      trades,
      timeframe: 'M15',
      targetCandles: candles,
      nowMs: 2_000_000,
    });

    expect(snap.windowMinutes).toBe(30);
    expect(snap.medianTradeVol).toBe(2);
    expect(snap.whaleThresholdVol).toBeGreaterThan(2);
    expect(snap.largeBuysCount).toBe(1);
    expect(snap.largeSellsCount).toBe(0);
  });

  it('5 & 6. Caps R:R score contribution at 3, warns on narrow stop R:R > 4, and blocks stale WS signals', () => {
    expect(computeRRScoreContribution(3.0, 'LONG')).toBe(
      computeRRScoreContribution(5.5, 'LONG')
    );

    const narrowRes = calculateStopAndTarget({
      direction: 'SHORT',
      entry: 100,
      swingHigh: 100.2,
      swingLow: 95,
      atr: 2,
      upsideTarget: 106,
      downsideTarget: 85,
    });
    expect(narrowRes.stopLoss).toBe(102);
    expect(narrowRes.narrowStopWarning).toBe(false);

    const rrInfo = calculateNetRR(100, 99, 102);
    expect(rrInfo.netRR).toBeLessThan(rrInfo.grossRR);

    const candles = generateTrendCandles(160, 200, 0.3, 1.5);
    const livePrice = candles[candles.length - 1].close;
    const rangeInfo = getRange(candles, 'M15', livePrice);

    const staleEval = evaluateSetup({
      symbol: 'ETHUSDT',
      timeframe: 'M15',
      targetCandles: candles,
      h1Candles: candles,
      h4Candles: candles,
      d1Candles: candles,
      priceChange24hPct: 2.0,
      livePrice,
      wsConnected: false,
    });

    expect(staleEval.context.rangePct).toBe(rangeInfo.positionPct);
    expect(staleEval.verdict).toBe('WAIT');
    expect(staleEval.verdictLabel).toBe('ЖДАТЬ — данные устарели');
    expect(staleEval.isCalibrated).toBe(false);
    expect(normalizeFundingTo8h(0.00003, 1)).toBeCloseTo(0.00024, 6);
    expect(
      evaluateDerivativesLayer(
        {
          fundingRate: 0.0002,
          fundingIntervalHours: 8,
          openInterest: 1000,
          oiChangePct: 0,
          longShortRatio: 1,
          longLiquidationUsd15m: 0,
          shortLiquidationUsd15m: 0,
          liquidationEventsCount: 0,
        },
        'LONG',
        0
      ).layer.criteria[0].status
    ).toBe('partial');
  });

  it('7. Backtest audit: no lookahead in swings/HTF, SL-first on same-bar SL+TP, funding accrual, Wilson CI, Brier & mode-matched calibration', () => {
    // 7a. Без заглядывания в будущее: свинг подтверждается только через rightBars справа
    const swingCandles: Candle[] = [
      { time: 100, open: 10, high: 11, low: 9, close: 10, volume: 10 },
      { time: 200, open: 10, high: 12, low: 9, close: 11, volume: 10 },
      { time: 300, open: 11, high: 15, low: 10, close: 14, volume: 10 }, // пик на index=2
      { time: 400, open: 14, high: 13, low: 11, close: 12, volume: 10 }, // 1 бар справа
      { time: 500, open: 12, high: 12, low: 10, close: 11, volume: 10 }, // 2 бара справа -> подтверждён на index=4
    ];
    expect(findSwingPoints(swingCandles.slice(0, 4), 2, 2).length).toBe(0);
    const confirmedSwings = findSwingPoints(swingCandles, 2, 2);
    expect(confirmedSwings.length).toBe(1);
    expect(confirmedSwings[0].confirmedIndex).toBe(4);

    // 7b. Старшие ТФ: только полностью закрытые свечи на момент сигнала
    const h4: Candle[] = [
      { time: 0, open: 100, high: 105, low: 95, close: 104, volume: 100 },     // закроется в 14400
      { time: 14400, open: 104, high: 120, low: 100, close: 118, volume: 100 }, // закроется в 28800
    ];
    const closedAt21600 = filterClosedHigherTimeframeCandles(h4, 14400, 21600);
    expect(closedAt21600?.length).toBe(1);
    expect(closedAt21600?.[0].time).toBe(0);

    // 7c. Исполнение: вход на открытии след. свечи, SL раньше TP внутри одной свечи, фандинг за 8ч
    const execCandles: Candle[] = [
      { time: 1000, open: 99, high: 101, low: 98, close: 100, volume: 100 },  // сигнал на закрытии
      { time: 4600, open: 100, high: 103, low: 97, close: 101, volume: 100 }, // вход по open=100, позиция удерживается
      { time: 8200, open: 101, high: 110, low: 94, close: 102, volume: 100 }, // внутри свечи и SL=95 и TP=108 -> SL срабатывает первым!
    ];
    const execRes = simulateTradeExecution({
      candles: execCandles,
      signalBarIdx: 0,
      direction: 'LONG',
      stopLoss: 95,
      takeProfit: 108,
      fundingHistory: [{ time: 7200, rate: 0.001 }], // 0.1% фандинг в окне удержания при риске 5% -> -0.02R
    });
    expect(execRes).not.toBeNull();
    expect(execRes!.entryPrice).toBe(100);
    expect(execRes!.outcome).toBe('LOSS');
    expect(execRes!.grossR).toBe(-1);
    expect(execRes!.fundingR).toBeCloseTo(-0.02, 4);

    // 7d. Wilson 95% CI и Brier Score
    const wilson = computeWilsonCI(60, 100);
    expect(wilson.lowPct).toBeGreaterThan(49);
    expect(wilson.highPct).toBeLessThan(70);
    const brier = computeBrierScore([
      { probPct: 80, won: true },
      { probPct: 80, won: false },
    ]);
    expect(brier).toBeCloseTo(0.34, 4);

    // 7e. Распаковка ZIP из Binance Vision
    const sampleCsv = 'create_time,symbol,sum_open_interest,sum_open_interest_value,a,b,count_long_short_ratio\n2026-05-01 00:05:00,BTCUSDT,50000,3000000000,1,1,1.25';
    const deflated = deflateRawSync(Buffer.from(sampleCsv, 'utf8'));
    const fnBuf = Buffer.from('BTCUSDT-metrics-2026-05-01.csv', 'utf8');
    const localHdr = Buffer.alloc(30);
    localHdr.writeUInt32LE(0x04034b50, 0);
    localHdr.writeUInt16LE(8, 8);
    localHdr.writeUInt32LE(deflated.length, 18);
    localHdr.writeUInt32LE(sampleCsv.length, 22);
    localHdr.writeUInt16LE(fnBuf.length, 26);
    const cdHdr = Buffer.alloc(46);
    cdHdr.writeUInt32LE(0x02014b50, 0);
    cdHdr.writeUInt16LE(8, 10);
    cdHdr.writeUInt32LE(deflated.length, 20);
    cdHdr.writeUInt32LE(sampleCsv.length, 24);
    cdHdr.writeUInt16LE(fnBuf.length, 28);
    cdHdr.writeUInt32LE(0, 42);
    const fakeZip = Buffer.concat([localHdr, fnBuf, deflated, cdHdr, fnBuf]);
    expect(extractCsvFromZipBuffer(fakeZip)).toBe(sampleCsv);

    // 7f. Калибровка применяется в live только к тому режиму, на котором обучена
    const longCandles = generateTrendCandles(320, 100, 0.2, 1.0);
    const btReport = runWalkForwardBacktest({
      symbol: 'BTCUSDT',
      timeframe: 'H1',
      mode: 'price_only',
      targetCandles: longCandles,
      h1Candles: longCandles,
      h4Candles: longCandles,
      d1Candles: longCandles,
    });
    expect(btReport.mode).toBe('price_only');
    // Утверждение «0 перебранных параметров» убрано: правила менялись после просмотра результатов
    expect(btReport.searchedParamsCount).toBeNull();
    expect(btReport.searchedParamsNote).toContain('Версия правил');
    expect(btReport.baselines.randomEntry).toBeDefined();
    expect(btReport.baselines.emaTrend).toBeDefined();
    expect(btReport.baselines.buyAndHold).toBeDefined();

    // Попытка применить калибровку от price_only к режиму full отклоняется
    const mismatchedEval = evaluateSetup({
      symbol: 'BTCUSDT',
      timeframe: 'H1',
      targetCandles: longCandles,
      h1Candles: longCandles,
      h4Candles: longCandles,
      d1Candles: longCandles,
      priceChange24hPct: 1,
      evaluationMode: 'full',
      calibration: {
        mode: 'price_only',
        buckets: [
          { bucket: '50-60', count: 50, wins: 30, winRatePct: 60, avgR: 0.5, expectedMidPct: 55, calibratedPct: 60 },
          { bucket: '60-70', count: 50, wins: 32, winRatePct: 64, avgR: 0.6, expectedMidPct: 65, calibratedPct: 64 },
          { bucket: '70-80', count: 50, wins: 35, winRatePct: 70, avgR: 0.8, expectedMidPct: 75, calibratedPct: 70 },
          { bucket: '80+', count: 50, wins: 40, winRatePct: 80, avgR: 1.0, expectedMidPct: 85, calibratedPct: 80 },
        ],
        trainedAt: Date.now(),
      },
    });
    expect(mismatchedEval.isCalibrated).toBe(false);
    expect(mismatchedEval.calibrationModeNote).toContain('не применяется');
  });
});

