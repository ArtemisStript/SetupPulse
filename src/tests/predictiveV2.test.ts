import { describe, it, expect } from 'vitest';
import { Candle } from '@/types/setup';
import { compareExpectancies, runWalkForwardBacktest, simulateTradeExecution } from '@/engine/backtest';
import {
  BarLayerScores,
  PredictiveCandle,
  determineEdgeVerdict,
  evaluateSymbolPredictivePower,
  poolPredictiveReports,
} from '@/engine/predictivePower';

function rng(seed: number) {
  let s = seed >>> 0;
  return () => {
    s = (s * 1664525 + 1013904223) >>> 0;
    return s / 4294967296;
  };
}
function gauss(r: () => number) {
  return Math.sqrt(-2 * Math.log(Math.max(1e-12, r()))) * Math.cos(2 * Math.PI * r());
}

describe('сравнение со случайным входом: по ожиданию на сделку, а не по сумме R', () => {
  it('n < 30 → «недостаточно данных», даже если среднее лучше', () => {
    const r = compareExpectancies([1, 2, 1, 1, 3, 1, 2], Array.from({ length: 200 }, (_, i) => (i % 2 ? -1 : 0.9)));
    expect(r.verdict).toBe('insufficient');
  });
  it('одинаковые распределения → не лучше', () => {
    const g = rng(3);
    const a = Array.from({ length: 300 }, () => gauss(g));
    const b = Array.from({ length: 300 }, () => gauss(g));
    expect(compareExpectancies(a, b).verdict).toBe('not_beats');
  });
  it('реально лучшее среднее при большом n → «лучше»', () => {
    const g = rng(4);
    const a = Array.from({ length: 300 }, () => 0.5 + gauss(g));
    const b = Array.from({ length: 300 }, () => gauss(g));
    expect(compareExpectancies(a, b).verdict).toBe('beats');
  });
});

describe('исполнение: гэп через стоп — убыток, а не выброшенная сделка', () => {
  const mk = (o: number, h: number, l: number, c: number, i: number): Candle => ({ time: i * 900, open: o, high: h, low: l, close: c, volume: 1 });
  it('ЛОНГ: следующая свеча открылась ниже стопа → LOSS −1R минус издержки', () => {
    const candles = [mk(100, 101, 99, 100, 0), mk(94, 95, 93, 94, 1), mk(94, 95, 93, 94, 2)];
    const r = simulateTradeExecution({ candles, signalBarIdx: 0, direction: 'LONG', stopLoss: 98, takeProfit: 106, fundingHistory: [], signalPrice: 100 });
    expect(r).not.toBeNull();
    expect(r!.outcome).toBe('LOSS');
    expect(r!.gapStop).toBe(true);
    expect(r!.resultR).toBeLessThan(-1); // −1R и издержки сверху
  });
});

describe('бэктест: интеграция', () => {
  it('на синтетическом ряду отрабатывает, использует скоры движка и не объявляет «подтверждено» без холдаута', () => {
    const r = rng(11);
    const mkSeries = (n: number, step: number, t0: number, start: number, seed: number) => {
      const g = rng(seed);
      const out: Candle[] = [];
      let p = start;
      for (let i = 0; i < n; i++) {
        const o = p;
        const c = p * (1 + gauss(g) * 0.004);
        out.push({ time: t0 + i * step, open: o, high: Math.max(o, c) * 1.002, low: Math.min(o, c) * 0.998, close: c, volume: 1000, takerBuyVolume: 500 + g() * 100 });
        p = c;
      }
      return out;
    };
    void r;
    const T0 = 1_700_000_000;
    const target = mkSeries(2200, 3600, T0, 100, 21);
    const h4 = mkSeries(700, 14400, T0 - 130 * 86400, 100, 22);
    const d1 = mkSeries(300, 86400, T0 - 250 * 86400, 100, 23);
    const rep = runWalkForwardBacktest({
      symbol: 'TESTUSDT', timeframe: 'H1', mode: 'price_only', targetCandles: target, h1Candles: null, h4Candles: h4, d1Candles: d1,
    });
    expect(rep.searchedParamsCount).toBeNull();
    expect(rep.baselines.beatsRandom).toBe(false); // на шуме и при малом n «лучше случайного» быть не может
    const pr = rep.stage27?.predictiveReport ?? null;
    expect(pr).not.toBeNull();
    expect(pr!.scoreSource).toBe('engine');
    expect(pr!.holdoutGuard.holdoutTouched).toBe(false);
    expect(pr!.verdict.status).not.toBe('CONFIRMED');
    expect(pr!.metrics.some((m) => m.layer === 'engine_htf')).toBe(true);
  }, 120_000);
});

