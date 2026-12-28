import { describe, it, expect, vi, beforeAll, afterAll } from 'vitest';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createIsolatedShadowDb } from '@/server/shadowJournalDb';
import {
  candleScoresToCsv,
  hasCandleScore,
  insertCandleScore,
  listCandleScores,
  listCandleScoresPendingForward,
  updateCandleForward,
  CandleScoreInput,
} from '@/server/shadowCandleScores';

const base: CandleScoreInput = {
  symbol: 'BTCUSDT', timeframe: 'H1', candleCloseTime: 1_700_000_000_000, rulesVersion: 'test',
  open: 100, close: 101, atr: 2, scoreTotal: 0.31, scoreTotalFlow: null, verdict: 'WAIT',
  scoreHtf: 0.5, scoreStructure: -0.1, scoreMomentum: 0.2, scoreFlow: null,
};

describe('журнал по каждой свече: БД', () => {
  it('добавляет запись, дубликат игнорируется, форвард дописывается один раз и не перезаписывается', () => {
    const db = createIsolatedShadowDb(':memory:');
    expect(insertCandleScore(base, db)).toBe(true);
    expect(insertCandleScore({ ...base, scoreTotal: -0.9 }, db)).toBe(false); // тот же ключ — игнор
    expect(hasCandleScore('BTCUSDT', 'H1', base.candleCloseTime, db)).toBe(true);
    const [row] = listCandleScores(db);
    expect(row.scoreTotal).toBe(0.31); // исходная запись не изменилась

    expect(listCandleScoresPendingForward('BTCUSDT', 'H1', db)).toHaveLength(1);
    updateCandleForward(row.id, { fwd4Atr: 0.5, fwd16Atr: null, fwd48Atr: null }, db);
    updateCandleForward(row.id, { fwd4Atr: 9.9, fwd16Atr: 1.2, fwd48Atr: null }, db); // 9.9 не должен перезаписать 0.5
    const [after] = listCandleScores(db);
    expect(after.fwd4Atr).toBe(0.5);
    expect(after.fwd16Atr).toBe(1.2);
    expect(after.fwd48Atr).toBeNull();
  });

  it('CSV содержит нужные для ic_test.py колонки и пустые значения для NaN', () => {
    const db = createIsolatedShadowDb(':memory:');
    insertCandleScore(base, db);
    const csv = candleScoresToCsv(listCandleScores(db));
    const [head, line] = csv.trim().split('\n');
    for (const col of ['time', 'symbol', 'tf', 'close', 'atr', 'score_total']) expect(head.split(',')).toContain(col);
    expect(line.split(',')[7]).toBe(''); // score_total_flow = null → пусто
  });
});

// ---------------------------------------------------------------------------------------------
// Интеграция воркера: замоканный Binance, проверяем запись КАЖДОЙ свечи, догон и отсутствие дублей
// ---------------------------------------------------------------------------------------------
const TF_MS: Record<string, number> = { '15m': 900_000, '1h': 3_600_000, '4h': 14_400_000, '1d': 86_400_000 };

function mockKlines(url: string): unknown[][] {
  const u = new URL(url);
  const interval = u.searchParams.get('interval')!;
  const limit = Number(u.searchParams.get('limit'));
  const symbol = u.searchParams.get('symbol')!;
  const step = TF_MS[interval];
  const now = Date.now();
  const lastOpen = Math.floor(now / step) * step; // формирующаяся свеча
  let seed = symbol.length * 7919 + step;
  const rnd = () => { seed = (seed * 1664525 + 1013904223) >>> 0; return seed / 4294967296; };
  const rows: unknown[][] = [];
  let price = 100;
  const opens: number[] = [];
  for (let i = limit - 1; i >= 0; i--) opens.push(lastOpen - i * step);
  for (const openMs of opens) {
    const open = price;
    const close = price * (1 + (rnd() - 0.5) * 0.01);
    const high = Math.max(open, close) * 1.002;
    const low = Math.min(open, close) * 0.998;
    rows.push([openMs, String(open), String(high), String(low), String(close), '1000', openMs + step - 1, '0', 10, String(400 + rnd() * 400), '0', '0']);
    price = close;
  }
  return rows;
}

describe('воркер теневого журнала: запись каждой свечи', () => {
  let tmp: string;
  const cwdSpy = vi.spyOn(process, 'cwd');

  beforeAll(() => {
    tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'shadow-'));
    cwdSpy.mockReturnValue(tmp);
    vi.stubGlobal('fetch', async (url: string) => ({ ok: true, status: 200, json: async () => mockKlines(String(url)) }));
  });
  afterAll(() => {
    vi.unstubAllGlobals();
    cwdSpy.mockRestore();
  });

  it('пишет скоры по ВСЕМ закрытым свечам (не только ЛОНГ/ШОРТ), без дублей, с дозаписью форварда', async () => {
    const { runShadowWorkerTick, getShadowWorkerStatus } = await import('@/server/shadowWorker');
    const { getShadowDb } = await import('@/server/shadowJournalDb');

    await runShadowWorkerTick();
    expect(getShadowWorkerStatus().lastError).toBeNull();

    const db = getShadowDb();
    const rows = listCandleScores(db);
    // 6 монет × 3 ТФ × 48 свечей догона
    expect(rows.length).toBe(6 * 3 * 48);
    // вердикты WAIT тоже записаны — это и есть отличие от старого журнала (только сигналы)
    expect(rows.filter((r) => r.verdict === 'WAIT').length).toBeGreaterThan(rows.length * 0.5);
    // знаковый скор в допустимых пределах, слои заполнены
    for (const r of rows.slice(0, 50)) {
      expect(Math.abs(r.scoreTotal)).toBeLessThanOrEqual(1);
      expect(r.atr).toBeGreaterThan(0);
    }
    // форвардная доходность: на коротком горизонте у старых свечей заполнена, на 48 баров — ещё нет
    expect(rows.some((r) => r.fwd4Atr !== null)).toBe(true);
    expect(rows.every((r) => r.fwd48Atr === null)).toBe(true);

    // повторный тик не создаёт дублей
    await runShadowWorkerTick();
    expect(listCandleScores(db).length).toBe(rows.length);
  }, 120_000);
});
