import fs from 'node:fs';
import { createRequire } from 'node:module';
import path from 'node:path';
import { EntryScenarioRuleItem, LayerId, SetupDirection, Timeframe } from '../types/setup';

interface SqliteStatementLike {
  run: (...params: unknown[]) => { changes?: number | bigint };
  get: (...params: unknown[]) => Record<string, unknown> | undefined;
  all: (...params: unknown[]) => Record<string, unknown>[];
}

export interface SqliteDatabaseLike {
  exec: (sql: string) => void;
  prepare: (sql: string) => SqliteStatementLike;
  close: () => void;
}

function openNativeSqlite(dbPath: string): SqliteDatabaseLike {
  const req = createRequire(import.meta.url);
  const mod = req('node:' + 'sqlite') as {
    DatabaseSync: new (file: string) => SqliteDatabaseLike;
  };
  return new mod.DatabaseSync(dbPath);
}

export interface ShadowLayerSnapshot {
  id: LayerId;
  title: string;
  available: boolean;
  score: number;
}

export interface ShadowSignalInput {
  symbol: string;
  timeframe: Timeframe;
  candleCloseTime: number;
  direction: SetupDirection;
  regime: string;
  activeMode: 'full' | 'price_only';
  isCalibrated: boolean;
  rawScore: number;
  calibratedProb: number | null;
  entryPrice: number;
  stopLoss: number;
  takeProfit: number;
  netRR: number;
  costShareOfRiskPct: number;
  fundingRate8hPct: number;
  layers: ShadowLayerSnapshot[];
  entryScenarios: EntryScenarioRuleItem[];
}

export interface ShadowSignalRecord extends ShadowSignalInput {
  id: number;
  createdAt: number;
  status: 'OPEN' | 'CLOSED';
  outcome: 'WIN_TP' | 'LOSS_SL' | 'EXPIRED' | null;
  exitPrice: number | null;
  closedAt: number | null;
  barsElapsed: number;
  fundingAccruedPct: number;
  netResultR: number | null;
  exitReason: string | null;
}

export interface ShadowSignalResolutionPatch {
  status: 'OPEN' | 'CLOSED';
  outcome: 'WIN_TP' | 'LOSS_SL' | 'EXPIRED' | null;
  exitPrice: number | null;
  closedAt: number | null;
  barsElapsed: number;
  fundingAccruedPct: number;
  netResultR: number | null;
  exitReason: string | null;
}

export interface ShadowRegimeStat {
  regime: string;
  total: number;
  closed: number;
  wins: number;
  winRatePct: number;
  avgNetR: number;
}

export interface ShadowLayerStat {
  layerId: LayerId;
  title: string;
  samples: number;
  matchedCount: number;
  matchRatePct: number;
}

export interface ShadowForwardStats {
  totalSignals: number;
  openSignals: number;
  closedSignals: number;
  wins: number;
  losses: number;
  expired: number;
  winRatePct: number;
  wilsonLowPct: number;
  wilsonHighPct: number;
  avgNetR: number;
  totalNetR: number;
  profitFactor: number;
  maxDrawdownR: number;
  brierScore: number | null;
  calibratedCount: number;
  byRegime: ShadowRegimeStat[];
  byLayer: ShadowLayerStat[];
}

function initSchema(db: SqliteDatabaseLike): void {
  db.exec(`
    CREATE TABLE IF NOT EXISTS shadow_signals (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      symbol TEXT NOT NULL,
      timeframe TEXT NOT NULL,
      candle_close_time INTEGER NOT NULL,
      created_at INTEGER NOT NULL,
      direction TEXT NOT NULL,
      regime TEXT NOT NULL,
      active_mode TEXT NOT NULL,
      is_calibrated INTEGER NOT NULL,
      raw_score REAL NOT NULL,
      calibrated_prob REAL,
      entry_price REAL NOT NULL,
      stop_loss REAL NOT NULL,
      take_profit REAL NOT NULL,
      net_rr REAL NOT NULL,
      cost_share_pct REAL NOT NULL,
      funding_rate_8h_pct REAL NOT NULL,
      layers_json TEXT NOT NULL,
      scenarios_json TEXT NOT NULL,
      status TEXT NOT NULL DEFAULT 'OPEN',
      outcome TEXT,
      exit_price REAL,
      closed_at INTEGER,
      bars_elapsed INTEGER NOT NULL DEFAULT 0,
      funding_accrued_pct REAL NOT NULL DEFAULT 0,
      net_result_r REAL,
      exit_reason TEXT,
      UNIQUE(symbol, timeframe, candle_close_time)
    );
  `);
}

export function createIsolatedShadowDb(dbPath = ':memory:'): SqliteDatabaseLike {
  const db = openNativeSqlite(dbPath);
  initSchema(db);
  return db;
}

let singletonDb: SqliteDatabaseLike | null = null;

export function getShadowDb(): SqliteDatabaseLike {
  if (!singletonDb) {
    const dataDir = path.join(process.cwd(), 'data');
    fs.mkdirSync(dataDir, { recursive: true });
    const filePath = path.join(dataDir, 'shadow-journal.sqlite');
    singletonDb = createIsolatedShadowDb(filePath);
  }
  return singletonDb;
}

