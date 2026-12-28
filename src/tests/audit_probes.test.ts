/**
 * Регрессионные тесты по результатам аудита кода SetupPulse.
 * Каждый тест описывает ПРАВИЛЬНОЕ поведение и на текущем коде падает (красный).
 * Задача: исправить код так, чтобы все тесты позеленели. Тесты не менять.
 */
import { describe, it, expect } from 'vitest';
import { Candle } from '@/types/setup';
import { evaluateStructureLayer, evaluateHTFLayer } from '@/engine/layers';
import { evaluateDerivativesLayer } from '@/engine/derivatives';

// Свечи по ломаной линии: между вершинами линейная интерполяция, у экстремумов нет равных значений.
function path(waypoints: number[], per = 10, t0 = 1_700_000_000, step = 900): Candle[] {
  const closes: number[] = [waypoints[0]];
  for (let k = 1; k < waypoints.length; k++) {
    for (let i = 1; i <= per; i++) {
      closes.push(waypoints[k - 1] + (waypoints[k] - waypoints[k - 1]) * (i / per));
    }
  }
  return closes.map((p, i) => ({
    time: t0 + i * step, open: p, high: p + 0.2, low: p - 0.2, close: p, volume: 100,
  }));
}

describe('BUG-1: «ближайшая» ликвидность на деле самая дальняя', () => {
  it('ЛОНГ: цель выше цены = ближайший неснятый хай (122.2), а не самый дальний (134.2)', () => {
    // нисходящий зигзаг: неснятые хаи 134.2, 128.2, 122.2; цена около 114
    const c = path([140, 130, 134, 124, 128, 118, 122, 112, 114], 10);
    const out = evaluateStructureLayer(c, 'LONG', c[c.length - 1].close, true, 'M15');
    expect(out.nearestUpsideLiquidity).toBeCloseTo(122.2, 1);
  });
  it('ШОРТ: цель ниже цены = ближайший неснятый лой (117.8), а не самый дальний (105.8)', () => {
    const c = path([100, 110, 106, 116, 112, 122, 118, 128, 126], 10);
    const out = evaluateStructureLayer(c, 'SHORT', c[c.length - 1].close, true, 'M15');
    expect(out.nearestDownsideLiquidity).toBeCloseTo(117.8, 1);
  });
});

describe('BUG-2: BOS не распознаётся, если закрытие пробило последний свинг', () => {
  it('ШОРТ: закрытие ниже последнего свинг-лоя (117.8) = BOS подтверждён', () => {
    const c = path([100, 110, 106, 116, 112, 122, 118, 128, 126], 10);
    const last = c[c.length - 1];
    const brk: Candle = { ...last, time: last.time + 900, open: 126, high: 126.2, low: 116.5, close: 117 };
    const out = evaluateStructureLayer([...c, brk], 'SHORT', 117, true, 'M15');
    expect(out.bosConfirmed).toBe(true);
  });
});

describe('BUG-3: смешанная структура свингов у старшего ТФ всегда считается бычьей', () => {
  const struct = (c: Candle[]) => {
    const r = evaluateHTFLayer(c, null);
    return r.criteria.find((x) => x.id === 'htf-structure')!.explanation;
  };
  it('расширение (HH + LL) не должно быть «бычьим сдвигом»', () => {
    const c = path([100, 110, 98, 114, 96, 118, 94, 120], 12, 1_700_000_000, 14400);
    expect(struct(c)).not.toContain('бычий');
  });
  it('сужение (LH + HL) не должно быть «бычьим сдвигом»', () => {
    const c = path([100, 120, 102, 116, 106, 112, 108, 110], 12, 1_700_000_000, 14400);
    expect(struct(c)).not.toContain('бычий');
  });
});

describe('BUG-4: знак контрарного L/S зависит от направления сетапа', () => {
  const hist = Array.from({ length: 30 }, (_, i) => 2.0 + i * 0.03); // 2.00 … 2.87
  const snap = (ls: number) =>
    ({
      fundingRate: 0.00001, fundingIntervalHours: 8, openInterest: 1, oiChangePct: 0,
      longShortRatio: ls, lsHistory30d: hist,
      longLiquidationUsd15m: 0, shortLiquidationUsd15m: 0, liquidationEventsCount: 0,
      fundingUpdatedAt: Date.now(), oiUpdatedAt: Date.now(), lsUpdatedAt: Date.now(), liqUpdatedAt: null,
    }) as any;
  for (const dir of ['LONG', 'SHORT'] as const) {
    it(`толпа в лонге → контрарный скор отрицательный (медвежий) при сетапе ${dir}`, () => {
      const r = evaluateDerivativesLayer(snap(3.6), dir, 0, Date.now());
      expect(r.layer.score).toBeLessThan(0);
    });
    it(`толпа в шорте → контрарный скор положительный (бычий) при сетапе ${dir}`, () => {
      const r = evaluateDerivativesLayer(snap(1.4), dir, 0, Date.now());
      expect(r.layer.score).toBeGreaterThan(0);
    });
  }
});
