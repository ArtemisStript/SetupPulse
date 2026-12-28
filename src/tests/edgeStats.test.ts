import { describe, it, expect } from 'vitest';
import { computeOneSidedExpectancyStats, studentTUpperTail, MIN_CONFIRM_TRADES } from '@/engine/edgeDiscovery';

describe('распределение Стьюдента для проверки срезов', () => {
  it('совпадает с табличными значениями (односторонний p)', () => {
    expect(studentTUpperTail(0, 10)).toBeCloseTo(0.5, 6);
    expect(studentTUpperTail(2.0, 5)).toBeCloseTo(0.0510, 3);   // t=2.0, df=5
    expect(studentTUpperTail(2.0, 30)).toBeCloseTo(0.0273, 3);  // t=2.0, df=30
    expect(studentTUpperTail(1.645, 1000)).toBeCloseTo(0.0501, 3); // при больших df ≈ нормальное
    expect(studentTUpperTail(-2.0, 5)).toBeCloseTo(1 - 0.0510, 3);
  });

  it('на малой выборке заметно строже нормального приближения (n=6, t≈2.7)', () => {
    // среднее 0.5R, разброс ≈0.45R → t ≈ 2.7. Нормальное приближение давало p≈0.0035, Стьюдент (df=5) — p≈0.021
    const r = [1.1, 0.3, 0.9, -0.1, 0.6, 0.2];
    const { tStat, pValue } = computeOneSidedExpectancyStats(r);
    expect(tStat).toBeGreaterThan(2.5);
    expect(pValue).toBeGreaterThan(0.015); // в разы выше нормального p ≈ 0.0035
    expect(pValue).toBeLessThan(0.03);
  });

  it('для подтверждения среза нужно не менее 30 сделок в проверочном периоде', () => {
    expect(MIN_CONFIRM_TRADES).toBe(30);
  });
});
