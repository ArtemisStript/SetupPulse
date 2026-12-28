import { describe, expect, it } from 'vitest';
import {
  analyzeEdgeDiscoverySamples,
  applyBenjaminiHochberg,
  classifyUtcSession,
  computeOneSidedExpectancyPValue,
  EdgeDiscoverySignalSample,
} from '../edgeDiscovery';

function makeSample(overrides: Partial<EdgeDiscoverySignalSample> = {}): EdgeDiscoverySignalSample {
  return {
    symbol: 'BTCUSDT',
    timeframe: 'H1',
    barTimeSec: 1_700_000_000,
    direction: 'LONG',
    rawScore: 68,
    bucket: '60-70',
    regime: 'TREND',
    dayOfWeekUtc: 2,
    hourUtc: 14,
    session: 'OVERLAP_EU_US',
    stopDistancePct: 1.1,
    netRR: 2.1,
    costShareOfRiskPct: 10.9,
    atrPct: 1.2,
    layerScores: {
      htf: 1.5,
      structure: 1.1,
      momentum: 0.8,
      derivatives: 0.3,
      orderflow: 0.5,
    },
    outcome: 'WIN',
    grossR: 2.2,
    costR: 0.11,
    fundingR: 0,
    resultR: 2.09,
    isHoldout: false,
    ...overrides,
  };
}

describe('Stage 2.9 — Edge Discovery Engine & Multiple Testing Control', () => {
  it('D1. Correctly classifies UTC trading sessions without overlap gaps', () => {
    expect(classifyUtcSession(2)).toBe('ASIA');
    expect(classifyUtcSession(9)).toBe('EUROPE');
    expect(classifyUtcSession(14)).toBe('OVERLAP_EU_US');
    expect(classifyUtcSession(19)).toBe('US');
    expect(classifyUtcSession(23)).toBe('ASIA');
  });

  it('D2. Benjamini-Hochberg FDR adjustment preserves monotonicity and penalizes noise', () => {
    const pVals = [0.004, 0.03, 0.25, 0.8];
    const qVals = applyBenjaminiHochberg(pVals);
    expect(qVals).toHaveLength(4);
    expect(qVals[0]).toBeCloseTo(0.016, 4);
    expect(qVals[1]).toBeCloseTo(0.06, 4);
    expect(qVals[2]).toBeCloseTo(0.33333, 4);
    expect(qVals[3]).toBeCloseTo(0.8, 4);
    expect(qVals[0]).toBeLessThanOrEqual(qVals[1]);
    expect(qVals[1]).toBeLessThanOrEqual(qVals[2]);
  });

  it('D3. Returns p=1 when mean net R is non-positive and low p when edge is consistent', () => {
    expect(computeOneSidedExpectancyPValue([-1, -1, 1.5, -1, -1])).toBe(1);
    const strongPositive = Array.from({ length: 40 }, (_, i) => (i % 3 === 0 ? -1 : 2.1));
    expect(computeOneSidedExpectancyPValue(strongPositive)).toBeLessThan(0.001);
  });

  it('D4. Identifies profitable filter combinations and computes layer ablation lift', () => {
    const samples: EdgeDiscoverySignalSample[] = [];
    // 35 сделок с широким стопом и поддержкой HTF — прибыльные
    for (let i = 0; i < 35; i++) {
      samples.push(
        makeSample({
          barTimeSec: 1_700_000_000 + i * 3600,
          stopDistancePct: 1.2,
          layerScores: { htf: 1.6, structure: 1.0, momentum: 0.7, derivatives: 0, orderflow: 0 },
          outcome: i % 3 === 0 ? 'LOSS' : 'WIN',
          grossR: i % 3 === 0 ? -1.0 : 2.2,
          costR: 0.1,
          resultR: i % 3 === 0 ? -1.1 : 2.1,
          isHoldout: i >= 28,
        })
      );
    }
    // 35 сделок с узким стопом и конфликтом HTF — убыточные
    for (let i = 0; i < 35; i++) {
      samples.push(
        makeSample({
          barTimeSec: 1_700_200_000 + i * 3600,
          stopDistancePct: 0.35,
          layerScores: { htf: -1.4, structure: 0.8, momentum: 0.6, derivatives: 0, orderflow: 0 },
          outcome: i % 4 === 0 ? 'WIN' : 'LOSS',
          grossR: i % 4 === 0 ? 2.0 : -1.0,
          costR: 0.34,
          resultR: i % 4 === 0 ? 1.66 : -1.34,
          isHoldout: i >= 28,
        })
      );
    }

    const report = analyzeEdgeDiscoverySamples({
      samples,
      mode: 'price_only',
      months: 6,
      symbols: ['BTCUSDT'],
      timeframes: ['H1'],
    });

    expect(report.totalSignals).toBe(70);
    const wideStopSlice = report.slices.find((s) => s.sliceKey === 'stop_wide');
    const narrowStopSlice = report.slices.find((s) => s.sliceKey === 'stop_narrow');
    expect(wideStopSlice).toBeDefined();
    expect(narrowStopSlice).toBeDefined();
    expect(wideStopSlice!.avgNetR).toBeGreaterThan(0.8);
    expect(narrowStopSlice!.avgNetR).toBeLessThan(-0.4);
    expect(wideStopSlice!.isSignificantBH).toBe(true);
    expect(narrowStopSlice!.isSignificantBH).toBe(false);

    const htfAblation = report.layerAblation.find((l) => l.layerId === 'htf');
    expect(htfAblation).toBeDefined();
    expect(htfAblation!.liftAvgNetR).toBeGreaterThan(1.2);
  });
});
