import { NextRequest, NextResponse } from 'next/server';
import { extractCsvFromZipBuffer } from '@/lib/zip';
import fs from 'node:fs';
import path from 'node:path';
import { RULES_VERSION } from '@/config/rulesVersion';
import { runWalkForwardBacktest } from '@/engine/backtest';
import { TIMEFRAME_CONFIG } from '@/lib/ticker';
import { TARGET_WINDOW_CANDLES } from '@/config/setupConfig';
import {
  BacktestMode,
  Candle,
  FundingHistoryPoint,
  OiHistoryPoint,
  Timeframe,
} from '@/types/setup';

const FAPI_BASE = 'https://fapi.binance.com';
const VISION_BASE = 'https://data.binance.vision/data/futures/um/daily/metrics';

async function fetchPaginatedKlines(
  symbol: string,
  interval: string,
  startMs: number,
  endMs: number
): Promise<Candle[]> {
  const map = new Map<number, Candle>();
  let cursor = startMs;

  while (cursor < endMs) {
    const url = `${FAPI_BASE}/fapi/v1/klines?symbol=${symbol}&interval=${interval}&startTime=${cursor}&endTime=${endMs}&limit=1500`;
    const res = await fetch(url, { cache: 'no-store' });
    if (!res.ok) break;
    const raw = (await res.json()) as unknown[][];
    if (!Array.isArray(raw) || raw.length === 0) break;

    for (const item of raw) {
      const t = Math.floor(Number(item[0]) / 1000);
      map.set(t, {
        time: t,
        open: Number(item[1]),
        high: Number(item[2]),
        low: Number(item[3]),
        close: Number(item[4]),
        volume: Number(item[5]),
        takerBuyVolume: item[9] !== undefined ? Number(item[9]) : undefined,
      });
    }

    const lastOpenMs = Number(raw[raw.length - 1][0]);
    if (lastOpenMs <= cursor) break;
    cursor = lastOpenMs + 1;
    if (raw.length < 1500) break;
  }

  return Array.from(map.values()).sort((a, b) => a.time - b.time);
}

async function fetchPaginatedFunding(
  symbol: string,
  startMs: number,
  endMs: number
): Promise<FundingHistoryPoint[]> {
  const map = new Map<number, FundingHistoryPoint>();
  let cursor = startMs;

  while (cursor < endMs) {
    const url = `${FAPI_BASE}/fapi/v1/fundingRate?symbol=${symbol}&startTime=${cursor}&endTime=${endMs}&limit=1000`;
    const res = await fetch(url, { cache: 'no-store' });
    if (!res.ok) break;
    const raw = (await res.json()) as Array<{ fundingTime: number; fundingRate: string }>;
    if (!Array.isArray(raw) || raw.length === 0) break;

    for (const item of raw) {
      const sec = Math.floor(Number(item.fundingTime) / 1000);
      const rate = Number(item.fundingRate);
      if (sec > 0 && Number.isFinite(rate)) {
        map.set(sec, { time: sec, rate });
      }
    }

    const lastMs = Number(raw[raw.length - 1].fundingTime);
    if (lastMs <= cursor) break;
    cursor = lastMs + 1;
    if (raw.length < 1000) break;
  }

  return Array.from(map.values()).sort((a, b) => a.time - b.time);
}

