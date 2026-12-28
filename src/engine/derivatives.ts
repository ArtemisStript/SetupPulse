import { FUNDING_NEUTRAL_THRESHOLD_PCT } from '@/config/setupConfig';
import { normalizeLongShortRatio } from './stage27Fixes';
import {
  ChainCriterion,
  CriterionStatus,
  DerivativesSnapshot,
  LayerResult,
  SetupDirection,
} from '@/types/setup';

function clamp(val: number, min: number, max: number): number {
  return Math.max(min, Math.min(max, val));
}

export type DerivativePolicyMode = 'CONTRARIAN' | 'CONFIRMATION';

export interface DerivativeRuleSpec {
  metric: 'funding' | 'oi' | 'lsRatio' | 'liquidations';
  mode: DerivativePolicyMode;
  weightPct: number;
  description: string;
}

export const DERIVATIVES_RULES_TABLE: Record<
  DerivativeRuleSpec['metric'],
  DerivativeRuleSpec
> = {
  funding: {
    metric: 'funding',
    mode: 'CONTRARIAN',
    weightPct: 6,
    description:
      'Контрарно (8ч нормализация): |funding| < 0.03% → нейтрально (0, ◐); ≥ +0.03% → шорт-давление; ≤ −0.03% → риск сквиза вверх',
  },
  oi: {
    metric: 'oi',
    mode: 'CONFIRMATION',
    weightPct: 5,
    description:
      'По подтверждению: рост OI > +0.8% при росте цены → лонг; рост OI > +0.8% при падении цены → шорт',
  },
  lsRatio: {
    metric: 'lsRatio',
    mode: 'CONTRARIAN',
    weightPct: 2.5,
    description:
      'Контрарно: L/S ≥ 1.75 (перевес толпы в лонг) → шорт-давление; L/S ≤ 0.75 (перевес в шорт) → сквиз вверх',
  },
  liquidations: {
    metric: 'liquidations',
    mode: 'CONTRARIAN',
    weightPct: 1.5,
    description:
      'Контрарно (капитуляция): каскад ликвидаций лонгов → отскок вверх; каскад ликвидаций шортов → откат вниз',
  },
};

export function normalizeFundingTo8h(
  rawRate: number,
  intervalHours?: number | null
): number {
  const hours = intervalHours && intervalHours > 0 ? intervalHours : 8;
  return rawRate * (8 / hours);
}

export function formatFreshnessAge(
  updatedAtMs: number | null | undefined,
  nowMs: number
): string {
  if (!updatedAtMs || !Number.isFinite(updatedAtMs)) return 'нет данных';
  const diffSec = Math.max(0, Math.floor((nowMs - updatedAtMs) / 1000));
  if (diffSec < 10) return 'обновлено только что';
  if (diffSec < 60) return `обновлено ${diffSec} сек назад`;
  const diffMin = Math.floor(diffSec / 60);
  if (diffMin < 60) return `обновлено ${diffMin} мин назад`;
  const diffHrs = Math.floor(diffMin / 60);
  return `обновлено ${diffHrs} ч назад`;
}

export interface DerivativesEvaluationOutput {
  layer: LayerResult;
  conflictNote: string | null;
  funding8hPct: number | null;
}

