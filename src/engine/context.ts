import { Candle, MarketContext, Timeframe, TrendDirection } from '@/types/setup';
import { calculateATR, calculateEMA } from './indicators';
import { getRange } from './range';

function detectTrend(candles: Candle[] | null): TrendDirection {
  if (!candles || candles.length < 50) return 'нет данных';
  const closes = candles.map((c) => c.close);
  const idx = closes.length - 1;
  const price = closes[idx];
  const ema20 = calculateEMA(closes, 20)[idx];
  const ema50 = calculateEMA(closes, 50)[idx];

  if (price > ema20 && ema20 > ema50) return 'LONG';
  if (price < ema20 && ema20 < ema50) return 'SHORT';
  return 'FLAT';
}

function getTradingSession(nowUtcMs: number): string {
  const hour = new Date(nowUtcMs).getUTCHours();
  if (hour >= 0 && hour < 7) return 'Азия (00:00–07:00 UTC)';
  if (hour >= 7 && hour < 13) return 'Лондон (07:00–13:00 UTC)';
  if (hour >= 13 && hour < 17) return 'Лондон + Нью-Йорк (13:00–17:00 UTC)';
  if (hour >= 17 && hour < 21) return 'Нью-Йорк (17:00–21:00 UTC)';
  return 'Поздний США / Переход (21:00–00:00 UTC)';
}

export function buildMarketContext(
  targetCandles: Candle[],
  h1Candles: Candle[] | null,
  h4Candles: Candle[] | null,
  d1Candles: Candle[] | null,
  nowUtcMs: number,
  timeframe: Timeframe = 'H1',
  livePrice?: number,
  lastCandleClosed = false
): MarketContext {
  const session = getTradingSession(nowUtcMs);
  const h1Trend = detectTrend(h1Candles);
  const h4Trend = detectTrend(h4Candles);
  const d1Trend = detectTrend(d1Candles);

  const rangeInfo = getRange(targetCandles, timeframe, livePrice);

  let dailyAtrPct: number | null = null;
  if (d1Candles && d1Candles.length >= 15) {
    // ATR по ЗАКРЫТЫМ дням (без текущего недозакрытого), диапазон — текущего дня: «сколько дневного хода уже пройдено»
    const d1AtrArr = calculateATR(d1Candles.slice(0, -1), 14);
    const d1Atr = d1AtrArr[d1AtrArr.length - 1];
    const today = d1Candles[d1Candles.length - 1];
    const todayRange = today.high - today.low;
    if (d1Atr > 0) {
      dailyAtrPct = Math.round((todayRange / d1Atr) * 100);
    }
  }

  let candleVolRatio: number | null = null;
  let candleVolLabel = 'нет данных';
  // Волатильность считается по последней ЗАКРЫТОЙ свече: у формирующейся диапазон занижен по построению
  const volBase = lastCandleClosed ? targetCandles : targetCandles.slice(0, -1);
  if (volBase.length >= 20) {
    const atrArr = calculateATR(volBase, 14);
    const curAtr = atrArr[atrArr.length - 1];
    const last = volBase[volBase.length - 1];
    const curRange = last.high - last.low;
    if (curAtr > 0) {
      candleVolRatio = Number((curRange / curAtr).toFixed(2));
      candleVolLabel =
        candleVolRatio > 1.5
          ? 'Высокая'
          : candleVolRatio < 0.6
            ? 'Низкая'
            : 'Нормальная';
    }
  }

  return {
    session,
    h1Trend,
    h4Trend,
    d1Trend,
    rangeZone: rangeInfo.zoneLabel,
    rangePct: rangeInfo.positionPct,
    dailyAtrPct,
    candleVolRatio,
    candleVolLabel,
    fundingRatePct: null,
    oiChangePct: null,
    longShortRatio: null,
    fundingUpdatedAt: null,
    oiUpdatedAt: null,
    lsUpdatedAt: null,
  };
}