function rowToRecord(row: Record<string, unknown>): ShadowSignalRecord {
  return {
    id: Number(row.id),
    symbol: String(row.symbol),
    timeframe: String(row.timeframe) as Timeframe,
    candleCloseTime: Number(row.candle_close_time),
    createdAt: Number(row.created_at),
    direction: String(row.direction) as SetupDirection,
    regime: String(row.regime),
    activeMode: String(row.active_mode) as 'full' | 'price_only',
    isCalibrated: Number(row.is_calibrated) === 1,
    rawScore: Number(row.raw_score),
    calibratedProb:
      row.calibrated_prob === null || row.calibrated_prob === undefined
        ? null
        : Number(row.calibrated_prob),
    entryPrice: Number(row.entry_price),
    stopLoss: Number(row.stop_loss),
    takeProfit: Number(row.take_profit),
    netRR: Number(row.net_rr),
    costShareOfRiskPct: Number(row.cost_share_pct),
    fundingRate8hPct: Number(row.funding_rate_8h_pct),
    layers: JSON.parse(String(row.layers_json || '[]')) as ShadowLayerSnapshot[],
    entryScenarios: JSON.parse(String(row.scenarios_json || '[]')) as EntryScenarioRuleItem[],
    status: String(row.status) as 'OPEN' | 'CLOSED',
    outcome: (row.outcome ? String(row.outcome) : null) as 'WIN_TP' | 'LOSS_SL' | 'EXPIRED' | null,
    exitPrice:
      row.exit_price === null || row.exit_price === undefined ? null : Number(row.exit_price),
    closedAt:
      row.closed_at === null || row.closed_at === undefined ? null : Number(row.closed_at),
    barsElapsed: Number(row.bars_elapsed ?? 0),
    fundingAccruedPct: Number(row.funding_accrued_pct ?? 0),
    netResultR:
      row.net_result_r === null || row.net_result_r === undefined
        ? null
        : Number(row.net_result_r),
    exitReason: row.exit_reason ? String(row.exit_reason) : null,
  };
}

export function insertShadowSignal(
  input: ShadowSignalInput,
  db: SqliteDatabaseLike = getShadowDb()
): { inserted: boolean; record: ShadowSignalRecord | null } {
  const stmt = db.prepare(`
    INSERT OR IGNORE INTO shadow_signals (
      symbol, timeframe, candle_close_time, created_at, direction, regime, active_mode,
      is_calibrated, raw_score, calibrated_prob, entry_price, stop_loss, take_profit,
      net_rr, cost_share_pct, funding_rate_8h_pct, layers_json, scenarios_json
    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
  `);
  const now = Date.now();
  const res = stmt.run(
    input.symbol,
    input.timeframe,
    input.candleCloseTime,
    now,
    input.direction,
    input.regime,
    input.activeMode,
    input.isCalibrated ? 1 : 0,
    input.rawScore,
    input.calibratedProb,
    input.entryPrice,
    input.stopLoss,
    input.takeProfit,
    input.netRR,
    input.costShareOfRiskPct,
    input.fundingRate8hPct,
    JSON.stringify(input.layers),
    JSON.stringify(input.entryScenarios)
  );
  const inserted = Number(res.changes ?? 0) > 0;
  const sel = db.prepare(
    'SELECT * FROM shadow_signals WHERE symbol = ? AND timeframe = ? AND candle_close_time = ?'
  );
  const row = sel.get(input.symbol, input.timeframe, input.candleCloseTime);
  return {
    inserted,
    record: row ? rowToRecord(row) : null,
  };
}

export function listShadowSignals(
  filters: { symbol?: string; timeframe?: Timeframe | 'ALL'; status?: 'ALL' | 'OPEN' | 'CLOSED' } = {},
  db: SqliteDatabaseLike = getShadowDb()
): ShadowSignalRecord[] {
  const clauses: string[] = [];
  const params: (string | number)[] = [];
  if (filters.symbol && filters.symbol !== 'ALL') {
    clauses.push('symbol = ?');
    params.push(filters.symbol);
  }
  if (filters.timeframe && filters.timeframe !== 'ALL') {
    clauses.push('timeframe = ?');
    params.push(filters.timeframe);
  }
  if (filters.status && filters.status !== 'ALL') {
    clauses.push('status = ?');
    params.push(filters.status);
  }
  const where = clauses.length > 0 ? `WHERE ${clauses.join(' AND ')}` : '';
  const stmt = db.prepare(
    `SELECT * FROM shadow_signals ${where} ORDER BY candle_close_time DESC, id DESC`
  );
  const rows = stmt.all(...params);
  return rows.map(rowToRecord);
}

export function updateShadowSignalResolution(
  id: number,
  patch: ShadowSignalResolutionPatch,
  db: SqliteDatabaseLike = getShadowDb()
): void {
  const stmt = db.prepare(`
    UPDATE shadow_signals
    SET status = ?, outcome = ?, exit_price = ?, closed_at = ?,
        bars_elapsed = ?, funding_accrued_pct = ?, net_result_r = ?, exit_reason = ?
    WHERE id = ?
  `);
  stmt.run(
    patch.status,
    patch.outcome,
    patch.exitPrice,
    patch.closedAt,
    patch.barsElapsed,
    patch.fundingAccruedPct,
    patch.netResultR,
    patch.exitReason,
    id
  );
}

export function clearShadowSignals(db: SqliteDatabaseLike = getShadowDb()): void {
  db.exec('DELETE FROM shadow_signals;');
}
