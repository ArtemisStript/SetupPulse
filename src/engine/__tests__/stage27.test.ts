import { describe, expect, it } from 'vitest';
import {
  analyzeDeepOrderbook,
  analyzeWhaleTrades,
  buildThreeScenarios,
  computeBrierReport,
  fitCalibrationOnIS,
  formatScoreDisplay,
  getCalibrationBannerState,
  LocalDiffOrderbook,
  normalizeLongShortRatio,
  OosBrierSample,
  RawAggTrade,
} from '../stage27Fixes';
import {
  applyBenjaminiHochberg,
  blockBootstrapIC,
  blockPermutationTest,
  computeBarScoresNoLookahead,
  computeCostInRReport,
  detectVisionCoverage,
  determineEdgeVerdict,
  evaluateSymbolPredictivePower,
  PredictiveCandle,
} from '../predictivePower';

function makeSyntheticCandles(count: number, withVision = false): PredictiveCandle[] {
  const out: PredictiveCandle[] = [];
  let price = 50000;
  const baseTime = Date.UTC(2026, 0, 1);
  for (let i = 0; i < count; i++) {
    const delta = Math.sin(i / 7) * 120 + (i % 5 === 0 ? 80 : -35);
    const open = price;
    const close = Math.max(1000, open + delta);
    const high = Math.max(open, close) + 60;
    const low = Math.min(open, close) - 60;
    const volume = 100 + (i % 13) * 15;
    out.push({
      time: baseTime + i * 3600 * 1000,
      open,
      high,
      low,
      close,
      volume,
      takerBuyBaseVolume: close >= open ? volume * 0.62 : volume * 0.38,
      ...(withVision
        ? {
            openInterest: 10000 + i * 12 + Math.cos(i / 4) * 300,
            longShortRatio: 1.2 + Math.sin(i / 10) * 0.5,
          }
        : {}),
    });
    price = close;
  }
  return out;
}

