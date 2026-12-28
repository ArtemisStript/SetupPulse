import { describe, it, expect } from 'vitest';
import { Candle, MarketBundle } from '@/types/setup';
import { evaluateSetup } from '@/engine/evaluator';
import { signedMacdScore, signedRsiScore } from '@/engine/layers';

/** Детерминированный псевдошум, чтобы тесты были воспроизводимы. */
function rng(seed: number) {
  let s = seed >>> 0;
  return () => {
    s = (s * 1664525 + 1013904223) >>> 0;
    return s / 4294967296;
  };
}

function series(count: number, start: number, drift: number, stepSec: number, t0: number, seed = 7): Candle[] {
  const r = rng(seed);
  const out: Candle[] = [];
  let price = start;
  for (let i = 0; i < count; i++) {
    const wave = Math.sin(i * 0.35) * start * 0.004;
    const noise = (r() - 0.5) * start * 0.003;
    const open = price;
    const close = price + drift * start + wave * 0.2 + noise;
    const high = Math.max(open, close) + start * 0.0015;
    const low = Math.min(open, close) - start * 0.0015;
    out.push({ time: t0 + i * stepSec, open, high, low, close, volume: 1000, takerBuyVolume: 500 });
    price = close;
  }
  return out;
}

function mirror(candles: Candle[], pivot: number): Candle[] {
  return candles.map((c) => ({
    ...c,
    open: 2 * pivot - c.open,
    close: 2 * pivot - c.close,
    high: 2 * pivot - c.low,
    low: 2 * pivot - c.high,
  }));
}

const T0 = 1_700_000_000;
function bundleFor(drift: number, seed = 7, lastCandleClosed = true): MarketBundle {
  const target = series(700, 100, drift, 3600, T0, seed);
  const lastClose = target[target.length - 1].close;
  const h4 = series(300, 100, drift * 4, 14400, T0 - 300 * 14400 + 700 * 3600 - 4 * 3600, seed + 1);
  const d1 = series(300, 100, drift * 24, 86400, T0 - 300 * 86400 + 700 * 3600 - 86400, seed + 2);
  return {
    symbol: 'TESTUSDT', timeframe: 'H1', targetCandles: target, h1Candles: target, h4Candles: h4, d1Candles: d1,
    priceChange24hPct: 0, livePrice: lastClose, lastCandleClosed, wsConnected: true, evaluationMode: 'price_only',
  };
}

describe('2.11: знаковые функции моментума симметричны и непрерывны', () => {
  it('RSI: нечётность s(50+x) = −s(50−x) и отсутствие скачков', () => {
    for (let x = 0; x <= 50; x += 0.5) {
      expect(signedRsiScore(50 + x)).toBeCloseTo(-signedRsiScore(50 - x), 10);
    }
    let prev = signedRsiScore(0);
    for (let rsi = 0.5; rsi <= 100; rsi += 0.5) {
      const cur = signedRsiScore(rsi);
      expect(Math.abs(cur - prev)).toBeLessThan(0.06); // нет разрывов (раньше RSI 67→69 прыгал на 1.15)
      prev = cur;
    }
  });
  it('RSI: монотонно растёт до зоны истощения (50…75) и гаснет на экстремумах', () => {
    expect(signedRsiScore(60)).toBeGreaterThan(signedRsiScore(55));
    expect(signedRsiScore(75)).toBeGreaterThanOrEqual(signedRsiScore(65));
    expect(Math.abs(signedRsiScore(90))).toBeLessThan(Math.abs(signedRsiScore(75)));
  });
  it('MACD: симметрия и «слабые» смешанные состояния не подтверждают выбранное направление', () => {
    for (const [h, p] of [[1, 0.5], [1, 2], [-1, -2], [-1, -0.5], [0.3, 0.3]] as const) {
      expect(signedMacdScore(h, p)).toBeCloseTo(-signedMacdScore(-h, -p), 10);
    }
    // гистограмма > 0, но слабеет: положительный (бычий), но заметно слабее полного подтверждения
    expect(signedMacdScore(1, 2)).toBeGreaterThan(0);
    expect(signedMacdScore(1, 2)).toBeLessThan(0.5);
  });
});

