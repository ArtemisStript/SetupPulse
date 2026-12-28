import { NextRequest, NextResponse } from 'next/server';
import {
  buildOrderFlowSnapshot,
  computeDepthBands,
} from '@/engine/orderflow';
import { TIMEFRAME_CONFIG } from '@/lib/ticker';
import { HTF_WINDOW_CANDLES, TARGET_WINDOW_CANDLES } from '@/config/setupConfig';
import {
  Candle,
  DerivativesSnapshot,
  OiHistoryPoint,
  Timeframe,
  TradeSample,
} from '@/types/setup';

const FAPI_BASE = 'https://fapi.binance.com';

interface CacheEntry<T> {
  expiresAt: number;
  fetchedAt: number;
  data: T;
}

const memoryCache = new Map<string, CacheEntry<unknown>>();

function getCached<T>(key: string): CacheEntry<T> | null {
  const hit = memoryCache.get(key);
  if (!hit) return null;
  if (Date.now() > hit.expiresAt) {
    memoryCache.delete(key);
    return null;
  }
  return hit as CacheEntry<T>;
}

async function fetchJsonWithCache<T>(
  url: string,
  ttlMs: number
): Promise<{ data: T | null; fetchedAt: number | null }> {
  const cached = getCached<T>(url);
  if (cached !== null) {
    return { data: cached.data, fetchedAt: cached.fetchedAt };
  }

  try {
    const res = await fetch(url, { cache: 'no-store' });
    if (!res.ok) return { data: null, fetchedAt: null };
    const json = (await res.json()) as T;
    const now = Date.now();
    memoryCache.set(url, { data: json, fetchedAt: now, expiresAt: now + ttlMs });
    return { data: json, fetchedAt: now };
  } catch {
    return { data: null, fetchedAt: null };
  }
}

function parseKlines(raw: unknown[][] | null): Candle[] | null {
  if (!Array.isArray(raw) || raw.length === 0) return null;
  return raw.map((item) => ({
    time: Math.floor(Number(item[0]) / 1000),
    open: Number(item[1]),
    high: Number(item[2]),
    low: Number(item[3]),
    close: Number(item[4]),
    volume: Number(item[5]),
    // klines[9] = taker buy base asset volume. Нужен для CVD/Taker Buy-Sell: тот же источник, что в бэктесте.
    takerBuyVolume: Number(item[9]),
  }));
}

function mapTfToFuturesPeriod(tf: Timeframe): string {
  const allowed: Record<Timeframe, string> = {
    M5: '5m',
    M15: '15m',
    M30: '30m',
    H1: '1h',
    H4: '4h',
    D1: '1d',
  };
  return allowed[tf] ?? '1h';
}

