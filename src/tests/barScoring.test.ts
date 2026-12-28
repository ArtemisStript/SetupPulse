import { describe, it, expect } from 'vitest';
import { Candle } from '@/types/setup';
import { forwardReturnAtr, scoreBar } from '@/engine/barScoring';

function rng(seed: number) {
  let s = seed >>> 0;
  return () => {
    s = (s * 1664525 + 1013904223) >>> 0;
    return s / 4294967296;
  };
}
function series(count: number, start: number, drift: number, stepSec: number, t0: number, seed: number): Candle[] {
  const r = rng(seed);
  const out: Candle[] = [];
  let price = start;
  for (let i = 0; i < count; i++) {
    const open = price;
    const close = price + drift * start + Math.sin(i * 0.3) * start * 0.001 + (r() - 0.5) * start * 0.004;
    const high = Math.max(open, close) + start * 0.0015;
    const low = Math.min(open, close) - start * 0.0015;
    const volume = 1000;
    out.push({ time: t0 + i * stepSec, open, high, low, close, volume, takerBuyVolume: 400 + r() * 400 });
    price = close;
  }
  return out;
}

const T0 = 1_700_000_000;
const H1 = series(1500, 100, 0.0004, 3600, T0, 5);
const H4 = series(500, 100, 0.0016, 14400, T0, 6);
const D1 = series(250, 100, 0.0096, 86400, T0, 7);

describe('barScoring: скор по каждой свече без заглядывания в будущее', () => {
  const k = 900;
  const base = () =>
    scoreBar({ symbol: 'TESTUSDT', timeframe: 'H1', candles: H1.slice(0, k + 1), h4Candles: H4, d1Candles: D1, mode: 'price_only' })!;

  it('возвращает осмысленный знаковый скор и слои', () => {
    const s = base();
    expect(s).not.toBeNull();
    expect(s.scoreTotal).toBeGreaterThanOrEqual(-1);
    expect(s.scoreTotal).toBeLessThanOrEqual(1);
    expect(s.layers.htf).not.toBeNull();
    expect(s.layers.derivatives).toBeNull(); // Price-only: деривативов и потока нет, нули не подставляются
    expect(s.layers.flow).toBeNull();
    expect(s.atr).toBeGreaterThan(0);
  });

  it('будущие свечи старших ТФ в массиве не влияют на скор (фильтр «закрыто на момент сигнала»)', () => {
    const closeTime = H1[k].time + 3600;
    const h4Closed = H4.filter((c) => c.time + 14400 <= closeTime);
    const d1Closed = D1.filter((c) => c.time + 86400 <= closeTime);
    const withFuture = base();
    const onlyClosed = scoreBar({
      symbol: 'TESTUSDT', timeframe: 'H1', candles: H1.slice(0, k + 1), h4Candles: h4Closed, d1Candles: d1Closed, mode: 'price_only',
    })!;
    expect(withFuture.scoreTotal).toBe(onlyClosed.scoreTotal);
    expect(withFuture.layers).toEqual(onlyClosed.layers);
  });

  it('скор на свече k не меняется, если подменить все свечи ПОСЛЕ k (инвариантность к будущему)', () => {
    const a = base();
    const mutatedTail = H1.map((c, i) => (i > k ? { ...c, open: c.open * 3, high: c.high * 3, low: c.low * 0.2, close: c.close * 0.5 } : c));
    const b = scoreBar({
      symbol: 'TESTUSDT', timeframe: 'H1', candles: mutatedTail.slice(0, k + 1), h4Candles: H4, d1Candles: D1, mode: 'price_only',
    })!;
    expect(b.scoreTotal).toBe(a.scoreTotal);
  });

  it('Price+Flow: слой потока ордеров появляется (taker volume из klines), деривативы остаются null', () => {
    const s = scoreBar({
      symbol: 'TESTUSDT', timeframe: 'H1', candles: H1.slice(0, k + 1), h4Candles: H4, d1Candles: D1, mode: 'price_flow',
    })!;
    expect(s.layers.flow).not.toBeNull();
    expect(s.layers.derivatives).toBeNull();
  });

  it('слишком короткое окно (< 200 свечей) → null, а не мусорный скор', () => {
    expect(scoreBar({ symbol: 'T', timeframe: 'H1', candles: H1.slice(0, 120), h4Candles: H4, d1Candles: D1 })).toBeNull();
  });
});

describe('forwardReturnAtr: вход по open следующей свечи', () => {
  it('считает (close[t+H] − open[t+1]) / ATR и возвращает null без данных на горизонте', () => {
    const c: Candle[] = [0, 1, 2, 3, 4].map((i) => ({ time: i, open: 100 + i, high: 110, low: 90, close: 101 + i, volume: 1 }));
    // idx=0, H=3: entry = open[1] = 101, exit = close[3] = 104 → (104−101)/2 = 1.5
    expect(forwardReturnAtr(c, 0, 2, 3)).toBeCloseTo(1.5, 6);
    expect(forwardReturnAtr(c, 3, 2, 3)).toBeNull();
    expect(forwardReturnAtr(c, 0, 0, 3)).toBeNull();
  });
});
