import { describe, expect, it } from 'vitest';
import {
  buildShadowRecordFromEvaluation,
  computeShadowStats,
  resolveShadowTradeOnCandles,
  TIMEFRAME_MS,
} from '../../server/shadowEvaluator';
import {
  createIsolatedShadowDb,
  insertShadowSignal,
  listShadowSignals,
  updateShadowSignalResolution,
} from '../../server/shadowJournalDb';
import { Candle, SetupEvaluation } from '../../types/setup';

function makeMockEvaluation(overrides: Partial<SetupEvaluation> = {}): SetupEvaluation {
  return {
    symbol: 'BTCUSDT',
    timeframe: 'H1',
    timestamp: 1_700_000_000_000,
    currentPrice: 100,
    priceChange24hPct: 1.5,
    setupDirection: 'LONG',
    verdict: 'LONG',
    verdictLabel: 'ЛОНГ — условия выполнены',
    actionHint: 'Вход по сценарию 1',
    isStale: false,
    activeMode: 'full',
    isCalibrated: true,
    calibrationModeNote: 'Калибровано',
    probability: 68,
    calibratedProbability: 62,
    longProb: 68,
    shortProb: 18,
    neutralProb: 14,
    hasConflict: false,
    layers: [
      { id: 'htf', name: '1. Старшие ТФ', baseWeight: 25, effectiveWeight: 25, available: true, score: 1.8, confidence: 0.9, summary: '', criteria: [] },
      { id: 'structure', name: '2. Структура', baseWeight: 20, effectiveWeight: 20, available: true, score: 1.2, confidence: 0.85, summary: '', criteria: [] },
      { id: 'momentum', name: '3. Импульс', baseWeight: 17.5, effectiveWeight: 17.5, available: true, score: 0.9, confidence: 0.8, summary: '', criteria: [] },
      { id: 'derivatives', name: '4. Деривативы', baseWeight: 17.5, effectiveWeight: 17.5, available: true, score: -0.4, confidence: 0.75, summary: '', criteria: [] },
      { id: 'orderflow', name: '5. Поток ордеров', baseWeight: 20, effectiveWeight: 20, available: true, score: 1.1, confidence: 0.85, summary: '', criteria: [] },
    ],
    chain: [],
    levels: {
      entry: 100,
      stopLoss: 98,
      takeProfit: 105,
      rr: 2.35,
      grossRR: 2.5,
      narrowStopWarning: false,
      swingHigh: 105,
      swingLow: 98,
      riskPct: 2.0,
      rewardPct: 5.0,
      sweptLiquidity: null,
      bosLevel: 101,
      atr: 1.2,
      zoneMarkers: [],
    },
    context: {
      session: 'Европа + США',
      h1Trend: 'LONG',
      h4Trend: 'LONG',
      d1Trend: 'LONG',
      rangeZone: 'Баланс',
      rangePct: 50,
      dailyAtrPct: 2.1,
      candleVolRatio: 1.2,
      candleVolLabel: 'Норма',
      fundingRatePct: 0.01,
      oiChangePct: 3.2,
      longShortRatio: 1.1,
      fundingUpdatedAt: 1_700_000_000_000,
      oiUpdatedAt: 1_700_000_000_000,
      lsUpdatedAt: 1_700_000_000_000,
    },
    candles: [],
    liquidationEvents: [],
    calcBreakdown: {
      formulaText: '',
      reservedPhase3Pct: 20,
      layerContributions: [],
      rawLongPct: 68,
      rawShortPct: 18,
      conflictPenaltyPct: 0,
      vetoReasons: [],
      derivativesConflictNote: null,
      finalLongPct: 68,
      finalShortPct: 18,
      finalNeutralPct: 14,
    },
    entryConditions: [],
    entryScenarios: [
      {
        id: 1,
        name: 'Сценарий 1',
        direction: 'LONG',
        entryPrice: 100,
        stopLoss: 98,
        takeProfit: 105,
        grossRR: 2.5,
        netRR: 2.35,
        costShareOfRiskPct: 5.6,
        passed: true,
        rejectReason: null,
      },
    ],
    historicalLookup: {
      bucket: '60-70',
      sampleSize: 20,
      empiricalWinRatePct: 60,
      calibratedProbPct: 62,
      overconfident: false,
    },
    ...overrides,
  };
}

