import { ORDERBOOK_ROLLING_WINDOW_MS } from '@/config/setupConfig';
import {
  buildOrderFlowSnapshot,
  computeDepthBands,
  getOrderFlowWindowBounds,
} from '@/engine/orderflow';
import {
  Candle,
  DepthBandSample,
  LiquidationEvent,
  MarketBundle,
  OrderFlowSnapshot,
  Timeframe,
  TradeSample,
} from '@/types/setup';
import { TIMEFRAME_CONFIG } from './ticker';

export async function fetchMarketBundle(
  symbol: string,
  timeframe: Timeframe
): Promise<MarketBundle> {
  const res = await fetch(
    `/api/market?symbol=${encodeURIComponent(symbol)}&timeframe=${timeframe}`,
    { cache: 'no-store' }
  );
  const data = await res.json();
  if (!res.ok) {
    throw new Error(data?.error || 'Ошибка загрузки данных Binance Futures');
  }
  return data as MarketBundle;
}

export interface StreamCallbacks {
  onStatusChange: (connected: boolean) => void;
  onTickerPrice: (lastPrice: number, priceChangePct?: number) => void;
  onCandleUpdate: (candle: Candle, isClosed: boolean) => void;
  onOrderFlowUpdate: (flow: OrderFlowSnapshot) => void;
  onLiquidation: (liq: LiquidationEvent) => void;
}

export function subscribeFuturesStream(
  symbol: string,
  timeframe: Timeframe,
  callbacks: StreamCallbacks,
  initialOrderFlow?: OrderFlowSnapshot | null,
  getTargetCandles?: () => Candle[]
): () => void {
  const lower = symbol.toLowerCase();
  const interval = TIMEFRAME_CONFIG[timeframe].binanceInterval;
  const streams = [
    `${lower}@ticker`,
    `${lower}@kline_${interval}`,
    `${lower}@depth20@500ms`,
    `${lower}@aggTrade`,
    `${lower}@forceOrder`,
  ].join('/');

  const wsUrl = `wss://fstream.binance.com/stream?streams=${streams}`;

  let ws: WebSocket | null = null;
  let closedManually = false;
  let reconnectTimer: ReturnType<typeof setTimeout> | null = null;

  let depthSamples: DepthBandSample[] = [...(initialOrderFlow?.depthHistory30s ?? [])];
  let tradeBuffer: TradeSample[] = [...(initialOrderFlow?.recentTrades ?? [])];

  const emitFlow = () => {
    const nowMs = Date.now();
    const candles = getTargetCandles ? getTargetCandles() : [];
    const { windowStartMs } = getOrderFlowWindowBounds(timeframe, candles, nowMs);

    depthSamples = depthSamples.filter(
      (d) => nowMs - d.timestampMs <= ORDERBOOK_ROLLING_WINDOW_MS
    );
    tradeBuffer = tradeBuffer.filter((t) => t.timeMs >= windowStartMs);

    const snapshot = buildOrderFlowSnapshot({
      depthSamples,
      trades: tradeBuffer,
      timeframe,
      targetCandles: candles,
      nowMs,
      bookConfirmedByBacktest: initialOrderFlow?.bookConfirmedByBacktest ?? false,
    });
    callbacks.onOrderFlowUpdate(snapshot);
  };

  const connect = () => {
    if (closedManually) return;
    try {
      ws = new WebSocket(wsUrl);
    } catch {
      callbacks.onStatusChange(false);
      reconnectTimer = setTimeout(connect, 3000);
      return;
    }

    ws.onopen = () => {
      callbacks.onStatusChange(true);
    };

    ws.onmessage = (event) => {
      try {
        const msg = JSON.parse(event.data as string);
        const stream: string = msg?.stream || '';
        const d = msg?.data;
        if (!d) return;

        if (stream.endsWith('@ticker')) {
          const lastPrice = Number(d.c);
          const pct = d.P !== undefined ? Number(d.P) : undefined;
          if (Number.isFinite(lastPrice) && lastPrice > 0) {
            callbacks.onTickerPrice(lastPrice, pct);
          }
        } else if (stream.includes('@kline_')) {
          const k = d.k;
          if (k) {
            callbacks.onCandleUpdate(
              {
                time: Math.floor(Number(k.t) / 1000),
                open: Number(k.o),
                high: Number(k.h),
                low: Number(k.l),
                close: Number(k.c),
                volume: Number(k.v),
                // V = taker buy base asset volume (то же поле, что klines[9] в REST и в бэктесте)
                takerBuyVolume: Number(k.V),
              },
              Boolean(k.x)
            );
          }
        } else if (stream.includes('@depth20')) {
          const bids = d.b || d.bids;
          const asks = d.a || d.asks;
          if (Array.isArray(bids) && Array.isArray(asks)) {
            depthSamples.push(computeDepthBands(bids, asks, Date.now()));
            emitFlow();
          }
        } else if (stream.endsWith('@aggTrade')) {
          const price = Number(d.p);
          const qty = Number(d.q);
          const timeMs = Number(d.T || Date.now());
          if (Number.isFinite(price) && Number.isFinite(qty) && qty > 0) {
            tradeBuffer.push({
              timeMs,
              price,
              qty,
              isBuyerMaker: Boolean(d.m),
            });
            emitFlow();
          }
        } else if (stream.endsWith('@forceOrder')) {
          const o = d.o;
          if (o) {
            const price = Number(o.ap || o.p);
            const qty = Number(o.q);
            const side = o.S === 'BUY' ? 'BUY' : 'SELL';
            if (Number.isFinite(price) && Number.isFinite(qty)) {
              callbacks.onLiquidation({
                time: Math.floor(Number(o.T || Date.now()) / 1000),
                side,
                price,
                usdValue: price * qty,
              });
            }
          }
        }
      } catch {}
    };

    ws.onclose = () => {
      callbacks.onStatusChange(false);
      if (!closedManually) {
        reconnectTimer = setTimeout(connect, 2500);
      }
    };

    ws.onerror = () => {
      ws?.close();
    };
  };

  connect();

  return () => {
    closedManually = true;
    if (reconnectTimer) clearTimeout(reconnectTimer);
    ws?.close();
  };
}