describe('2.11: оценка не зависит от выбранного направления (зеркальная симметрия)', () => {
  it('рост и зеркальное падение дают зеркальные вероятности лонг/шорт', () => {
    const up = bundleFor(0.0012);
    const pivot = up.targetCandles[0].open;
    const down: MarketBundle = {
      ...up,
      targetCandles: mirror(up.targetCandles, pivot),
      h1Candles: mirror(up.targetCandles, pivot),
      h4Candles: mirror(up.h4Candles!, pivot),
      d1Candles: mirror(up.d1Candles!, pivot),
      livePrice: 2 * pivot - up.livePrice!,
    };
    const a = evaluateSetup(up, (T0 + 700 * 3600) * 1000);
    const b = evaluateSetup(down, (T0 + 700 * 3600) * 1000);
    // Допуск 6 п.п.: структура/зона/ATR не строго симметричны, но систематического перекоса в лонг быть не должно
    expect(Math.abs(a.longProb - b.shortProb)).toBeLessThanOrEqual(6);
    expect(Math.abs(a.shortProb - b.longProb)).toBeLessThanOrEqual(6);
  });
  it('нет системного перекоса в лонг: для 40 случайных серий (long−short) оригинала и зеркала взаимно гасятся', () => {
    let worst = 0;
    let sum = 0;
    const n = 40;
    for (let seed = 1; seed <= n; seed++) {
      const o = bundleFor(0, seed * 13);
      const pivot = o.targetCandles[0].open;
      const m: MarketBundle = {
        ...o,
        targetCandles: mirror(o.targetCandles, pivot),
        h1Candles: mirror(o.targetCandles, pivot),
        h4Candles: mirror(o.h4Candles!, pivot),
        d1Candles: mirror(o.d1Candles!, pivot),
        livePrice: 2 * pivot - o.livePrice!,
      };
      const a = evaluateSetup(o, (T0 + 700 * 3600) * 1000);
      const b = evaluateSetup(m, (T0 + 700 * 3600) * 1000);
      const pairSum = a.longProb - a.shortProb + (b.longProb - b.shortProb);
      worst = Math.max(worst, Math.abs(pairSum));
      sum += pairSum;
    }
    expect(worst).toBeLessThanOrEqual(5); // единичные расхождения из-за тай-брейков при поиске свингов

    expect(Math.abs(sum / n)).toBeLessThan(1);
  });
});

describe('2.11: вердикт считается только по закрытым свечам (live == бэктест)', () => {
  it('формирующаяся свеча не влияет на скор и вердикт', () => {
    const closed = bundleFor(0.001, 11, true);
    const base = evaluateSetup(closed, (T0 + 700 * 3600) * 1000);

    // добавляем «формирующуюся» свечу с экстремальными значениями — вердикт не должен измениться
    const last = closed.targetCandles[closed.targetCandles.length - 1];
    const forming: Candle = {
      time: last.time + 3600, open: last.close, high: last.close * 1.05, low: last.close * 0.9,
      close: last.close * 0.93, volume: 10, takerBuyVolume: 1,
    };
    const live: MarketBundle = {
      ...closed,
      targetCandles: [...closed.targetCandles, forming],
      lastCandleClosed: false,
      livePrice: forming.close,
    };
    const ev = evaluateSetup(live, (T0 + 701 * 3600) * 1000 - 1000);
    expect(ev.longProb).toBe(base.longProb);
    expect(ev.shortProb).toBe(base.shortProb);
    expect(ev.verdict).toBe(base.verdict);
    // а вот уровни входа считаются от живой цены
    expect(ev.levels?.entry).toBeCloseTo(forming.close, 6);
  });
});
