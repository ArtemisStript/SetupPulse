import { RANGE_LOOKBACK_CANDLES } from '@/config/setupConfig';
import { Candle, Timeframe } from '@/types/setup';

export interface RangeInfo {
  lookbackN: number;
  high: number;
  low: number;
  span: number;
  positionRatio: number;
  positionPct: number;
  zoneLabel: 'Дёшево' | 'Баланс' | 'Дорого' | 'нет данных';
}

export function getRange(
  candles: Candle[],
  tf: Timeframe,
  livePrice?: number
): RangeInfo {
  const lookbackN = RANGE_LOOKBACK_CANDLES[tf] ?? 50;
  if (!candles || candles.length === 0) {
    return {
      lookbackN,
      high: 0,
      low: 0,
      span: 0,
      positionRatio: 0.5,
      positionPct: 50,
      zoneLabel: 'нет данных',
    };
  }

  const slice = candles.slice(-lookbackN);
  const price = livePrice ?? slice[slice.length - 1].close;
  const high = Math.max(...slice.map((c) => c.high), price);
  const low = Math.min(...slice.map((c) => c.low), price);
  const span = Math.max(high - low, 1e-9);
  const positionRatio = Math.max(0, Math.min(1, (price - low) / span));
  const positionPct = Math.round(positionRatio * 100);

  let zoneLabel: RangeInfo['zoneLabel'] = 'Баланс';
  if (positionPct < 40) zoneLabel = 'Дёшево';
  else if (positionPct > 60) zoneLabel = 'Дорого';

  return {
    lookbackN,
    high,
    low,
    span,
    positionRatio,
    positionPct,
    zoneLabel,
  };
}
