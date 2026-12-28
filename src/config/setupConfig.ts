import { Timeframe } from '@/types/setup';

export const STOP_ATR_BUFFER_K = 0.5;
export const MIN_STOP_ATR_MULT = 1.0;

// Binance USDⓈ-M, обычный пользователь: taker 0.05% (0.045% при оплате комиссий в BNB).
// Берём консервативное значение без скидки. Меняется ТОЛЬКО здесь.
export const TAKER_FEE_RATE = 0.0005; // 0.05% на вход и 0.05% на выход
export const SLIPPAGE_RATE = 0.0002;  // 0.02% проскальзывание на сторону

// Единая оценка издержек круга (вход + выход) в долях цены: 2 × (комиссия + проскальзывание) = 0.14%
export const ROUND_TRIP_COST_PCT = 2 * (TAKER_FEE_RATE + SLIPPAGE_RATE);

// Окно свечей, на котором считаются индикаторы. ОДИНАКОВО в live, бэктесте и теневом воркере,
// иначе EMA/RSI/ATR (рекурсивные) дают разные значения из-за разного прогрева.
export const TARGET_WINDOW_CANDLES = 600;
export const HTF_WINDOW_CANDLES = 700; // для EMA200 нужно >= 600 свечей прогрева

export const MAX_SCORED_RR = 3.0;
export const NARROW_STOP_RR_WARNING = 4.0;

export const RANGE_LOOKBACK_CANDLES: Record<Timeframe, number> = {
  M5: 60,
  M15: 60,
  M30: 50,
  H1: 50,
  H4: 45,
  D1: 40,
};

export const FUNDING_NEUTRAL_THRESHOLD_PCT = 0.03;
export const DEFAULT_CHART_VISIBLE_CANDLES = 150;

export const MODEL_LIQUIDATION_LEVERAGES = [25, 50, 100] as const;
export const ORDERBOOK_ROLLING_WINDOW_MS = 30_000;
export const WHALE_MEDIAN_MULTIPLIER = 5;
