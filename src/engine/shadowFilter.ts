import { LayerId, SetupDirection } from '@/types/setup';

export interface ShadowFilterLayerInput {
  id: LayerId | string;
  available: boolean;
  score: number;
}

export interface ExperimentalShadowFilterResult {
  applicable: boolean;
  passed: boolean;
  stopDistancePct: number | null;
  stopOk: boolean;
  trendConfirmed: boolean;
  flowConfirmed: boolean;
  statusLabel: string;
  reasonText: string;
}

export const SHADOW_FILTER_MIN_STOP_PCT = 0.8;
export const SHADOW_FILTER_LAYER_SCORE_THRESHOLD = 0.25;

/**
 * Черновик экспериментального теневого фильтра (ЭТАП 2.10):
 * Входить только если:
 *   1) стоп не меньше 0,8% (stopDistancePct >= 0.8), И
 *   2) подтверждён тренд (htf) ИЛИ подтверждён поток ордеров (orderflow).
 *
 * Не изменяет основной вердикт и основную статистику.
 */
export function evaluateExperimentalShadowFilter(params: {
  direction: SetupDirection;
  entryPrice?: number | null;
  stopLoss?: number | null;
  stopDistancePct?: number | null;
  layers: ShadowFilterLayerInput[];
}): ExperimentalShadowFilterResult {
  const { direction, entryPrice, stopLoss, layers } = params;

  let stopDistancePct: number | null =
    typeof params.stopDistancePct === 'number' && Number.isFinite(params.stopDistancePct)
      ? Number(params.stopDistancePct.toFixed(3))
      : null;

  if (
    stopDistancePct === null &&
    typeof entryPrice === 'number' &&
    entryPrice > 0 &&
    typeof stopLoss === 'number' &&
    Number.isFinite(stopLoss)
  ) {
    stopDistancePct = Number(((Math.abs(entryPrice - stopLoss) / entryPrice) * 100).toFixed(3));
  }

  const htfLayer = layers.find((l) => l.id === 'htf');
  const flowLayer = layers.find((l) => l.id === 'orderflow');

  const htfAligned = htfLayer
    ? direction === 'LONG'
      ? htfLayer.score
      : -htfLayer.score
    : 0;
  const flowAligned = flowLayer
    ? direction === 'LONG'
      ? flowLayer.score
      : -flowLayer.score
    : 0;

  const trendConfirmed = Boolean(
    htfLayer?.available && htfAligned > SHADOW_FILTER_LAYER_SCORE_THRESHOLD
  );
  const flowConfirmed = Boolean(
    flowLayer?.available && flowAligned > SHADOW_FILTER_LAYER_SCORE_THRESHOLD
  );

  if (stopDistancePct === null || stopDistancePct <= 0) {
    return {
      applicable: false,
      passed: false,
      stopDistancePct: null,
      stopOk: false,
      trendConfirmed,
      flowConfirmed,
      statusLabel: 'Н/Д',
      reasonText: 'Нет расчётного стоп-лосса для проверки фильтра',
    };
  }

  const stopOk = stopDistancePct >= SHADOW_FILTER_MIN_STOP_PCT;
  const contextOk = trendConfirmed || flowConfirmed;
  const passed = stopOk && contextOk;

  const contextParts: string[] = [];
  if (trendConfirmed) contextParts.push('тренд H4/D1');
  if (flowConfirmed) contextParts.push('поток ордеров');
  const contextStr =
    contextParts.length > 0 ? contextParts.join(' + ') : 'нет подтверждения тренда/потока';

  return {
    applicable: true,
    passed,
    stopDistancePct,
    stopOk,
    trendConfirmed,
    flowConfirmed,
    statusLabel: passed ? 'Проходит' : 'Отсеян',
    reasonText: `Стоп ${stopDistancePct.toFixed(2)}% (${stopOk ? '>= 0.8%' : '< 0.8%'}) · ${contextStr}`,
  };
}