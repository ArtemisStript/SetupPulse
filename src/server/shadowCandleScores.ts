/**
 * Теневой журнал ПО КАЖДОЙ закрытой свече (не только по сигналам ЛОНГ/ШОРТ).
 * Для каждой свечи сохраняются знаковый скор движка и скоры слоёв; позже дописывается форвардная
 * доходность в единицах ATR (вход по open следующей свечи) на горизонтах 4/16/48 баров.
 * Из этих данных считается IC / децили (scripts/ic_test.py): тысячи наблюдений вместо ~15 сигналов в год.
 * Записи только добавляются; единственное изменение — дозапись форвардной доходности.
 */
import { SqliteDatabaseLike } from './shadowJournalDb';

const initialized = new WeakSet<object>();

export function ensureCandleScoresSchema(db: SqliteDatabaseLike): void {
  if (initialized.has(db)) return;
  db.exec(`
    CREATE TABLE IF NOT EXISTS shadow_candle_scores (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      symbol TEXT NOT NULL,
      timeframe TEXT NOT NULL,
      candle_close_time INTEGER NOT NULL,   -- мс, время закрытия сигнальной свечи
      created_at INTEGER NOT NULL,
      rules_version TEXT NOT NULL,
      open REAL NOT NULL,
      close REAL NOT NULL,
      atr REAL NOT NULL,
      score_total REAL NOT NULL,            -- Price-only, −1…+1
      score_total_flow REAL,                -- Price+Flow (CVD из klines), −1…+1
      verdict TEXT NOT NULL,
      score_htf REAL,
      score_structure REAL,
      score_momentum REAL,
      score_flow REAL,
      fwd4_atr REAL,
      fwd16_atr REAL,
      fwd48_atr REAL,
      UNIQUE(symbol, timeframe, candle_close_time)
    );
    CREATE INDEX IF NOT EXISTS idx_candle_scores_lookup
      ON shadow_candle_scores(symbol, timeframe, candle_close_time);
  `);
  initialized.add(db);
}

export interface CandleScoreInput {
  symbol: string;
  timeframe: string;
  candleCloseTime: number;
  rulesVersion: string;
  open: number;
  close: number;
  atr: number;
  scoreTotal: number;
  scoreTotalFlow: number | null;
  verdict: 'LONG' | 'SHORT' | 'WAIT';
  scoreHtf: number | null;
  scoreStructure: number | null;
  scoreMomentum: number | null;
  scoreFlow: number | null;
}

export interface CandleScoreRow extends CandleScoreInput {
  id: number;
  createdAt: number;
  fwd4Atr: number | null;
  fwd16Atr: number | null;
  fwd48Atr: number | null;
}

export const FORWARD_HORIZONS = [4, 16, 48] as const;