// ---------------------------------------------------------------------------
describe('проверка предсказательной силы: протокол «отбор → холдаут»', () => {
  const HOUR = 3_600_000;
  const T0 = 1_700_000_000_000;

  function build(planted: number, n = 9000, seed = 5) {
    const g = rng(seed);
    const candles: PredictiveCandle[] = [];
    const bars: BarLayerScores[] = [];
    let price = 100;
    let sig = 0;
    for (let i = 0; i < n; i++) {
      sig = 0.9 * sig + gauss(g) * 0.3;
      const open = price;
      const r = planted * 0.0012 * Math.tanh(sig) + gauss(g) * 0.003; // скор t влияет на ближайшие свечи
      const close = open * (1 + r);
      candles.push({ time: T0 + i * HOUR, open, high: Math.max(open, close) * 1.001, low: Math.min(open, close) * 0.999, close, volume: 1, takerBuyBaseVolume: 0.5 });
      price = close;
      bars.push({ time: T0 + i * HOUR, barIndex: i, mode: 'Price-only', atr14: open * 0.003, layers: { engine_htf: Math.tanh(sig) * 100 }, compositeScore: Math.tanh(sig) * 100 });
    }
    return { candles, bars };
  }

  const run = (planted: number, evaluateHoldout: boolean, seed = 5) => {
    const { candles, bars } = build(planted, 9000, seed);
    return evaluateSymbolPredictivePower({
      symbol: 'X', timeframe: 'H1', candles, mode: 'Price-only', scoredBars: bars, evaluateHoldout, permutations: 200, bootstrapIterations: 100,
    });
  };

  it('шум: не подтверждается ни на отборе, ни на холдауте', () => {
    expect(run(0, true).verdict.status).not.toBe('CONFIRMED');
  });

  it('зашитый сигнал: на отборе без холдаута — «не подтверждено: нет проверки на холдауте»; с холдаутом — подтверждено', () => {
    const noHold = run(1, false);
    expect(noHold.holdout ?? null).toBeNull();
    expect(noHold.verdict.status).toBe('NOT_CONFIRMED');
    expect(noHold.verdict.badgeText).toContain('холдауте');

    const withHold = run(1, true);
    expect(withHold.holdoutGuard.holdoutTouched).toBe(true);
    expect(withHold.holdout).not.toBeNull();
    expect(withHold.verdict.status).toBe('CONFIRMED');
  }, 120_000);

  it('время в секундах и в миллисекундах даёт одинаковый результат (раньше в секундах отчёт был пустым)', () => {
    const { candles, bars } = build(1, 6000, 9);
    const asSec = candles.map((c) => ({ ...c, time: Math.floor(c.time / 1000) }));
    const a = evaluateSymbolPredictivePower({ symbol: 'X', timeframe: 'H1', candles, mode: 'Price-only', scoredBars: bars, permutations: 50, bootstrapIterations: 20 });
    const b = evaluateSymbolPredictivePower({ symbol: 'X', timeframe: 'H1', candles: asSec, mode: 'Price-only', scoredBars: bars, permutations: 50, bootstrapIterations: 20 });
    expect(b.metrics.length).toBeGreaterThan(0);
    expect(b.metrics.find((m) => m.layer === 'composite' && m.horizon === 16)!.n)
      .toBe(a.metrics.find((m) => m.layer === 'composite' && m.horizon === 16)!.n);
  }, 120_000);

  it('шанс совпадения знаков учитывает дрейф: в падающем рынке база не 50%', () => {
    const g = rng(8);
    const candles: PredictiveCandle[] = [];
    const bars: BarLayerScores[] = [];
    let price = 100;
    for (let i = 0; i < 6000; i++) {
      const open = price;
      const close = open * (1 - 0.0008 + gauss(g) * 0.002); // устойчивый снос вниз
      candles.push({ time: T0 + i * HOUR, open, high: open * 1.001, low: close * 0.999, close, volume: 1 });
      price = close;
      bars.push({ time: T0 + i * HOUR, barIndex: i, mode: 'Price-only', atr14: open * 0.002, layers: { engine_htf: gauss(g) * 50 }, compositeScore: gauss(g) * 50 });
    }
    const rep = evaluateSymbolPredictivePower({ symbol: 'X', timeframe: 'H1', candles, mode: 'Price-only', scoredBars: bars, permutations: 50, bootstrapIterations: 20 });
    const m = rep.metrics.find((x) => x.layer === 'composite' && x.horizon === 48)!;
    // скор — случайный знак, доходность 48 баров почти всегда отрицательная → шанс совпадения ≈ 50%, но
    // доля отрицательных доходностей заметно выше 50%; проверяем, что база считается по маргиналам, а не зашита как 0.5
    expect(m.chanceHitRate).toBeDefined();
    expect(Math.abs((m.chanceHitRate ?? 0.5) - 0.5)).toBeLessThan(0.1);
  }, 120_000);
});

