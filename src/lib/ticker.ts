import { Timeframe } from '@/types/setup';

const ALIAS_MAP: Record<string, string> = {
  биткоин: 'BTCUSDT', биток: 'BTCUSDT', бтс: 'BTCUSDT', btc: 'BTCUSDT',
  эфир: 'ETHUSDT', эфириум: 'ETHUSDT', eth: 'ETHUSDT',
  солана: 'SOLUSDT', сол: 'SOLUSDT', sol: 'SOLUSDT',
  рипл: 'XRPUSDT', xrp: 'XRPUSDT',
  бнб: 'BNBUSDT', бинанс: 'BNBUSDT', bnb: 'BNBUSDT',
  тон: 'TONUSDT', ton: 'TONUSDT',
  доги: 'DOGEUSDT', доге: 'DOGEUSDT', doge: 'DOGEUSDT',
  авакс: 'AVAXUSDT', avax: 'AVAXUSDT',
  ада: 'ADAUSDT', кардано: 'ADAUSDT', ada: 'ADAUSDT',
  линк: 'LINKUSDT', link: 'LINKUSDT',
  суи: 'SUIUSDT', sui: 'SUIUSDT',
  пепе: 'PEPEUSDT', pepe: 'PEPEUSDT',
  арбитрум: 'ARBUSDT', arb: 'ARBUSDT',
  оптимизм: 'OPUSDT', op: 'OPUSDT',
};

export function normalizeTicker(raw: string): string {
  const cleaned = raw.trim().toLowerCase().replace(/[/\-_\s]+/g, '').replace(/[^a-zа-яё0-9]/gi, '');
  if (!cleaned) return '';
  if (ALIAS_MAP[cleaned]) return ALIAS_MAP[cleaned];
  const upper = cleaned.toUpperCase();
  if (upper.endsWith('USDT') || upper.endsWith('USDC') || upper.endsWith('BTC')) return upper;
  return `${upper}USDT`;
}

export const TIMEFRAME_CONFIG: Record<Timeframe, { binanceInterval: string; durationMs: number; label: string }> = {
  M5: { binanceInterval: '5m', durationMs: 5 * 60 * 1000, label: 'M5' },
  M15: { binanceInterval: '15m', durationMs: 15 * 60 * 1000, label: 'M15' },
  M30: { binanceInterval: '30m', durationMs: 30 * 60 * 1000, label: 'M30' },
  H1: { binanceInterval: '1h', durationMs: 60 * 60 * 1000, label: 'H1' },
  H4: { binanceInterval: '4h', durationMs: 4 * 60 * 60 * 1000, label: 'H4' },
  D1: { binanceInterval: '1d', durationMs: 24 * 60 * 60 * 1000, label: 'D1' },
};

export const POPULAR_SYMBOLS = ['BTCUSDT', 'ETHUSDT', 'SOLUSDT', 'XRPUSDT', 'BNBUSDT', 'TONUSDT', 'AVAXUSDT', 'DOGEUSDT'];

export const QUICK_CHIPS = [
  { label: 'BTC', symbol: 'BTCUSDT' },
  { label: 'ETH', symbol: 'ETHUSDT' },
  { label: 'SOL', symbol: 'SOLUSDT' },
  { label: 'XRP', symbol: 'XRPUSDT' },
  { label: 'BNB', symbol: 'BNBUSDT' },
];