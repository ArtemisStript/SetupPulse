/**
 * Выгрузка скоров движка по каждой закрытой свече для независимой проверки (scripts/ic_test.py).
 *
 *   npm install
 *   npm run export-scores -- --symbols BTCUSDT,ETHUSDT,SOLUSDT --tfs H1,H4 --months 12 --out scores.csv
 *   python scripts/ic_test.py scores.csv --horizons 4 16 48
 *   python scripts/ic_test.py scores.csv --primary score_total_flow     # вариант Price+Flow
 *
 * Скоры считаются ТЕМ ЖЕ движком (evaluateSetup), что даёт вердикты в приложении, по закрытым свечам,
 * с теми же окнами индикаторов, что в live и бэктесте. Деривативы (OI/L-S) здесь не используются:
 * REST отдаёт их только за ~30 дней, поэтому режимы — Price-only и Price+Flow (CVD из klines).
 */
import fs from 'node:fs';
import { buildScoreRows, rowsToCsvLines, SCORE_CSV_HEADER } from '../src/engine/exportScores';
import { HTF_WINDOW_CANDLES, TARGET_WINDOW_CANDLES } from '../src/config/setupConfig';
import { Candle, Timeframe } from '../src/types/setup';

const BASE = process.env.BINANCE_FAPI_BASE || 'https://fapi.binance.com';
const TF_INTERVAL: Record<string, { interval: string; sec: number }> = {
  M5: { interval: '5m', sec: 300 },
  M15: { interval: '15m', sec: 900 },
  M30: { interval: '30m', sec: 1800 },
  H1: { interval: '1h', sec: 3600 },
  H4: { interval: '4h', sec: 14400 },
  D1: { interval: '1d', sec: 86400 },
};

function arg(name: string, def: string): string {
  const i = process.argv.indexOf(`--${name}`);
  return i >= 0 && process.argv[i + 1] ? process.argv[i + 1] : def;
}

async function fetchKlines(symbol: string, interval: string, startMs: number, endMs: number): Promise<Candle[]> {
  const map = new Map<number, Candle>();
  let cursor = startMs;
  while (cursor < endMs) {
    const url = `${BASE}/fapi/v1/klines?symbol=${symbol}&interval=${interval}&startTime=${cursor}&endTime=${endMs}&limit=1500`;
    const res = await fetch(url);
    if (!res.ok) throw new Error(`Binance ${res.status} для ${symbol} ${interval}`);
    const raw = (await res.json()) as unknown[][];
    if (!Array.isArray(raw) || raw.length === 0) break;
    for (const it of raw) {
      const t = Math.floor(Number(it[0]) / 1000);
      map.set(t, {
        time: t, open: Number(it[1]), high: Number(it[2]), low: Number(it[3]), close: Number(it[4]),
        volume: Number(it[5]), takerBuyVolume: it[9] !== undefined ? Number(it[9]) : undefined,
      });
    }
    const lastOpen = Number(raw[raw.length - 1][0]);
    if (lastOpen <= cursor) break;
    cursor = lastOpen + 1;
    if (raw.length < 1500) break;
  }
  return Array.from(map.values()).sort((a, b) => a.time - b.time);
}

async function main() {
  const symbols = arg('symbols', 'BTCUSDT,ETHUSDT,SOLUSDT,XRPUSDT,BNBUSDT').split(',').map((s) => s.trim().toUpperCase());
  const tfs = arg('tfs', 'H1,H4').split(',').map((s) => s.trim().toUpperCase());
  const months = Number(arg('months', '12'));
  const out = arg('out', 'scores.csv');
  const stride = Number(arg('stride', '1'));
  const withFlow = arg('flow', 'true') !== 'false';

  const endMs = Date.now();
  const startMs = endMs - months * 30 * 86_400_000;
  fs.writeFileSync(out, SCORE_CSV_HEADER.join(',') + '\n');

  for (const symbol of symbols) {
    console.log(`\n=== ${symbol}: загрузка старших ТФ`);
    // H4: 130 дней прогрева, D1: 700 дней — чтобы EMA200 была прогрета с первой оценённой свечи
    const [h4, d1] = await Promise.all([
      fetchKlines(symbol, '4h', startMs - 130 * 86_400_000, endMs),
      fetchKlines(symbol, '1d', startMs - 700 * 86_400_000, endMs),
    ]);
    for (const tf of tfs) {
      const cfg = TF_INTERVAL[tf];
      if (!cfg) throw new Error(`Неизвестный ТФ: ${tf}`);
      const warmupMs = TARGET_WINDOW_CANDLES * cfg.sec * 1000;
      const candles = await fetchKlines(symbol, cfg.interval, startMs - warmupMs, endMs);
      // только ЗАКРЫТЫЕ свечи
      const closed = candles.filter((c) => (c.time + cfg.sec) * 1000 <= endMs);
      console.log(`  ${symbol} ${tf}: ${closed.length} закрытых свечей (HTF: H4 ${h4.length}, D1 ${d1.length}; окно HTF ${HTF_WINDOW_CANDLES})`);
      const rows = buildScoreRows({
        symbol, timeframe: tf as Timeframe, candles: closed, h4Candles: h4, d1Candles: d1,
        // оцениваем только после полного прогрева окна live (600 свечей); на коротких рядах — после 25%
        startIndex: closed.length > TARGET_WINDOW_CANDLES + 50 ? TARGET_WINDOW_CANDLES : Math.floor(closed.length * 0.25),
        stride, withFlow,
        onProgress: (d, t) => process.stdout.write(`\r    оценено ${d}/${t}`),
      });
      fs.appendFileSync(out, rowsToCsvLines(rows).join('\n') + '\n');
      console.log(`\r    записано ${rows.length} строк`);
    }
  }
  console.log(`\nГотово: ${out}\nДальше: python scripts/ic_test.py ${out} --horizons 4 16 48`);
}

main().catch((e) => {
  console.error(e);
  process.exit(1);
});