describe('Stage 2.8 — Part B Verification (Shadow Forward-Test Journal, Worker & Stats)', () => {
  it('B1. Records ONLY LONG/SHORT verdicts on closed candles and deduplicates by symbol+tf+candleCloseTime', () => {
    const db = createIsolatedShadowDb(':memory:');
    const barOpen = 1_700_000_000_000;
    const candle: Candle = {
      time: barOpen,
      open: 99,
      high: 101,
      low: 98.5,
      close: 100,
      volume: 1000,
    };

    // WAIT не записывается
    const waitInput = buildShadowRecordFromEvaluation(
      makeMockEvaluation({ verdict: 'WAIT' }),
      candle
    );
    expect(waitInput).toBeNull();

    // LONG записывается
    const longInput = buildShadowRecordFromEvaluation(makeMockEvaluation({ verdict: 'LONG' }), candle);
    expect(longInput).not.toBeNull();
    const firstInsert = insertShadowSignal(longInput!, db);
    expect(firstInsert.inserted).toBe(true);

    // Повторная запись той же закрытой свечи игнорируется (нет дублей)
    const duplicateInsert = insertShadowSignal(longInput!, db);
    expect(duplicateInsert.inserted).toBe(false);
    expect(listShadowSignals({}, db)).toHaveLength(1);
    db.close();
  });

  it('B3. Applies SL-first when both SL and TP are hit on the same candle, and deducts fees/slippage/funding', () => {
    const db = createIsolatedShadowDb(':memory:');
    const bar0 = 1_700_000_000_000;
    const tfMs = TIMEFRAME_MS.H1;
    const entryCandle: Candle = { time: bar0, open: 99, high: 100.5, low: 99, close: 100, volume: 500 };

    const input = buildShadowRecordFromEvaluation(makeMockEvaluation(), entryCandle)!;
    const { record } = insertShadowSignal(input, db);
    expect(record).not.toBeNull();

    // Следующая свеча задевает И стоп (98), И тейк (105) -> первым срабатывает стоп-лосс
    const nextBar: Candle = {
      time: bar0 + tfMs,
      open: 100,
      high: 106,
      low: 97.5,
      close: 104,
      volume: 800,
    };

    const patch = resolveShadowTradeOnCandles(record!, [entryCandle, nextBar], bar0 + 2 * tfMs);
    expect(patch.status).toBe('CLOSED');
    expect(patch.outcome).toBe('LOSS_SL');
    expect(patch.exitPrice).toBe(98);
    expect(patch.netResultR).toBeLessThan(-0.99);
    db.close();
  });

  it('B3b. Force-closes open shadow trade at market close after 48 bars with 8h funding accrual', () => {
    const db = createIsolatedShadowDb(':memory:');
    const bar0 = 1_700_000_000_000;
    const tfMs = TIMEFRAME_MS.H1;
    const entryCandle: Candle = { time: bar0, open: 100, high: 100.5, low: 99.5, close: 100, volume: 500 };
    const input = buildShadowRecordFromEvaluation(makeMockEvaluation(), entryCandle)!;
    const { record } = insertShadowSignal(input, db);

    const candles: Candle[] = [entryCandle];
    for (let i = 1; i <= 48; i++) {
      candles.push({
        time: bar0 + i * tfMs,
        open: 100.5,
        high: 102.5,
        low: 99.0,
        close: i === 48 ? 102 : 101,
        volume: 400,
      });
    }

    const patch = resolveShadowTradeOnCandles(record!, candles, bar0 + 50 * tfMs);
    expect(patch.status).toBe('CLOSED');
    expect(patch.outcome).toBe('EXPIRED');
    expect(patch.barsElapsed).toBe(48);
    expect(patch.exitPrice).toBe(102);
    expect(patch.fundingAccruedPct).toBeCloseTo(-0.06, 4);
    db.close();
  });

  it('B4. Computes Wilson 95% CI, max drawdown, Brier score, regime & 5-layer breakdown', () => {
    const db = createIsolatedShadowDb(':memory:');
    const bar0 = 1_700_000_000_000;
    const tfMs = TIMEFRAME_MS.H1;

    // Сделка 1: WIN_TP (+2.3R) в режиме Трендовый
    const c1: Candle = { time: bar0, open: 100, high: 100, low: 100, close: 100, volume: 100 };
    const r1 = insertShadowSignal(buildShadowRecordFromEvaluation(makeMockEvaluation(), c1)!, db).record!;
    updateShadowSignalResolution(
      r1.id,
      resolveShadowTradeOnCandles(
        r1,
        [c1, { time: bar0 + tfMs, open: 100, high: 105.5, low: 99.5, close: 105, volume: 200 }],
        bar0 + 2 * tfMs
      ),
      db
    );

    // Сделка 2: LOSS_SL (-1.0R) в режиме Флэт
    const c2: Candle = { time: bar0 + 3 * tfMs, open: 100, high: 100, low: 100, close: 100, volume: 100 };
    const evalFlat = makeMockEvaluation();
    evalFlat.context.h1Trend = 'FLAT';
    evalFlat.context.h4Trend = 'FLAT';
    evalFlat.context.d1Trend = 'FLAT';
    evalFlat.context.rangeZone = 'Баланс';
    const r2 = insertShadowSignal(buildShadowRecordFromEvaluation(evalFlat, c2)!, db).record!;
    updateShadowSignalResolution(
      r2.id,
      resolveShadowTradeOnCandles(
        r2,
        [c2, { time: bar0 + 4 * tfMs, open: 100, high: 100.5, low: 97.5, close: 98, volume: 200 }],
        bar0 + 5 * tfMs
      ),
      db
    );

    const stats = computeShadowStats(listShadowSignals({}, db));
    expect(stats.totalSignals).toBe(2);
    expect(stats.closedSignals).toBe(2);
    expect(stats.wins).toBe(1);
    expect(stats.losses).toBe(1);
    expect(stats.winRatePct).toBe(50);
    expect(stats.wilsonLowPct).toBeGreaterThan(0);
    expect(stats.wilsonHighPct).toBeLessThan(100);
    expect(stats.maxDrawdownR).toBeCloseTo(1.07, 2); // зависит от издержек (taker 0.05% + 0.02% проскальзывание)
    expect(stats.brierScore).not.toBeNull();
    expect(stats.byRegime.find((x) => x.regime === 'Трендовый')?.wins).toBe(1);
    expect(stats.byRegime.find((x) => x.regime === 'Флэт')?.closed).toBe(1);
    expect(stats.byLayer).toHaveLength(5);
    db.close();
  });
});