/** Добавляет запись; дубликат (symbol, tf, время закрытия) игнорируется. Возвращает true, если запись новая. */
export function insertCandleScore(input: CandleScoreInput, db: SqliteDatabaseLike, nowMs = Date.now()): boolean {
  ensureCandleScoresSchema(db);
  const res = db
    .prepare(
      `INSERT OR IGNORE INTO shadow_candle_scores
        (symbol, timeframe, candle_close_time, created_at, rules_version, open, close, atr,
         score_total, score_total_flow, verdict, score_htf, score_structure, score_momentum, score_flow)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
    )
    .run(
      input.symbol, input.timeframe, input.candleCloseTime, nowMs, input.rulesVersion,
      input.open, input.close, input.atr, input.scoreTotal, input.scoreTotalFlow, input.verdict,
      input.scoreHtf, input.scoreStructure, input.scoreMomentum, input.scoreFlow
    );
  return Number(res.changes ?? 0) > 0;
}

export function hasCandleScore(symbol: string, timeframe: string, candleCloseTime: number, db: SqliteDatabaseLike): boolean {
  ensureCandleScoresSchema(db);
  return Boolean(
    db
      .prepare('SELECT 1 AS x FROM shadow_candle_scores WHERE symbol = ? AND timeframe = ? AND candle_close_time = ?')
      .get(symbol, timeframe, candleCloseTime)
  );
}

function rowToScore(r: Record<string, unknown>): CandleScoreRow {
  const num = (v: unknown): number | null => (v === null || v === undefined ? null : Number(v));
  return {
    id: Number(r.id),
    createdAt: Number(r.created_at),
    symbol: String(r.symbol),
    timeframe: String(r.timeframe),
    candleCloseTime: Number(r.candle_close_time),
    rulesVersion: String(r.rules_version),
    open: Number(r.open),
    close: Number(r.close),
    atr: Number(r.atr),
    scoreTotal: Number(r.score_total),
    scoreTotalFlow: num(r.score_total_flow),
    verdict: String(r.verdict) as CandleScoreRow['verdict'],
    scoreHtf: num(r.score_htf),
    scoreStructure: num(r.score_structure),
    scoreMomentum: num(r.score_momentum),
    scoreFlow: num(r.score_flow),
    fwd4Atr: num(r.fwd4_atr),
    fwd16Atr: num(r.fwd16_atr),
    fwd48Atr: num(r.fwd48_atr),
  };
}

export function listCandleScores(
  db: SqliteDatabaseLike,
  filter: { symbol?: string; timeframe?: string } = {}
): CandleScoreRow[] {
  ensureCandleScoresSchema(db);
  const where: string[] = [];
  const params: unknown[] = [];
  if (filter.symbol && filter.symbol !== 'ALL') { where.push('symbol = ?'); params.push(filter.symbol); }
  if (filter.timeframe && filter.timeframe !== 'ALL') { where.push('timeframe = ?'); params.push(filter.timeframe); }
  const sql = `SELECT * FROM shadow_candle_scores ${where.length ? 'WHERE ' + where.join(' AND ') : ''} ORDER BY symbol, timeframe, candle_close_time`;
  return db.prepare(sql).all(...params).map(rowToScore);
}

/** Записи, у которых хотя бы одна форвардная доходность ещё не дописана. */
export function listCandleScoresPendingForward(symbol: string, timeframe: string, db: SqliteDatabaseLike): CandleScoreRow[] {
  ensureCandleScoresSchema(db);
  return db
    .prepare(
      `SELECT * FROM shadow_candle_scores
       WHERE symbol = ? AND timeframe = ? AND (fwd4_atr IS NULL OR fwd16_atr IS NULL OR fwd48_atr IS NULL)
       ORDER BY candle_close_time`
    )
    .all(symbol, timeframe)
    .map(rowToScore);
}

/** Дозапись форвардной доходности. Уже заполненные значения не перезаписываются (журнал неизменяем). */
export function updateCandleForward(
  id: number,
  patch: { fwd4Atr?: number | null; fwd16Atr?: number | null; fwd48Atr?: number | null },
  db: SqliteDatabaseLike
): void {
  ensureCandleScoresSchema(db);
  db.prepare(
    `UPDATE shadow_candle_scores SET
       fwd4_atr = COALESCE(fwd4_atr, ?),
       fwd16_atr = COALESCE(fwd16_atr, ?),
       fwd48_atr = COALESCE(fwd48_atr, ?)
     WHERE id = ?`
  ).run(patch.fwd4Atr ?? null, patch.fwd16Atr ?? null, patch.fwd48Atr ?? null, id);
}

/**
 * CSV для scripts/ic_test.py. Одна строка = одна закрытая свеча.
 * horizon: какую форвардную доходность выгружать как справочную колонку (сам скрипт считает её по close/open).
 */
export function candleScoresToCsv(rows: CandleScoreRow[]): string {
  const header = [
    'time', 'symbol', 'tf', 'open', 'close', 'atr',
    'score_total', 'score_total_flow', 'score_htf', 'score_structure', 'score_momentum', 'score_flow',
    'verdict', 'fwd4_atr', 'fwd16_atr', 'fwd48_atr', 'rules_version',
  ];
  const f = (v: number | null) => (v === null || v === undefined || Number.isNaN(v) ? '' : String(v));
  const lines = rows.map((r) =>
    [
      new Date(r.candleCloseTime).toISOString(), r.symbol, r.timeframe, r.open, r.close, r.atr,
      r.scoreTotal, f(r.scoreTotalFlow), f(r.scoreHtf), f(r.scoreStructure), f(r.scoreMomentum), f(r.scoreFlow),
      r.verdict, f(r.fwd4Atr), f(r.fwd16Atr), f(r.fwd48Atr), r.rulesVersion,
    ].join(',')
  );
  return [header.join(','), ...lines].join('\n') + '\n';
}
