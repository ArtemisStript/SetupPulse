/**
 * Выгрузка скоров движка по КАЖДОЙ закрытой свече в формат для scripts/ic_test.py.
 * Чистая функция (без сети): данные подаёт скрипт scripts/export-scores.ts или тест.
 */
import { Candle, Timeframe } from '../types/setup';
import { BarScore, MIN_SCORING_WINDOW, scoreBar } from './barScoring';
import { TARGET_WINDOW_CANDLES } from '../config/setupConfig';

export interface ScoreExportRow {
  time: string; // ISO, время закрытия сигнальной свечи
  symbol: string;
  tf: string;
  open: number;
  close: number;
  atr: number;
  score_total: number; // Price-only, −1…+1
  score_total_flow: number | null; // Price+Flow (CVD из klines)
  score_htf: number | null;
  score_structure: number | null;
  score_momentum: number | null;
  score_flow: number | null;
  verdict: string;
}

export interface BuildScoreRowsParams {
  symbol: string;
  timeframe: Timeframe;
  /** Закрытые свечи по возрастанию времени; первые TARGET_WINDOW_CANDLES идут на прогрев и не оцениваются. */
  candles: Candle[];
  h4Candles: Candle[] | null;
  d1Candles: Candle[] | null;
  /** С какого индекса начинать оценку (по умолчанию — после полного прогрева окна live). */
  startIndex?: number;
  /** Оценивать каждую `stride`-ю свечу (по умолчанию 1 — все). */
  stride?: number;
  withFlow?: boolean;
  onProgress?: (done: number, total: number) => void;
}

export function buildScoreRows(p: BuildScoreRowsParams): ScoreExportRow[] {
  const start = Math.max(MIN_SCORING_WINDOW, p.startIndex ?? Math.min(TARGET_WINDOW_CANDLES, Math.floor(p.candles.length * 0.25)));
  const stride = Math.max(1, p.stride ?? 1);
  const withFlow = p.withFlow ?? true;
  const rows: ScoreExportRow[] = [];
  const total = Math.max(0, p.candles.length - start);
  let done = 0;

  for (let k = start; k < p.candles.length; k += stride) {
    const upTo = p.candles.slice(0, k + 1);
    const po: BarScore | null = scoreBar({
      symbol: p.symbol, timeframe: p.timeframe, candles: upTo, h4Candles: p.h4Candles, d1Candles: p.d1Candles, mode: 'price_only',
    });
    if (!po) continue;
    const pf = withFlow
      ? scoreBar({ symbol: p.symbol, timeframe: p.timeframe, candles: upTo, h4Candles: p.h4Candles, d1Candles: p.d1Candles, mode: 'price_flow' })
      : null;
    rows.push({
      time: new Date(po.closeTimeSec * 1000).toISOString(),
      symbol: p.symbol,
      tf: p.timeframe,
      open: po.open,
      close: po.close,
      atr: po.atr,
      score_total: po.scoreTotal,
      score_total_flow: pf ? pf.scoreTotal : null,
      score_htf: po.layers.htf,
      score_structure: po.layers.structure,
      score_momentum: po.layers.momentum,
      score_flow: pf ? pf.layers.flow : null,
      verdict: po.verdict,
    });
    done += stride;
    if (p.onProgress && rows.length % 500 === 0) p.onProgress(Math.min(done, total), total);
  }
  return rows;
}

export const SCORE_CSV_HEADER = [
  'time', 'symbol', 'tf', 'open', 'close', 'atr',
  'score_total', 'score_total_flow', 'score_htf', 'score_structure', 'score_momentum', 'score_flow', 'verdict',
];

export function rowsToCsvLines(rows: ScoreExportRow[]): string[] {
  const f = (v: number | null) => (v === null || Number.isNaN(v) ? '' : String(v));
  return rows.map((r) =>
    [r.time, r.symbol, r.tf, r.open, r.close, r.atr, r.score_total, f(r.score_total_flow),
      f(r.score_htf), f(r.score_structure), f(r.score_momentum), f(r.score_flow), r.verdict].join(',')
  );
}