export async function GET(req: NextRequest) {
  const { searchParams } = new URL(req.url);
  const symbol = (searchParams.get('symbol') || 'BTCUSDT').toUpperCase().replace(/[^A-Z0-9]/g, '');
  const tfParam = (searchParams.get('timeframe') || 'H1').toUpperCase() as Timeframe;
  const timeframe: Timeframe = TIMEFRAME_CONFIG[tfParam] ? tfParam : 'H1';

  const targetInterval = TIMEFRAME_CONFIG[timeframe].binanceInterval;
  const futuresPeriod = mapTfToFuturesPeriod(timeframe);
  const intervals = Array.from(new Set([targetInterval, '1h', '4h', '1d']));

  // Одинаковые окна в live, бэктесте и теневом воркере (иначе EMA/RSI/ATR прогреваются по-разному):
  // целевой ТФ — 600 закрытых свечей + формирующаяся; H4/D1 — 700 (EMA200 требует >= 600 свечей прогрева).
  const limitFor = (intv: string): number => {
    const need: Record<string, number> = { '1h': 120, '4h': HTF_WINDOW_CANDLES, '1d': HTF_WINDOW_CANDLES };
    need[targetInterval] = Math.max(need[targetInterval] ?? 0, TARGET_WINDOW_CANDLES + 1);
    return need[intv] ?? 250;
  };

  const [
    klineRawArr,
    ticker24,
    premiumIdx,
    fundingInfoRes,
    oiHist,
    lsRatioArr,
    depth100,
    aggTrades,
  ] = await Promise.all([
    Promise.all(
      intervals.map((intv) =>
        fetchJsonWithCache<unknown[][]>(
          `${FAPI_BASE}/fapi/v1/klines?symbol=${symbol}&interval=${intv}&limit=${limitFor(intv)}`,
          25_000
        )
      )
    ),
    fetchJsonWithCache<{ lastPrice?: string; priceChangePercent?: string }>(
      `${FAPI_BASE}/fapi/v1/ticker/24hr?symbol=${symbol}`,
      8_000
    ),
    fetchJsonWithCache<{ lastFundingRate?: string; markPrice?: string }>(
      `${FAPI_BASE}/fapi/v1/premiumIndex?symbol=${symbol}`,
      15_000
    ),
    fetchJsonWithCache<Array<{ symbol: string; fundingIntervalHours?: number }>>(
      `${FAPI_BASE}/fapi/v1/fundingInfo`,
      3_600_000
    ),
    fetchJsonWithCache<
      Array<{ sumOpenInterest?: string; timestamp?: number }>
    >(
      `${FAPI_BASE}/futures/data/openInterestHist?symbol=${symbol}&period=${futuresPeriod}&limit=30`,
      30_000
    ),
    // 5-минутный ряд (как архивные метрики в бэктесте), 500 точек ≈ 41 час истории для нормализации.
    // Раньше брался дневной ряд (30 точек), который в live почти не менялся в течение суток.
    fetchJsonWithCache<Array<{ longShortRatio?: string }>>(
      `${FAPI_BASE}/futures/data/globalLongShortAccountRatio?symbol=${symbol}&period=5m&limit=500`,
      30_000
    ),
    fetchJsonWithCache<{ bids?: [string, string][]; asks?: [string, string][] }>(
      `${FAPI_BASE}/fapi/v1/depth?symbol=${symbol}&limit=1000`,
      5_000
    ),
    fetchJsonWithCache<Array<{ p: string; q: string; m: boolean; T: number }>>(
      `${FAPI_BASE}/fapi/v1/aggTrades?symbol=${symbol}&limit=1000`,
      6_000
    ),
  ]);

  const klinesMap: Record<string, Candle[] | null> = {};
  intervals.forEach((intv, i) => {
    klinesMap[intv] = parseKlines(klineRawArr[i].data);
  });

  const targetCandles = klinesMap[targetInterval];
  if (!targetCandles || targetCandles.length < 30) {
    return NextResponse.json(
      { error: `Контракт ${symbol} PERP не найден или недостаточно свечей на Binance Futures` },
      { status: 404 }
    );
  }

  const fundingRate =
    premiumIdx.data?.lastFundingRate !== undefined
      ? Number(premiumIdx.data.lastFundingRate)
      : null;

  const symbolFundingInfo = Array.isArray(fundingInfoRes.data)
    ? fundingInfoRes.data.find((f) => f.symbol === symbol)
    : undefined;
  const fundingIntervalHours = symbolFundingInfo?.fundingIntervalHours ?? 8;

  let openInterest: number | null = null;
  let oiChangePct: number | null = null;
  const oiHistory: OiHistoryPoint[] = [];

  if (Array.isArray(oiHist.data) && oiHist.data.length >= 2) {
    for (const item of oiHist.data) {
      const oiVal = Number(item.sumOpenInterest);
      const tsSec = Math.floor(Number(item.timestamp || 0) / 1000);
      if (Number.isFinite(oiVal) && oiVal > 0 && tsSec > 0) {
        oiHistory.push({ time: tsSec, sumOpenInterest: oiVal });
      }
    }
    const latestOi = Number(oiHist.data[oiHist.data.length - 1]?.sumOpenInterest);
    const prevOi = Number(oiHist.data[Math.max(0, oiHist.data.length - 4)]?.sumOpenInterest);
    if (Number.isFinite(latestOi) && latestOi > 0) {
      openInterest = latestOi;
      if (Number.isFinite(prevOi) && prevOi > 0) {
        oiChangePct = Number((((latestOi - prevOi) / prevOi) * 100).toFixed(2));
      }
    }
  }

  let longShortRatio: number | null = null;
  const lsHistory30d: number[] = [];
  if (Array.isArray(lsRatioArr.data) && lsRatioArr.data.length > 0) {
    for (const item of lsRatioArr.data) {
      const v = Number(item?.longShortRatio);
      if (Number.isFinite(v) && v > 0) lsHistory30d.push(v);
    }
    if (lsHistory30d.length > 0) {
      longShortRatio = Number(lsHistory30d[lsHistory30d.length - 1].toFixed(3));
    }
  }

  const derivatives: DerivativesSnapshot = {
    fundingRate: fundingRate !== null && Number.isFinite(fundingRate) ? fundingRate : null,
    fundingIntervalHours,
    openInterest,
    oiChangePct,
    longShortRatio,
    longLiquidationUsd15m: 0,
    shortLiquidationUsd15m: 0,
    liquidationEventsCount: 0,
    fundingUpdatedAt: premiumIdx.fetchedAt,
    oiUpdatedAt: oiHist.fetchedAt,
    lsUpdatedAt: lsRatioArr.fetchedAt,
    liqUpdatedAt: null,
  };

  const nowMs = Date.now();
  const depthSamples =
    depth100.data?.bids && depth100.data?.asks
      ? [computeDepthBands(depth100.data.bids, depth100.data.asks, depth100.fetchedAt ?? nowMs)]
      : [];

  const trades: TradeSample[] = Array.isArray(aggTrades.data)
    ? aggTrades.data.map((t) => ({
        timeMs: Number(t.T),
        price: Number(t.p),
        qty: Number(t.q),
        isBuyerMaker: Boolean(t.m),
      }))
    : [];

  const orderFlow = buildOrderFlowSnapshot({
    depthSamples,
    trades,
    timeframe,
    targetCandles,
    nowMs,
    bookConfirmedByBacktest: false,
  });

  const livePrice =
    Number(ticker24.data?.lastPrice) || targetCandles[targetCandles.length - 1].close;
  const priceChange24hPct = Number(ticker24.data?.priceChangePercent) || 0;

  return NextResponse.json({
    symbol,
    timeframe,
    targetCandles,
    h1Candles: klinesMap['1h'] ?? null,
    h4Candles: klinesMap['4h'] ?? null,
    d1Candles: klinesMap['1d'] ?? null,
    priceChange24hPct,
    livePrice,
    lastCandleClosed: false,
    oiHistory,
    derivatives,
    lsHistory30d,
    rawOrderbookBids: depth100.data?.bids ?? null,
    rawOrderbookAsks: depth100.data?.asks ?? null,
    rawAggTrades: Array.isArray(aggTrades.data)
      ? aggTrades.data.slice(-500).map((t) => ({
          price: Number(t.p),
          qty: Number(t.q),
          isBuyerMaker: Boolean(t.m),
          timestampMs: Number(t.T),
        }))
      : null,
    orderFlow,
  });
}
