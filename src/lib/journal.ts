import { Candle, SetupEvaluation, SignalJournalEntry } from '@/types/setup';

const JOURNAL_KEY = 'setuppulse_journal_v1';

export function loadJournal(): SignalJournalEntry[] {
  if (typeof window === 'undefined') return [];
  try {
    const raw = localStorage.getItem(JOURNAL_KEY);
    if (!raw) return [];
    const parsed = JSON.parse(raw);
    return Array.isArray(parsed) ? parsed : [];
  } catch {
    return [];
  }
}

export function saveJournal(entries: SignalJournalEntry[]): void {
  if (typeof window === 'undefined') return;
  try {
    localStorage.setItem(JOURNAL_KEY, JSON.stringify(entries.slice(0, 200)));
  } catch {}
}

export function recordEntrySignalIfNew(
  entries: SignalJournalEntry[],
  evaluation: SetupEvaluation
): SignalJournalEntry[] {
  if (evaluation.verdict !== 'LONG' && evaluation.verdict !== 'SHORT') {
    return entries;
  }
  if (!evaluation.levels) return entries;

  const hasOpen = entries.some(
    (e) =>
      e.symbol === evaluation.symbol &&
      e.timeframe === evaluation.timeframe &&
      e.status === 'OPEN'
  );
  if (hasOpen) return entries;

  const entry: SignalJournalEntry = {
    id: `${evaluation.symbol}_${evaluation.timeframe}_${evaluation.timestamp}`,
    openedAt: evaluation.timestamp,
    closedAt: null,
    symbol: evaluation.symbol,
    timeframe: evaluation.timeframe,
    direction: evaluation.verdict,
    entry: evaluation.levels.entry,
    stopLoss: evaluation.levels.stopLoss,
    takeProfit: evaluation.levels.takeProfit,
    rr: evaluation.levels.rr,
    probability: evaluation.probability,
    calibratedProbability: evaluation.calibratedProbability,
    isCalibrated: evaluation.isCalibrated,
    status: 'OPEN',
    exitPrice: null,
    resultR: null,
  };

  const next = [entry, ...entries];
  saveJournal(next);
  return next;
}

export function updateOpenSignalsWithPrice(
  entries: SignalJournalEntry[],
  symbol: string,
  currentPrice: number,
  latestCandle?: Candle,
  nowMs = Date.now()
): SignalJournalEntry[] {
  let changed = false;
  const high = latestCandle ? Math.max(latestCandle.high, currentPrice) : currentPrice;
  const low = latestCandle ? Math.min(latestCandle.low, currentPrice) : currentPrice;

  const next = entries.map((item) => {
    if (item.symbol !== symbol || item.status !== 'OPEN') return item;

    const isLong = item.direction === 'LONG';
    if (isLong) {
      if (low <= item.stopLoss) {
        changed = true;
        return {
          ...item,
          status: 'LOSS_SL' as const,
          closedAt: nowMs,
          exitPrice: item.stopLoss,
          resultR: -1,
        };
      }
      if (high >= item.takeProfit) {
        changed = true;
        return {
          ...item,
          status: 'WIN_TP' as const,
          closedAt: nowMs,
          exitPrice: item.takeProfit,
          resultR: item.rr,
        };
      }
    } else {
      if (high >= item.stopLoss) {
        changed = true;
        return {
          ...item,
          status: 'LOSS_SL' as const,
          closedAt: nowMs,
          exitPrice: item.stopLoss,
          resultR: -1,
        };
      }
      if (low <= item.takeProfit) {
        changed = true;
        return {
          ...item,
          status: 'WIN_TP' as const,
          closedAt: nowMs,
          exitPrice: item.takeProfit,
          resultR: item.rr,
        };
      }
    }
    return item;
  });

  if (changed) saveJournal(next);
  return next;
}