describe('Этап 2.7 — Часть A (Исправления A1–A7)', () => {
  it('A1. Баннер калибровки различает trainedMode и currentMode', () => {
    const isSamples: OosBrierSample[] = Array.from({ length: 220 }, (_, i) => ({
      rawScore: 75,
      bucketKey: '70-80',
      won: i % 2 === 0,
    }));
    const cal = fitCalibrationOnIS(isSamples, 'Price-only');

    const bannerMismatch = getCalibrationBannerState(cal, 'Full', '70-80');
    expect(bannerMismatch.status).toBe('mode_mismatch');
    expect(bannerMismatch.trainedMode).toBe('Price-only');
    expect(bannerMismatch.currentMode).toBe('Full');
    expect(bannerMismatch.message).toContain(
      'Калибровка обучена на режиме Price-only; текущий режим Full — не применяется'
    );
  });

  it('A2. Brier считает сырой скор, калиброванный OOS и базовую частоту (сырой !== калиброванный)', () => {
    const isSamples: OosBrierSample[] = Array.from({ length: 240 }, (_, i) => ({
      rawScore: 80, // завышенный сырой скор (0.80)
      bucketKey: '75-85',
      won: i < 120, // реальная частота на IS = 0.50
    }));
    const cal = fitCalibrationOnIS(isSamples, 'Price+Flow');

    const oosSamples: OosBrierSample[] = Array.from({ length: 100 }, (_, i) => ({
      rawScore: 80,
      bucketKey: '75-85',
      won: i < 52, // реальная частота на OOS = 0.52
    }));

    const report = computeBrierReport(oosSamples, cal, 'Price+Flow');
    expect(report.calibrationAppliedToOos).toBe(true);
    expect(report.brierCalibrated).not.toBeNull();
    expect(report.brierCalibrated).not.toBe(report.brierRaw);
    expect(report.brierBaseline).toBeCloseTo(0.52 * 0.48, 5);
    expect(report.brierCalibrated!).toBeLessThan(report.brierRaw);
  });

  it('A3. Скрывает «Вероятность (калибр.)» при < 200 сделок или < 30 в корзине', () => {
    const smallCal = fitCalibrationOnIS(
      Array.from({ length: 150 }, () => ({
        rawScore: 72,
        bucketKey: '70-80',
        won: true,
      })),
      'Full'
    );

    const hidden = formatScoreDisplay({
      rawScore: 72,
      bucketKey: '70-80',
      currentMode: 'Full',
      calibration: smallCal,
      randomEntryBaselineWinRate: 0.333,
    });

    expect(hidden.isCalibrated).toBe(false);
    expect(hidden.label).toBe('Скор (не калиброван)');
    expect(hidden.label).not.toContain('Вероятность');
    expect(hidden.secondaryNote).toContain('33.3%');

    const validCal = fitCalibrationOnIS(
      Array.from({ length: 210 }, (_, i) => ({
        rawScore: 72,
        bucketKey: '70-80',
        won: i % 2 === 0,
      })),
      'Full'
    );
    const shown = formatScoreDisplay({
      rawScore: 72,
      bucketKey: '70-80',
      currentMode: 'Full',
      calibration: validCal,
      randomEntryBaselineWinRate: 0.333,
    });
    expect(shown.isCalibrated).toBe(true);
    expect(shown.label).toBe('Вероятность (калибр.)');
  });

  it('A4. Глубокий стакан: полосы ±0.1% и ±0.5% дают разные суммы, а при нехватке глубины -> «нет данных» и вес 0', () => {
    // 1) Узкий стакан (покрывает только ±0.05%) -> обе полосы не покрыты
    const shallow = analyzeDeepOrderbook(
      [{ price: 99.98, qty: 10 }, { price: 99.95, qty: 20 }],
      [{ price: 100.02, qty: 10 }, { price: 100.05, qty: 20 }],
      1
    );
    expect(shallow.band01.covered).toBe(false);
    expect(shallow.band01.statusText).toBe('нет данных');
    expect(shallow.band05.covered).toBe(false);
    expect(shallow.band05.statusText).toBe('нет данных');
    expect(shallow.layerWeight).toBe(0);

    // 2) Глубокий локальный стакан (покрывает ±0.6%) -> суммы ±0.1% и ±0.5% строго различны
    const book = new LocalDiffOrderbook();
    const bids: Array<[number, number]> = [];
    const asks: Array<[number, number]> = [];
    for (let i = 1; i <= 60; i++) {
      bids.push([Number((100 - i * 0.01).toFixed(2)), 5]);
      asks.push([Number((100 + i * 0.01).toFixed(2)), 4]);
    }
    book.applySnapshot(bids, asks, 1000);
    const { bids: lvBids, asks: lvAsks } = book.getLevels();
    const deep = analyzeDeepOrderbook(lvBids, lvAsks, 1);

    expect(deep.band01.covered).toBe(true);
    expect(deep.band05.covered).toBe(true);
    expect(deep.layerWeight).toBe(1);
    expect(deep.band05.bidNotional!).toBeGreaterThan(deep.band01.bidNotional!);
    expect(deep.band05.askNotional!).toBeGreaterThan(deep.band01.askNotional!);
  });

  it('A5. Крупные сделки: порог 99.5-й перцентиль за 24ч и отсутствие искусственного равенства покупок/продаж', () => {
    const trades: RawAggTrade[] = [];
    for (let i = 0; i < 400; i++) {
      // 396 обычных сделок и 4 крупных (топ 1%) — из них 3 покупки (isBuyerMaker=false) и 1 продажа (isBuyerMaker=true)
      const isWhale = i >= 396;
      trades.push({
        id: i + 1,
        price: 50000,
        qty: isWhale ? 10 : 0.1,
        time: 1700000000000 + i * 1000,
        isBuyerMaker: i === 399, // только 1 продажа среди 4 китов
      });
    }

    const report = analyzeWhaleTrades(trades);
    expect(report.thresholdSource).toBe('p99_5_24h');
    expect(report.whaleBuyCount).not.toBe(report.whaleSellCount);
    expect(report.whaleBuyCount).toBe(3);
    expect(report.whaleSellCount).toBe(1);
  });

  it('A6. L/S ratio: нормализация за 30 дней, перекос в верхних/нижних 10%, константа даёт балл 0', () => {
    const constantSeries = Array(30).fill(1.85);
    const constRes = normalizeLongShortRatio(constantSeries, 1.85);
    expect(constRes.isConstantOrInsufficient).toBe(true);
    expect(constRes.signedScore).toBe(0);

    const series30d = Array.from({ length: 30 }, (_, i) => 1.0 + i * 0.05); // 1.00 .. 2.45
    const topExtreme = normalizeLongShortRatio(series30d, 2.45);
    expect(topExtreme.skew).toBe('CROWDED_LONG');
    expect(topExtreme.percentile).toBeGreaterThanOrEqual(90);
    expect(topExtreme.signedScore).toBeLessThan(0);

    const bottomExtreme = normalizeLongShortRatio(series30d, 1.0);
    expect(bottomExtreme.skew).toBe('CROWDED_SHORT');
    expect(bottomExtreme.percentile).toBeLessThanOrEqual(10);
    expect(bottomExtreme.signedScore).toBeGreaterThan(0);
  });

  it('A7. Стоп сценариев: единое правило structuralExtremum ± k*ATR даёт разные дистанции для сценариев 2 и 3', () => {
    const scenarios = buildThreeScenarios({
      direction: 'LONG',
      atr: 385.2,
      entries: [64000, 63600, 63100],
      structuralExtrema: [63700, 63200, 62400],
      targets: [64900, 65000, 65200],
    });

    expect(scenarios[1].stopDistance).not.toBe(scenarios[2].stopDistance);
    expect(scenarios[1].stopLoss).toBeCloseTo(63200 - 0.75 * 385.2, 4);
    expect(scenarios[2].stopLoss).toBeCloseTo(62400 - 1.0 * 385.2, 4);
  });
});