export function evaluateDerivativesLayer(
  snapshot: DerivativesSnapshot | null | undefined,
  setupDirection: SetupDirection,
  recentPriceChangePct: number,
  nowMs = Date.now()
): DerivativesEvaluationOutput {
  const hasFunding = snapshot?.fundingRate !== null && snapshot?.fundingRate !== undefined;
  const hasOI = snapshot?.oiChangePct !== null && snapshot?.oiChangePct !== undefined;
  const hasLS = snapshot?.longShortRatio !== null && snapshot?.longShortRatio !== undefined;
  const hasLiq = (snapshot?.liquidationEventsCount ?? 0) > 0;

  if (!snapshot || (!hasFunding && !hasOI && !hasLS && !hasLiq)) {
    return {
      layer: {
        id: 'derivatives',
        name: 'Деривативы (Funding / OI / L-S / Ликв.)',
        baseWeight: 15,
        effectiveWeight: 0,
        available: false,
        score: 0,
        confidence: 0,
        summary: 'нет данных',
        criteria: [
          {
            id: 'deriv-nodata',
            layerId: 'derivatives',
            title: 'Данные деривативов Binance Futures',
            weightPct: 0,
            status: 'nodata',
            explanation: 'Нет данных по фандингу, OI и L/S — вес перераспределён',
          },
        ],
      },
      conflictNote: null,
      funding8hPct: null,
    };
  }

  const isLong = setupDirection === 'LONG';

  // 1. Funding Rate (8h normalization, contrarian policy, neutral band |fr8h| < 0.03%)
  let fundingScore = 0;
  let fundingStatus: CriterionStatus = 'partial';
  let fundingExp = 'Funding (8ч): нет данных';
  let funding8hPct: number | null = null;

  if (hasFunding) {
    const rate8h = normalizeFundingTo8h(
      snapshot.fundingRate!,
      snapshot.fundingIntervalHours
    );
    funding8hPct = Number((rate8h * 100).toFixed(4));
    const absFr = Math.abs(funding8hPct);
    const ageText = formatFreshnessAge(snapshot.fundingUpdatedAt, nowMs);

    if (absFr < FUNDING_NEUTRAL_THRESHOLD_PCT) {
      fundingScore = 0;
      fundingStatus = 'partial';
      fundingExp = `Funding (8ч): ${funding8hPct >= 0 ? '+' : ''}${funding8hPct.toFixed(
        4
      )}% (|funding| < ${FUNDING_NEUTRAL_THRESHOLD_PCT}% — нейтрально, баллы 0) · ${ageText}`;
    } else if (funding8hPct >= FUNDING_NEUTRAL_THRESHOLD_PCT) {
      fundingScore = funding8hPct >= 0.06 ? -0.95 : -0.65;
      fundingExp = `Funding (8ч): +${funding8hPct.toFixed(
        4
      )}% (контрарно: перегрев лонгов ≥ +0.03% → шорт-давление) · ${ageText}`;
      const aligned = isLong ? fundingScore : -fundingScore;
      fundingStatus = aligned >= 0.4 ? 'pass' : 'fail';
    } else {
      fundingScore = funding8hPct <= -0.06 ? 0.95 : 0.65;
      fundingExp = `Funding (8ч): ${funding8hPct.toFixed(
        4
      )}% (контрарно: перегрев шортов ≤ −0.03% → риск сквиза вверх) · ${ageText}`;
      const aligned = isLong ? fundingScore : -fundingScore;
      fundingStatus = aligned >= 0.4 ? 'pass' : 'fail';
    }
  }

  // 2. Open Interest (confirmation policy)
  let oiScore = 0;
  let oiStatus: CriterionStatus = 'partial';
  let oiExp = 'Open Interest: нет данных';

  if (hasOI) {
    const oiDelta = snapshot.oiChangePct!;
    const ageText = formatFreshnessAge(snapshot.oiUpdatedAt, nowMs);
    if (oiDelta > 0.8 && recentPriceChangePct > 0.2) {
      oiScore = 0.9;
      oiExp = `OI +${oiDelta.toFixed(2)}% при росте цены (+${recentPriceChangePct.toFixed(
        2
      )}%) — подтверждение лонга · ${ageText}`;
    } else if (oiDelta > 0.8 && recentPriceChangePct < -0.2) {
      oiScore = -0.9;
      oiExp = `OI +${oiDelta.toFixed(2)}% при падении цены (${recentPriceChangePct.toFixed(
        2
      )}%) — подтверждение шорта · ${ageText}`;
    } else if (oiDelta < -0.8 && recentPriceChangePct > 0.2) {
      oiScore = 0.2;
      oiExp = `OI ${oiDelta.toFixed(2)}% при росте цены — закрытие шортов · ${ageText}`;
    } else if (oiDelta < -0.8 && recentPriceChangePct < -0.2) {
      oiScore = -0.2;
      oiExp = `OI ${oiDelta.toFixed(2)}% при падении цены — разгрузка лонгов · ${ageText}`;
    } else {
      oiScore = 0;
      oiExp = `OI ${oiDelta >= 0 ? '+' : ''}${oiDelta.toFixed(2)}% — нейтрально · ${ageText}`;
    }

    const aligned = isLong ? oiScore : -oiScore;
    oiStatus = aligned >= 0.6 ? 'pass' : aligned >= -0.1 ? 'partial' : 'fail';
  }

  // 3. L/S Ratio (contrarian) & Liquidations (contrarian)
  let lsPureScore = 0;
  let liqScore = 0;
  let lsLiqStatus: CriterionStatus = 'partial';
  const parts: string[] = [];

  if (hasLS) {
    const ls = snapshot.longShortRatio!;
    const lsAge = formatFreshnessAge(snapshot.lsUpdatedAt, nowMs);
    const history30d = snapshot.lsHistory30d ?? [];
    if (history30d.length >= 10) {
      const norm = normalizeLongShortRatio(history30d, ls);
      if (norm.isConstantOrInsufficient) {
        lsPureScore = 0;
        parts.push(`L/S ${ls.toFixed(2)} (константа за 30д, балл 0) · ${lsAge}`);
      } else if (norm.skew === 'CROWDED_LONG') {
        // Контрарно: толпа в лонге → давление вниз. Знаковая шкала (лонг +, шорт −), НЕ зависит от направления сетапа.
        lsPureScore = -Number((Math.abs(norm.signedScore) / 100).toFixed(4));
        parts.push(`L/S ${ls.toFixed(2)} (перц. ${norm.percentile}%, z=${norm.zScore.toFixed(2)}, верхние 10% лонгов) · ${lsAge}`);
      } else if (norm.skew === 'CROWDED_SHORT') {
        // Контрарно: толпа в шорте → давление вверх (сквиз).
        lsPureScore = Number((Math.abs(norm.signedScore) / 100).toFixed(4));
        parts.push(`L/S ${ls.toFixed(2)} (перц. ${norm.percentile}%, z=${norm.zScore.toFixed(2)}, нижние 10% шортов) · ${lsAge}`);
      } else {
        lsPureScore = 0;
        parts.push(`L/S ${ls.toFixed(2)} (перц. ${norm.percentile}%, z=${norm.zScore.toFixed(2)}, нейтрально) · ${lsAge}`);
      }
    } else {
      lsPureScore = 0;
      parts.push(`L/S ${ls.toFixed(2)} (мало истории <10д, балл 0) · ${lsAge}`);
    }
  }

  const longLiqK = snapshot.longLiquidationUsd15m / 1000;
  const shortLiqK = snapshot.shortLiquidationUsd15m / 1000;
  const liqAge = formatFreshnessAge(snapshot.liqUpdatedAt, nowMs);
  if (longLiqK > 50 || shortLiqK > 50) {
    if (longLiqK > shortLiqK * 1.8) {
      liqScore = 0.55;
      parts.push(`ликв. лонгов $${longLiqK.toFixed(0)}k (контрарно вверх) · ${liqAge}`);
    } else if (shortLiqK > longLiqK * 1.8) {
      liqScore = -0.55;
      parts.push(`ликв. шортов $${shortLiqK.toFixed(0)}k (контрарно вниз) · ${liqAge}`);
    }
  } else {
    parts.push(
      hasLiq
        ? `ликв. 15м: L $${longLiqK.toFixed(0)}k / S $${shortLiqK.toFixed(0)}k · ${liqAge}`
        : 'ликвидации: всплесков нет'
    );
  }

  const lsLiqScore = clamp(lsPureScore + liqScore, -1, 1);
  if (hasLS || hasLiq) {
    const aligned = isLong ? lsLiqScore : -lsLiqScore;
    lsLiqStatus = aligned >= 0.4 ? 'pass' : aligned >= -0.15 ? 'partial' : 'fail';
  }

  // Conflict check between Funding and L/S Ratio
  let conflictNote: string | null = null;
  if (
    hasFunding &&
    hasLS &&
    ((fundingScore > 0 && lsPureScore < 0) || (fundingScore < 0 && lsPureScore > 0))
  ) {
    fundingStatus = 'partial';
    lsLiqStatus = 'partial';
    conflictNote = `Конфликт деривативов: Funding (8ч: ${
      funding8hPct! >= 0 ? '+' : ''
    }${funding8hPct!.toFixed(3)}%) и L/S Ratio (${snapshot.longShortRatio!.toFixed(
      2
    )}) дают противоположные сигналы — оба переведены в ◐`;
  }

  const activeSubCount = (hasFunding ? 1 : 0) + (hasOI ? 1 : 0) + (hasLS || hasLiq ? 1 : 0);
  const weightSum =
    (hasFunding ? DERIVATIVES_RULES_TABLE.funding.weightPct : 0) +
    (hasOI ? DERIVATIVES_RULES_TABLE.oi.weightPct : 0) +
    (hasLS || hasLiq ? 4 : 0);

  const rawScore =
    (fundingScore * (hasFunding ? DERIVATIVES_RULES_TABLE.funding.weightPct : 0) +
      oiScore * (hasOI ? DERIVATIVES_RULES_TABLE.oi.weightPct : 0) +
      lsLiqScore * (hasLS || hasLiq ? 4 : 0)) /
    Math.max(4, weightSum);

  const score = clamp(rawScore, -1, 1);
  const confidence = Number(
    (conflictNote ? 0.55 : 0.6 + (activeSubCount / 3) * 0.35).toFixed(2)
  );

  const criteria: ChainCriterion[] = [
    {
      id: 'deriv-funding',
      layerId: 'derivatives',
      title: `Funding Rate 8ч (контрарно, ${isLong ? 'Лонг' : 'Шорт'})`,
      weightPct: DERIVATIVES_RULES_TABLE.funding.weightPct,
      status: hasFunding ? fundingStatus : 'nodata',
      explanation: fundingExp,
    },
    {
      id: 'deriv-oi',
      layerId: 'derivatives',
      title: `Open Interest vs Цена (подтверждение, ${isLong ? 'Лонг' : 'Шорт'})`,
      weightPct: DERIVATIVES_RULES_TABLE.oi.weightPct,
      status: hasOI ? oiStatus : 'nodata',
      explanation: oiExp,
    },
    {
      id: 'deriv-ls-liq',
      layerId: 'derivatives',
      title: `L/S Ratio и ликвидации (контрарно, ${isLong ? 'Лонг' : 'Шорт'})`,
      weightPct: 4,
      status: hasLS || hasLiq ? lsLiqStatus : 'nodata',
      explanation: parts.join(' · ') || 'нет данных',
    },
  ];

  const summary = conflictNote
    ? 'Конфликт деривативных метрик (Funding vs L/S)'
    : score > 0.25
      ? 'Деривативы поддерживают движение вверх'
      : score < -0.25
        ? 'Деривативы указывают на давление вниз'
        : 'Деривативный фон нейтральный';

  return {
    layer: {
      id: 'derivatives',
      name: 'Деривативы (Funding / OI / L-S / Ликв.)',
      baseWeight: 15,
      effectiveWeight: 15,
      available: true,
      score: Number(score.toFixed(3)),
      confidence,
      summary,
      criteria,
    },
    conflictNote,
    funding8hPct,
  };
}
