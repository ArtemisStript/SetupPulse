import { describe, expect, it } from 'vitest';
import {
  buildOrderFlowSnapshot,
  computeDepthBands,
  computeOrderFlowFromTrades,
  evaluateOrderFlowLayer,
} from '../orderflow';
import { evaluateDerivativesLayer } from '../derivatives';
import { calculateStopAndTarget, evaluateEntryScenarioRule } from '../risk';
import { Candle, TradeSample } from '@/types/setup';

describe('Stage 2.8 — Part A Verification (Orderbook, Whales, L/S, Entry Scenarios)', () => {
  it('A1. Distinguishes ±0.1% and ±0.5% depth bands when ±0.5% is covered, and excludes layer when ±0.5% is uncovered', () => {
    const mid = 100;
    const fullBids: Array<[number, number]> = [
      [99.95, 10], // внутри ±0.1%
      [99.7, 25],  // внутри ±0.5%, вне ±0.1%
      [99.4, 40],  // граница ниже -0.5% (подтверждает покрытие)
    ];
    const fullAsks: Array<[number, number]> = [
      [100.05, 5],  // внутри ±0.1%
      [100.3, 15],  // внутри ±0.5%, вне ±0.1%
      [100.6, 30],  // граница выше +0.5% (подтверждает покрытие)
    ];

    const coveredSample = computeDepthBands(fullBids, fullAsks, 100_000);
    expect(coveredSample.midPrice).toBe(mid);
    expect(coveredSample.covered05).toBe(true);
    expect(coveredSample.bidVol01).toBe(10);
    expect(coveredSample.bidVol05).toBe(35);
    expect(coveredSample.bidVol05).toBeGreaterThanOrEqual(coveredSample.bidVol01);
    expect(coveredSample.bidVol05).not.toBe(coveredSample.bidVol01);
    expect(coveredSample.askVol05).toBeGreaterThanOrEqual(coveredSample.askVol01);
    expect(coveredSample.askVol05).not.toBe(coveredSample.askVol01);

    // Стакан без покрытия ±0.5% (как было при depth20/100 на ликвидных парах)
    const shallowSample = computeDepthBands(
      [[99.95, 10], [99.85, 20]],
      [[100.05, 5], [100.15, 15]],
      100_000
    );
    expect(shallowSample.covered05).toBe(false);

    const candles: Candle[] = [
      { time: 100, open: 100, high: 101, low: 99, close: 100, volume: 100 },
      { time: 3700, open: 100, high: 101, low: 99, close: 100, volume: 100 },
    ];
    const snap = buildOrderFlowSnapshot({
      depthSamples: [shallowSample],
      trades: [],
      timeframe: 'H1',
      targetCandles: candles,
      nowMs: 100_000,
    });
    const layer = evaluateOrderFlowLayer(snap, 'LONG');
    expect(layer.available).toBe(false);
    expect(layer.effectiveWeight).toBe(0);
  });

  it('A2. Uses top 0.5% notional percentile (99.5th) instead of 5x median for whale trades', () => {
    const trades: TradeSample[] = [];
    // 198 мелких сделок по $100 (медиана = $100; старый порог 5x медианы был бы $500)
    for (let i = 0; i < 198; i++) {
      trades.push({ timeMs: 1000 + i, price: 100, qty: 1, isBuyerMaker: false });
    }
    // 1 средняя сделка $1,000 (> 5x медианы, но ниже 99.5-го перцентиля)
    trades.push({ timeMs: 2000, price: 100, qty: 10, isBuyerMaker: false });
    // 1 китовая сделка $50,000 (топ 0.5%)
    trades.push({ timeMs: 3000, price: 100, qty: 500, isBuyerMaker: true });

    const stats = computeOrderFlowFromTrades(trades, 60);
    expect(stats.largeBuysCount).toBe(0);
    expect(stats.largeSellsCount).toBe(1);
    expect(stats.largeSellVol).toBe(500);
  });

  it('A3. Scores L/S ratio by 30d percentile/z-score (top/bottom 10%) and gives 0 score for constant L/S', () => {
    const constantHistory = Array.from({ length: 30 }, () => 2.1);
    const constRes = evaluateDerivativesLayer(
      {
        fundingRate: 0,
        fundingIntervalHours: 8,
        openInterest: 1000,
        oiChangePct: 0,
        longShortRatio: 2.1,
        lsHistory30d: constantHistory,
        longLiquidationUsd15m: 0,
        shortLiquidationUsd15m: 0,
        liquidationEventsCount: 0,
      },
      'SHORT',
      0
    );
    const constLsCrit = constRes.layer.criteria.find((c) => c.id === 'deriv-ls-liq')!;
    expect(constLsCrit.explanation).toContain('константа за 30д, балл 0');
    expect(constRes.layer.score).toBe(0);

    // Распределение 1.0..1.29 и текущее значение 2.5 (верхний дециль -> шорт-сигнал)
    const variedHistory = Array.from({ length: 30 }, (_, i) => 1.0 + i * 0.01);
    const extremeRes = evaluateDerivativesLayer(
      {
        fundingRate: 0,
        fundingIntervalHours: 8,
        openInterest: 1000,
        oiChangePct: 0,
        longShortRatio: 2.5,
        lsHistory30d: variedHistory,
        longLiquidationUsd15m: 0,
        shortLiquidationUsd15m: 0,
        liquidationEventsCount: 0,
      },
      'SHORT',
      0
    );
    // Знаковая шкала (лонг +, шорт −): толпа в лонге → контрарное давление ВНИЗ → score < 0.
    // (Прежняя версия теста закрепляла ошибочный знак для SHORT.)
    expect(extremeRes.layer.score).toBeLessThan(0);
  });

  it('A4. Filters entry scenarios by net R:R >= 2.0 and cost share <= 25% of risk, and flags narrow stop by cost > 25%', () => {
    // Хороший сценарий: стоп 2% от цены (издержки ~0.16% = ~7.4% риска <= 25%), R:R = 1:3
    const good = evaluateEntryScenarioRule({
      id: 1,
      name: 'Valid scenario',
      direction: 'LONG',
      entryPrice: 100,
      stopLoss: 98,
      takeProfit: 106.5,
    });
    expect(good.passed).toBe(true);
    expect(good.netRR).toBeGreaterThanOrEqual(2.0);
    expect(good.costShareOfRiskPct).toBeLessThanOrEqual(25);

    // Плохой R:R = 0.34
    const lowRR = evaluateEntryScenarioRule({
      id: 2,
      name: 'Low RR',
      direction: 'LONG',
      entryPrice: 100,
      stopLoss: 97,
      takeProfit: 101.2,
    });
    expect(lowRR.passed).toBe(false);
    expect(lowRR.rejectReason).toContain('не проходит: R:R');

    // Слишком узкий стоп (0.2% от цены => издержки ~0.16% > 25% от общего риска)
    const narrowStop = evaluateEntryScenarioRule({
      id: 3,
      name: 'Narrow stop',
      direction: 'LONG',
      entryPrice: 100,
      stopLoss: 99.8,
      takeProfit: 103,
    });
    expect(narrowStop.passed).toBe(false);
    expect(narrowStop.rejectReason).toContain('стоп слишком узкий: издержки');

    // Высокий R:R > 4 при широком стопе НЕ должен вызывать ложное предупреждение narrowStopWarning
    const wideHighRR = calculateStopAndTarget({
      direction: 'LONG',
      entry: 100,
      swingHigh: 120,
      swingLow: 97,
      atr: 1,
      upsideTarget: 118,
      downsideTarget: 95,
    });
    expect(wideHighRR.netRR).toBeGreaterThan(4);
    expect(wideHighRR.narrowStopWarning).toBe(false);
  });
});