describe('Этап 2.7 — Часть B (Тест предсказательной силы B1–B9)', () => {
  it('B1. Строгий запрет lookahead: изменение будущих баров > t не меняет скор на баре t', () => {
    const candlesA = makeSyntheticCandles(120, true);
    const candlesB = candlesA.map((c, idx) =>
      idx > 50 ? { ...c, close: c.close * 2.5, high: c.high * 2.5 } : c
    );

    const scoresA = computeBarScoresNoLookahead(candlesA, 'Full');
    const scoresB = computeBarScoresNoLookahead(candlesB, 'Full');

    const bar50A = scoresA.find((s) => s.barIndex === 50)!;
    const bar50B = scoresB.find((s) => s.barIndex === 50)!;
    expect(bar50A).toEqual(bar50B);
  });

  it('B3–B4. Block Bootstrap CI, Block Permutation Test и поправка Benjamini–Hochberg', () => {
    const xs = Array.from({ length: 180 }, (_, i) => Math.sin(i / 5) * 80);
    const ys = xs.map((x, i) => x * 0.02 + Math.cos(i / 3) * 0.5);

    const ci = blockBootstrapIC(xs, ys, 16, 100, 7);
    expect(ci.ciLow).toBeLessThan(ci.ciHigh);

    const perm = blockPermutationTest(xs, ys, 16, 100, 7);
    expect(perm.pValue).toBeGreaterThan(0);
    expect(perm.pValue).toBeLessThanOrEqual(1);

    const bh = applyBenjaminiHochberg([
      { id: '1', pValueRaw: 0.004 },
      { id: '2', pValueRaw: 0.03 },
      { id: '3', pValueRaw: 0.45 },
    ]);
    expect(bh[0].qValueBH).toBeCloseTo(0.012, 5);
    expect(bh[0].isSignificantBH).toBe(true);
    expect(bh[2].isSignificantBH).toBe(false);
  });

  it('B6–B9. Режим Full фильтруется по архиву data.binance.vision, удерживает 2-мес. холдаут и формирует вердикт', () => {
    const candles = makeSyntheticCandles(2400, true); // 100 дней H1 -> ~40 дней до 2-мес холдаута
    const cov = detectVisionCoverage(candles);
    expect(cov.hasFullData).toBe(true);
    expect(cov.coveredBars).toBe(2400);

    const report = evaluateSymbolPredictivePower({
      symbol: 'BTCUSDT',
      timeframe: '1h',
      candles,
      mode: 'Full',
      horizons: [4, 16, 48],
      holdoutMonths: 2,
      variantsTestedCount: 3,
      bootstrapIterations: 80,
      permutations: 80,
    });

    expect(report.holdoutGuard.holdoutTouched).toBe(false);
    expect(report.holdoutGuard.variantsTestedCount).toBe(3);
    expect(report.metrics.length).toBeGreaterThan(0);

    const cost = computeCostInRReport([0.004, 0.01, 0.02], 0.0013);
    expect(cost.shareAbove015R).toBeCloseTo(1 / 3, 4);

    const notConfirmed = determineEdgeVerdict({
      oosSampleCount: 400,
      minAdjustedQ: 0.28,
      oosNetExpectancyR: -0.04,
      oosWinRate: 0.48,
      randomEntryWinRate: 0.5,
    });
    expect(notConfirmed.status).toBe('NOT_CONFIRMED');
    expect(notConfirmed.badgeText).toBe('Преимущество не подтверждено');
  });
});