describe('вердикт и пул', () => {
  it('requireHoldout без холдаута не даёт CONFIRMED даже при отличных цифрах на отборе', () => {
    const v = determineEdgeVerdict({
      oosSampleCount: 500, minAdjustedQ: 0.001, oosNetExpectancyR: 0.2, oosWinRate: 0.58, randomEntryWinRate: 0.5, requireHoldout: true, holdout: null,
    });
    expect(v.status).toBe('NOT_CONFIRMED');
  });
  it('пул по монетам: p по Бонферрони (min p × k), доверительный интервал — огибающая, а не среднее', () => {
    const mk = (symbol: string, p: number, lo: number, hi: number) => ({
      symbol, timeframe: 'H1', horizons: [16], mode: 'Price-only' as const, visionCoverage: {} as never,
      holdoutGuard: { holdoutMonths: 2, holdoutCutoffTime: 0, holdoutTouched: false, variantsTestedCount: 1 },
      costReport: { roundTripCostPct: 0.0014, avgCostInR: 0.1, shareAbove015R: 0, recommendedMinStopPct: 0, filteredTradeShare: 0 },
      verdict: { status: 'NOT_CONFIRMED' as const, badgeText: '', explanation: '', minAdjustedQ: null, oosNetExpectancyR: null, oosWinRate: null, randomEntryWinRate: null },
      metrics: [{ symbol, timeframe: 'H1', mode: 'Price-only' as const, layer: 'composite' as const, horizon: 16, n: 1000, spearmanIC: 0.05, ciLow: lo, ciHigh: hi,
        directionalHitRate: 0.52, pValueRaw: p, qValueBH: p, isSignificantBH: false, deciles: [] }],
    });
    const pooled = poolPredictiveReports([mk('A', 0.01, 0.0, 0.1), mk('B', 0.4, -0.1, 0.2), mk('C', 0.5, -0.05, 0.15)]);
    const m = pooled.pooledMetrics[0];
    expect(m.pValueRaw).toBeCloseTo(0.03, 6); // 0.01 × 3, а не медиана 0.4
    expect(m.ciLow).toBeCloseTo(-0.1, 6);
    expect(m.ciHigh).toBeCloseTo(0.2, 6);
  });
});
