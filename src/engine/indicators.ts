import { Candle } from '@/types/setup';

export interface SwingPoint {
  index: number;
  confirmedIndex: number;
  time: number;
  price: number;
  type: 'high' | 'low';
}

export function formatPrice(price: number): string {
  if (!Number.isFinite(price)) return '0.00';
  const abs = Math.abs(price);
  if (abs >= 1000) return price.toFixed(2);
  if (abs >= 1) return price.toFixed(3);
  if (abs >= 0.01) return price.toFixed(4);
  return price.toFixed(6);
}

export function calculateEMA(values: number[], period: number): number[] {
  if (values.length === 0) return [];
  const k = 2 / (period + 1);
  const result: number[] = new Array(values.length);
  result[0] = values[0];
  for (let i = 1; i < values.length; i++) {
    result[i] = values[i] * k + result[i - 1] * (1 - k);
  }
  return result;
}

export function calculateRSI(closes: number[], period = 14): number[] {
  const n = closes.length;
  const rsi: number[] = new Array(n).fill(50);
  if (n <= period) return rsi;

  let gainSum = 0;
  let lossSum = 0;
  for (let i = 1; i <= period; i++) {
    const diff = closes[i] - closes[i - 1];
    if (diff >= 0) gainSum += diff;
    else lossSum += Math.abs(diff);
  }

  let avgGain = gainSum / period;
  let avgLoss = lossSum / period;
  rsi[period] = avgLoss === 0 ? 100 : 100 - 100 / (1 + avgGain / avgLoss);

  for (let i = period + 1; i < n; i++) {
    const diff = closes[i] - closes[i - 1];
    const gain = diff > 0 ? diff : 0;
    const loss = diff < 0 ? Math.abs(diff) : 0;
    avgGain = (avgGain * (period - 1) + gain) / period;
    avgLoss = (avgLoss * (period - 1) + loss) / period;
    rsi[i] = avgLoss === 0 ? 100 : 100 - 100 / (1 + avgGain / avgLoss);
  }

  return rsi;
}

export interface MacdPoint {
  macd: number;
  signal: number;
  histogram: number;
}

export function calculateMACD(
  closes: number[],
  fastPeriod = 12,
  slowPeriod = 26,
  signalPeriod = 9
): MacdPoint[] {
  const fast = calculateEMA(closes, fastPeriod);
  const slow = calculateEMA(closes, slowPeriod);
  const macdLine = closes.map((_, i) => fast[i] - slow[i]);
  const signalLine = calculateEMA(macdLine, signalPeriod);

  return closes.map((_, i) => ({
    macd: macdLine[i],
    signal: signalLine[i],
    histogram: macdLine[i] - signalLine[i],
  }));
}

export function calculateATR(candles: Candle[], period = 14): number[] {
  const n = candles.length;
  if (n === 0) return [];
  const tr: number[] = new Array(n);
  tr[0] = candles[0].high - candles[0].low;
  for (let i = 1; i < n; i++) {
    const prevClose = candles[i - 1].close;
    tr[i] = Math.max(
      candles[i].high - candles[i].low,
      Math.abs(candles[i].high - prevClose),
      Math.abs(candles[i].low - prevClose)
    );
  }

  const atr: number[] = new Array(n);
  let sum = 0;
  for (let i = 0; i < n; i++) {
    if (i < period) {
      sum += tr[i];
      atr[i] = sum / (i + 1);
    } else {
      atr[i] = (atr[i - 1] * (period - 1) + tr[i]) / period;
    }
  }
  return atr;
}

export function calculateRollingVWAP(candles: Candle[], lookback = 24): number {
  const slice = candles.slice(-lookback);
  if (slice.length === 0) return 0;
  let pvSum = 0;
  let volSum = 0;
  for (const c of slice) {
    const typical = (c.high + c.low + c.close) / 3;
    pvSum += typical * c.volume;
    volSum += c.volume;
  }
  return volSum > 0 ? pvSum / volSum : slice[slice.length - 1].close;
}

/**
 * Без заглядывания в будущее: фрактальный свинг на баре i подтверждается
 * только после получения rightBars баров справа (confirmedIndex = i + rightBars <= candles.length - 1).
 */
export function findSwingPoints(
  candles: Candle[],
  leftBars = 3,
  rightBars = 3
): SwingPoint[] {
  const swings: SwingPoint[] = [];
  const lastConfirmableIdx = candles.length - 1 - rightBars;
  if (lastConfirmableIdx < leftBars) return swings;

  for (let i = leftBars; i <= lastConfirmableIdx; i++) {
    let isHigh = true;
    let isLow = true;

    for (let j = i - leftBars; j <= i + rightBars; j++) {
      if (j === i) continue;
      if (candles[j].high >= candles[i].high) isHigh = false;
      if (candles[j].low <= candles[i].low) isLow = false;
      if (!isHigh && !isLow) break;
    }

    if (isHigh) {
      swings.push({
        index: i,
        confirmedIndex: i + rightBars,
        time: candles[i].time,
        price: candles[i].high,
        type: 'high',
      });
    }
    if (isLow) {
      swings.push({
        index: i,
        confirmedIndex: i + rightBars,
        time: candles[i].time,
        price: candles[i].low,
        type: 'low',
      });
    }
  }

  return swings;
}