async function fetchVisionMetricsHistory(
  symbol: string,
  startMs: number,
  endMs: number
): Promise<{ points: OiHistoryPoint[]; fromVision: boolean }> {
  const dates: string[] = [];
  const dayMs = 86_400_000;
  for (let t = startMs; t <= endMs - dayMs; t += dayMs) {
    const d = new Date(t);
    const yyyy = d.getUTCFullYear();
    const mm = String(d.getUTCMonth() + 1).padStart(2, '0');
    const dd = String(d.getUTCDate()).padStart(2, '0');
    dates.push(`${yyyy}-${mm}-${dd}`);
  }

  const pointsMap = new Map<number, OiHistoryPoint>();
  const CONCURRENCY = 16;

  for (let i = 0; i < dates.length; i += CONCURRENCY) {
    const batch = dates.slice(i, i + CONCURRENCY);
    await Promise.all(
      batch.map(async (dateStr) => {
        const url = `${VISION_BASE}/${symbol}/${symbol}-metrics-${dateStr}.zip`;
        try {
          const res = await fetch(url, { cache: 'force-cache' });
          if (!res.ok) return;
          const arrBuf = await res.arrayBuffer();
          const csv = extractCsvFromZipBuffer(Buffer.from(arrBuf));
          if (!csv) return;

          const lines = csv.trim().split('\n');
          for (let l = 1; l < lines.length; l++) {
            const cols = lines[l].split(',');
            if (cols.length < 7) continue;
            const tsSec = Math.floor(Date.parse(cols[0].trim() + 'Z') / 1000);
            const oi = Number(cols[2]);
            const lsRatio = Number(cols[6]);
            if (Number.isFinite(tsSec) && tsSec > 0 && Number.isFinite(oi) && oi > 0) {
              pointsMap.set(tsSec, {
                time: tsSec,
                sumOpenInterest: oi,
                longShortRatio: Number.isFinite(lsRatio) && lsRatio > 0 ? lsRatio : null,
              });
            }
          }
        } catch {}
      })
    );
  }

  if (pointsMap.size >= 10) {
    return {
      points: Array.from(pointsMap.values()).sort((a, b) => a.time - b.time),
      fromVision: true,
    };
  }

  // Fallback: REST API отдаёт только ~30 дней
  try {
    const [oiRes, lsRes] = await Promise.all([
      fetch(`${FAPI_BASE}/futures/data/openInterestHist?symbol=${symbol}&period=1h&limit=500`, {
        cache: 'no-store',
      }),
      fetch(
        `${FAPI_BASE}/futures/data/globalLongShortAccountRatio?symbol=${symbol}&period=1h&limit=500`,
        { cache: 'no-store' }
      ),
    ]);
    if (oiRes.ok) {
      const oiData = (await oiRes.json()) as Array<{
        timestamp: number;
        sumOpenInterest: string;
      }>;
      const lsMap = new Map<number, number>();
      if (lsRes.ok) {
        const lsData = (await lsRes.json()) as Array<{
          timestamp: number;
          longShortRatio: string;
        }>;
        for (const item of lsData) {
          lsMap.set(Math.floor(Number(item.timestamp) / 1000), Number(item.longShortRatio));
        }
      }
      for (const item of oiData) {
        const sec = Math.floor(Number(item.timestamp) / 1000);
        const oi = Number(item.sumOpenInterest);
        if (sec > 0 && Number.isFinite(oi) && oi > 0) {
          pointsMap.set(sec, {
            time: sec,
            sumOpenInterest: oi,
            longShortRatio: lsMap.get(sec) ?? null,
          });
        }
      }
    }
  } catch {}

  return {
    points: Array.from(pointsMap.values()).sort((a, b) => a.time - b.time),
    fromVision: false,
  };
}

export async function GET(req: NextRequest) {
  const { searchParams } = new URL(req.url);
  const symbol = (searchParams.get('symbol') || 'BTCUSDT')
    .toUpperCase()
    .replace(/[^A-Z0-9]/g, '');
  const tfParam = (searchParams.get('timeframe') || 'H1').toUpperCase() as Timeframe;
  const timeframe: Timeframe = TIMEFRAME_CONFIG[tfParam] ? tfParam : 'H1';
  const modeParam = searchParams.get('mode');
  const mode: BacktestMode = modeParam === 'full' ? 'full' : 'price_only';
  const months = Math.min(12, Math.max(3, Number(searchParams.get('months') || '12')));

  const finalize = searchParams.get('finalizeHoldout') === '1';
  const adminToken = process.env.SHADOW_ADMIN_TOKEN;
  if (finalize && process.env.SETUPPULSE_PUBLIC_DEPLOY === '1' &&
      (!adminToken || req.headers.get('x-admin-token') !== adminToken)) {
    return NextResponse.json({ error: 'Финальная оценка доступна только администратору' }, { status: 403 });
  }

  const endMs = Date.now();
  const startMs = endMs - months * 30 * 86_400_000;
  const targetInterval = TIMEFRAME_CONFIG[timeframe].binanceInterval;

  const [targetCandles, h1Candles, h4Candles, d1Candles, fundingHistory, metricsRes] =
    await Promise.all([
      // + прогрев: окно индикаторов live (600 свечей) до начала оцениваемого периода
      fetchPaginatedKlines(symbol, targetInterval, startMs - TARGET_WINDOW_CANDLES * TIMEFRAME_CONFIG[timeframe].durationMs, endMs),
      targetInterval === '1h'
        ? Promise.resolve(null)
        : fetchPaginatedKlines(symbol, '1h', startMs - 30 * 86_400_000, endMs),
      // EMA200 по старшим ТФ требует >= 600 свечей прогрева: H4 — 130 дней, D1 — 700 дней
      fetchPaginatedKlines(symbol, '4h', startMs - 130 * 86_400_000, endMs),
      fetchPaginatedKlines(symbol, '1d', startMs - 700 * 86_400_000, endMs),
      fetchPaginatedFunding(symbol, startMs, endMs),
      mode === 'full'
        ? fetchVisionMetricsHistory(symbol, startMs, endMs)
        : Promise.resolve({ points: [], fromVision: false }),
    ]);

  if (targetCandles.length < 150) {
    return NextResponse.json(
      { error: `Недостаточно исторических свечей для ${symbol} (${timeframe})` },
      { status: 404 }
    );
  }

  // ФИНАЛЬНАЯ оценка отложенной выборки (?finalizeHoldout=1): разрешена ОДИН раз на связку
  // монета/ТФ/режим/версия правил. Повторный запуск после правок кода обязан менять RULES_VERSION —
  // иначе холдаут превращается в обычную обучающую выборку («степени свободы исследователя»).
  const lockPath = path.join(process.cwd(), 'data', 'holdout-lock.json');
  const lockKey = `${symbol}|${timeframe}|${mode}|${RULES_VERSION}`;
  let lockMap: Record<string, { evaluatedAt: string }> = {};
  if (finalize) {
    try {
      lockMap = JSON.parse(fs.readFileSync(lockPath, 'utf-8')) as typeof lockMap;
    } catch {
      lockMap = {};
    }
    if (lockMap[lockKey]) {
      return NextResponse.json(
        {
          error: `Холдаут для ${symbol} ${timeframe} (${mode}) уже оценён на версии правил ${RULES_VERSION} (${lockMap[lockKey].evaluatedAt}). ` +
            'Повторная оценка запрещена: измените правила и обновите RULES_VERSION, но тогда холдаут считается использованным.',
        },
        { status: 409 }
      );
    }
  }

  const report = runWalkForwardBacktest({
    symbol,
    timeframe,
    mode,
    months,
    evaluateHoldout: finalize,
    targetCandles,
    h1Candles: targetInterval === '1h' ? targetCandles : h1Candles,
    h4Candles,
    d1Candles,
    fundingHistory,
    oiHistory: metricsRes.points,
    hasVisionMetrics: metricsRes.fromVision,
  });

  if (finalize) {
    try {
      fs.mkdirSync(path.dirname(lockPath), { recursive: true });
      lockMap[lockKey] = { evaluatedAt: new Date().toISOString() };
      fs.writeFileSync(lockPath, JSON.stringify(lockMap, null, 2));
    } catch {
      /* запись замка не удалась — отчёт всё равно отдаём, но предупреждаем в логах сервера */
      console.warn('[backtest] не удалось записать holdout-lock.json');
    }
  }

  return NextResponse.json(report);
}

