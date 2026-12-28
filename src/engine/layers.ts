import {
  MAX_SCORED_RR,
  MODEL_LIQUIDATION_LEVERAGES,
} from '@/config/setupConfig';
import {
  Candle,
  ChartZoneMarker,
  CriterionStatus,
  LayerResult,
  OiHistoryPoint,
  SetupDirection,
  Timeframe,
} from '@/types/setup';
import {
  calculateATR,
  calculateEMA,
  calculateMACD,
  calculateRollingVWAP,
  calculateRSI,
  findSwingPoints,
  formatPrice,
} from './indicators';
import { getRange } from './range';
import { calculateStopAndTarget, computeRRScoreContribution } from './risk';

function clamp(val: number, min: number, max: number): number {
  return Math.max(min, Math.min(max, val));
}

export function isLevelSweptAfter(
  candles: Candle[],
  formedAtIndex: number,
  levelPrice: number,
  side: 'above' | 'below'
): boolean {
  if (formedAtIndex < 0 || formedAtIndex >= candles.length - 1) return false;
  for (let i = formedAtIndex + 1; i < candles.length; i++) {
    if (side === 'above' && candles[i].high >= levelPrice) return true;
    if (side === 'below' && candles[i].low <= levelPrice) return true;
  }
  return false;
}

export function buildModelLiquidationZones(
  closedCandles: Candle[],
  oiHistory?: OiHistoryPoint[] | null
): ChartZoneMarker[] {
  if (!oiHistory || oiHistory.length < 2 || closedCandles.length < 5) {
    return [];
  }

  // Ищем закрытую свечу с максимальным приростом OI (вход позиций)
  let bestGrowth = 0;
  let bestOiTime = 0;
  for (let i = 1; i < oiHistory.length; i++) {
    const delta = oiHistory[i].sumOpenInterest - oiHistory[i - 1].sumOpenInterest;
    if (delta > bestGrowth) {
      bestGrowth = delta;
      bestOiTime = oiHistory[i].time;
    }
  }

  if (bestGrowth <= 0 || bestOiTime <= 0) return [];

  let entryCandleIdx = -1;
  for (let i = closedCandles.length - 1; i >= 0; i--) {
    if (closedCandles[i].time <= bestOiTime) {
      entryCandleIdx = i;
      break;
    }
  }
  if (entryCandleIdx < 0) entryCandleIdx = closedCandles.length - 1;

  const entryPrice = closedCandles[entryCandleIdx].close;
  const markers: ChartZoneMarker[] = [];

  for (const lev of MODEL_LIQUIDATION_LEVERAGES) {
    const shortLiqPrice = Number((entryPrice * (1 + 1 / lev)).toFixed(4));
    const longLiqPrice = Number((entryPrice * (1 - 1 / lev)).toFixed(4));

    const shortSwept = isLevelSweptAfter(
      closedCandles,
      entryCandleIdx,
      shortLiqPrice,
      'above'
    );
    const longSwept = isLevelSweptAfter(
      closedCandles,
      entryCandleIdx,
      longLiqPrice,
      'below'
    );

    if (!shortSwept) {
      markers.push({
        price: shortLiqPrice,
        label: `Ликв. ${lev}x шорт (модельная оценка)`,
        kind: 'liq_short',
        swept: false,
      });
    }
    if (!longSwept) {
      markers.push({
        price: longLiqPrice,
        label: `Ликв. ${lev}x лонг (модельная оценка)`,
        kind: 'liq_long',
        swept: false,
      });
    }
  }

  return markers;
}

function analyzeSingleHTF(candles: Candle[]) {
  const closes = candles.map((c) => c.close);
  const lastIdx = closes.length - 1;
  const price = closes[lastIdx];

  const ema20 = calculateEMA(closes, 20)[lastIdx];
  const ema50 = calculateEMA(closes, 50)[lastIdx];
  const ema200 = calculateEMA(closes, 200)[lastIdx];

  let emaScore = 0;
  let emaText = 'EMA переплетены (флэт)';
  if (price > ema20 && ema20 > ema50 && ema50 > ema200) {
    emaScore = 1;
    emaText = 'Бычий веер EMA 20 > 50 > 200';
  } else if (price < ema20 && ema20 < ema50 && ema50 < ema200) {
    emaScore = -1;
    emaText = 'Медвежий веер EMA 20 < 50 < 200';
  } else if (price > ema50 && ema20 > ema50) {
    emaScore = 0.5;
    emaText = 'Цена выше EMA 20/50 (умеренный лонг)';
  } else if (price < ema50 && ema20 < ema50) {
    emaScore = -0.5;
    emaText = 'Цена ниже EMA 20/50 (умеренный шорт)';
  }

  const swings = findSwingPoints(candles.slice(-90), 3, 3);
  const highs = swings.filter((s) => s.type === 'high');
  const lows = swings.filter((s) => s.type === 'low');

  let structScore = 0;
  let structText = 'Свинги без выраженного тренда';
  if (highs.length >= 2 && lows.length >= 2) {
    const hh = highs[highs.length - 1].price > highs[highs.length - 2].price;
    const hl = lows[lows.length - 1].price > lows[lows.length - 2].price;
    const lh = highs[highs.length - 1].price < highs[highs.length - 2].price;
    const ll = lows[lows.length - 1].price < lows[lows.length - 2].price;

    if (hh && hl) {
      structScore = 1;
      structText = 'Восходящая структура HH + HL';
    } else if (lh && ll) {
      structScore = -1;
      structText = 'Нисходящая структура LH + LL';
    } else if ((hh && ll) || (lh && hl)) {
      // Смешанные случаи: расширение диапазона (HH+LL) или сужение (LH+HL) —
      // направления нет, структура нейтральна (раньше всегда засчитывалась как бычья).
      structScore = 0;
      structText = hh && ll ? 'Смешанная структура: расширение диапазона (HH + LL)' : 'Смешанная структура: сужение диапазона (LH + HL)';
    } else if (hh || hl) {
      structScore = 0.35;
      structText = 'Частичный бычий сдвиг свингов';
    } else if (lh || ll) {
      structScore = -0.35;
      structText = 'Частичный медвежий сдвиг свингов';
    }
  }

  return { structScore, emaScore, structText, emaText };
}

function directionalStatus(
  signedScore: number,
  direction: SetupDirection,
  passThreshold = 0.65
): CriterionStatus {
  const aligned = direction === 'LONG' ? signedScore : -signedScore;
  if (aligned >= passThreshold) return 'pass';
  if (aligned >= 0) return 'partial';
  return 'fail';
}

export function evaluateHTFLayer(
  h4Candles: Candle[] | null,
  d1Candles: Candle[] | null,
  overrideDirection?: SetupDirection
): LayerResult {
  const hasH4 = Boolean(h4Candles && h4Candles.length >= 50);
  const hasD1 = Boolean(d1Candles && d1Candles.length >= 50);

  if (!hasH4 && !hasD1) {
    return {
      id: 'htf',
      name: 'Тренд старших ТФ (H4 / D1)',
      baseWeight: 20,
      effectiveWeight: 0,
      available: false,
      score: 0,
      confidence: 0,
      summary: 'нет данных',
      criteria: [
        {
          id: 'htf-nodata',
          layerId: 'htf',
          title: 'Данные старших ТФ (H4/D1)',
          weightPct: 0,
          status: 'nodata',
          explanation: 'Нет данных по H4 и D1 — вес перераспределён на остальные слои',
        },
      ],
    };
  }

  const d1Res = hasD1 ? analyzeSingleHTF(d1Candles!) : null;
  const h4Res = hasH4 ? analyzeSingleHTF(h4Candles!) : null;
  const d1Combined = d1Res ? (d1Res.structScore + d1Res.emaScore) / 2 : 0;
  const h4Combined = h4Res ? (h4Res.structScore + h4Res.emaScore) / 2 : 0;

  let score = 0;
  let confidence = 0.85;
  if (d1Res && h4Res) {
    score = clamp(d1Combined * 0.55 + h4Combined * 0.45, -1, 1);
    const sameSign =
      (d1Combined > 0.15 && h4Combined > 0.15) ||
      (d1Combined < -0.15 && h4Combined < -0.15);
    const oppositeSign =
      (d1Combined > 0.25 && h4Combined < -0.25) ||
      (d1Combined < -0.25 && h4Combined > 0.25);
    confidence = sameSign ? 0.95 : oppositeSign ? 0.5 : 0.75;
  } else if (d1Res) {
    score = clamp(d1Combined, -1, 1);
    confidence = 0.7;
  } else if (h4Res) {
    score = clamp(h4Combined, -1, 1);
    confidence = 0.7;
  }

  const direction: SetupDirection = overrideDirection ?? (score >= 0 ? 'LONG' : 'SHORT');
  const div = (d1Res ? 1 : 0) + (h4Res ? 1 : 0);
  const avgStruct = ((d1Res?.structScore ?? 0) + (h4Res?.structScore ?? 0)) / div;
  const avgEma = ((d1Res?.emaScore ?? 0) + (h4Res?.emaScore ?? 0)) / div;

  return {
    id: 'htf',
    name: 'Тренд старших ТФ (H4 / D1)',
    baseWeight: 20,
    effectiveWeight: 20,
    available: true,
    score: Number(score.toFixed(3)),
    confidence: Number(confidence.toFixed(2)),
    summary:
      score > 0.25
        ? 'Старшие ТФ задают направление ЛОНГ'
        : score < -0.25
          ? 'Старшие ТФ задают направление ШОРТ'
          : 'Старшие ТФ в боковике или рассинхроне',
    criteria: [
      {
        id: 'htf-structure',
        layerId: 'htf',
        title: `Структура свингов H4 / D1 (${direction === 'LONG' ? 'Лонг' : 'Шорт'})`,
        weightPct: 10,
        status: directionalStatus(avgStruct, direction, 0.65),
        explanation: `D1: ${d1Res?.structText ?? 'нет данных'} | H4: ${h4Res?.structText ?? 'нет данных'}`,
      },
      {
        id: 'htf-ema',
        layerId: 'htf',
        title: `Выравнивание EMA 20 / 50 / 200 (${direction === 'LONG' ? 'Лонг' : 'Шорт'})`,
        weightPct: 10,
        status: directionalStatus(avgEma, direction, 0.65),
        explanation: `D1: ${d1Res?.emaText ?? 'нет данных'} | H4: ${h4Res?.emaText ?? 'нет данных'}`,
      },
    ],
  };
}

export interface StructureEvaluationOutput {
  layer: LayerResult;
  sweptLiquidity: number | null;
  bosLevel: number;
  bosConfirmed: boolean;
  refLow: number;
  refHigh: number;
  swingHigh: number;
  swingLow: number;
  atr: number;
  rangeLow: number;
  rangeHigh: number;
  posInRange: number;
  rangePct: number;
  nearestUpsideLiquidity: number;
  nearestDownsideLiquidity: number;
  zoneMarkers: ChartZoneMarker[];
}

export function evaluateStructureLayer(
  candles: Candle[],
  setupDirection: SetupDirection,
  livePrice: number,
  lastCandleClosed = false,
  timeframe: Timeframe = 'H1',
  oiHistory?: OiHistoryPoint[] | null
): StructureEvaluationOutput {
  const recent = candles.slice(-150);
  const closedCandles =
    lastCandleClosed || recent.length < 2 ? recent : recent.slice(0, -1);
  const lastClosedCandle = closedCandles[closedCandles.length - 1];

  const swingSource =
    closedCandles.length >= 10 ? closedCandles.slice(0, -1) : recent.slice(0, -1);
  const swings = findSwingPoints(swingSource, 3, 3);
  const allSwingHighs = swings.filter((s) => s.type === 'high');
  const allSwingLows = swings.filter((s) => s.type === 'low');

  // Пункт 2: только неснятые свинги ликвидности считаются активными
  const unsweptSwingHighs = allSwingHighs.filter(
    (s) => !isLevelSweptAfter(closedCandles, s.index, s.price, 'above')
  );
  const unsweptSwingLows = allSwingLows.filter(
    (s) => !isLevelSweptAfter(closedCandles, s.index, s.price, 'below')
  );

  const fallbackHigh = Math.max(...closedCandles.slice(-30).map((c) => c.high));
  const fallbackLow = Math.min(...closedCandles.slice(-30).map((c) => c.low));

  const lastSH =
    unsweptSwingHighs.length > 0
      ? unsweptSwingHighs[unsweptSwingHighs.length - 1].price
      : allSwingHighs.length > 0
        ? allSwingHighs[allSwingHighs.length - 1].price
        : fallbackHigh;
  const lastSL =
    unsweptSwingLows.length > 0
      ? unsweptSwingLows[unsweptSwingLows.length - 1].price
      : allSwingLows.length > 0
        ? allSwingLows[allSwingLows.length - 1].price
        : fallbackLow;

  const tail = recent.slice(-10);
  const priorLows = unsweptSwingLows.filter((s) => s.index < swingSource.length - 3);
  const priorHighs = unsweptSwingHighs.filter((s) => s.index < swingSource.length - 3);
  const refLow =
    priorLows.length > 0 ? priorLows[priorLows.length - 1].price : lastSL;
  const refHigh =
    priorHighs.length > 0 ? priorHighs[priorHighs.length - 1].price : lastSH;

  const sweptLowCandle = tail.find((c) => c.low < refLow && livePrice > refLow);
  const sweptHighCandle = tail.find((c) => c.high > refHigh && livePrice < refHigh);

  let sweepScore = 0;
  let sweepStatus: CriterionStatus = 'partial';
  let sweptLiquidity: number | null = null;
  let sweepExplanation = '';

  if (setupDirection === 'LONG') {
    if (sweptLowCandle && !sweptHighCandle) {
      sweepScore = 1;
      sweepStatus = 'pass';
      sweptLiquidity = refLow;
      sweepExplanation = `Снята ликвидность снизу за ${formatPrice(refLow)} с возвратом выше`;
    } else if (sweptHighCandle && !sweptLowCandle) {
      sweepScore = -0.75;
      sweepStatus = 'fail';
      sweptLiquidity = refHigh;
      sweepExplanation = `Снята противоположная ликвидность сверху (${formatPrice(refHigh)}) — риск разворота вниз`;
    } else {
      sweepExplanation = `Нет снятия неснятой ликвидности ниже ${formatPrice(refLow)} для лонга`;
    }
  } else {
    if (sweptHighCandle && !sweptLowCandle) {
      sweepScore = -1;
      sweepStatus = 'pass';
      sweptLiquidity = refHigh;
      sweepExplanation = `Снята ликвидность сверху за ${formatPrice(refHigh)} с возвратом ниже`;
    } else if (sweptLowCandle && !sweptHighCandle) {
      sweepScore = 0.75;
      sweepStatus = 'fail';
      sweptLiquidity = refLow;
      sweepExplanation = `Снята противоположная ликвидность снизу (${formatPrice(refLow)}) — риск отскока вверх`;
    } else {
      sweepExplanation = `Нет снятия неснятой ликвидности выше ${formatPrice(refHigh)} для шорта`;
    }
  }

  // BOS: закрытие за ПОСЛЕДНИМ подтверждённым свингом (снятым или нет). Раньше уровень брался только
  // среди неснятых свингов, а пробитый уровень сам считался снятым — BOS почти нельзя было засчитать.
  const lastConfirmedSH =
    allSwingHighs.length > 0 ? allSwingHighs[allSwingHighs.length - 1].price : fallbackHigh;
  const lastConfirmedSL =
    allSwingLows.length > 0 ? allSwingLows[allSwingLows.length - 1].price : fallbackLow;
  const bosLevel = setupDirection === 'LONG' ? lastConfirmedSH : lastConfirmedSL;
  const closedBeyond =
    setupDirection === 'LONG'
      ? lastClosedCandle.close > bosLevel && livePrice >= bosLevel
      : lastClosedCandle.close < bosLevel && livePrice <= bosLevel;
  const liveBreakoutUnclosed =
    !closedBeyond &&
    (setupDirection === 'LONG' ? livePrice > bosLevel : livePrice < bosLevel);

  let bosScore = 0;
  let bosStatus: CriterionStatus = 'partial';
  let bosExplanation = '';

  if (closedBeyond) {
    bosStatus = 'pass';
    bosScore = setupDirection === 'LONG' ? 1 : -1;
    bosExplanation =
      setupDirection === 'LONG'
        ? `BOS подтверждён закрытием свечи выше ${formatPrice(bosLevel)} (живая цена: ${formatPrice(livePrice)})`
        : `BOS подтверждён закрытием свечи ниже ${formatPrice(bosLevel)} (живая цена: ${formatPrice(livePrice)})`;
  } else if (liveBreakoutUnclosed) {
    bosStatus = 'partial';
    bosScore = setupDirection === 'LONG' ? 0.5 : -0.5;
    bosExplanation = `Живая цена (${formatPrice(livePrice)}) за уровнем, ждём закрытия свечи — уровень пробития: ${formatPrice(bosLevel)}`;
  } else {
    bosStatus = 'partial';
    bosScore = sweepStatus === 'pass' ? (setupDirection === 'LONG' ? 0.25 : -0.25) : 0;
    bosExplanation = `Нет закрытия за уровнем — уровень пробития: ${formatPrice(bosLevel)} (живая цена: ${formatPrice(livePrice)})`;
  }

  const rangeInfo = getRange(candles, timeframe, livePrice);
  const {
    high: rangeHigh,
    low: rangeLow,
    positionRatio: posInRange,
    positionPct: rangePct,
  } = rangeInfo;

  let zoneScore = 0;
  let zoneStatus: CriterionStatus = 'partial';
  let zoneExplanation = '';

  if (setupDirection === 'LONG') {
    if (posInRange < 0.5) {
      zoneStatus = 'pass';
      zoneScore = posInRange <= 0.35 ? 1 : 0.75;
      zoneExplanation = `Цена в зоне Discount (${rangePct}% < 50% диапазона) — благоприятно для лонга`;
    } else if (posInRange === 0.5) {
      zoneStatus = 'partial';
      zoneScore = 0;
      zoneExplanation = 'Цена в середине диапазона (50%) — нужен откат в Discount';
    } else {
      zoneStatus = 'fail';
      zoneScore = -0.75;
      zoneExplanation = `Цена в зоне Premium (${rangePct}% > 50% диапазона) — невыгодно для лонга`;
    }
  } else {
    if (posInRange > 0.5) {
      zoneStatus = 'pass';
      zoneScore = posInRange >= 0.65 ? -1 : -0.75;
      zoneExplanation = `Цена в зоне Premium (${rangePct}% > 50% диапазона) — благоприятно для шорта`;
    } else if (posInRange === 0.5) {
      zoneStatus = 'partial';
      zoneScore = 0;
      zoneExplanation = 'Цена в середине диапазона (50%) — нужен откат в Premium';
    } else {
      zoneStatus = 'fail';
      zoneScore = 0.75;
      zoneExplanation = `Цена в зоне Discount (${rangePct}% < 50% диапазона) — невыгодно для шорта`;
    }
  }

  const atrArr = calculateATR(candles, 14);
  const atr = atrArr[atrArr.length - 1] || livePrice * 0.01;

  // Активные цели берутся только по неснятым свингам ликвидности
  const upsideTargets = unsweptSwingHighs
    .map((s) => s.price)
    .filter((p) => p > livePrice * 1.002);
  const downsideTargets = unsweptSwingLows
    .map((s) => s.price)
    .filter((p) => p < livePrice * 0.998);
  // БЛИЖАЙШАЯ ликвидность: минимальный неснятый хай выше цены / максимальный неснятый лой ниже цены.
  // (Раньше брались самые ДАЛЬНИЕ уровни, что завышало R:R.)
  const nearestUpsideLiquidity =
    upsideTargets.length > 0 ? Math.min(...upsideTargets) : rangeHigh;
  const nearestDownsideLiquidity =
    downsideTargets.length > 0 ? Math.max(...downsideTargets) : rangeLow;

  const isLong = setupDirection === 'LONG';
  const stopCalc = calculateStopAndTarget({
    direction: setupDirection,
    entry: livePrice,
    swingHigh: lastSH,
    swingLow: lastSL,
    atr,
    upsideTarget: nearestUpsideLiquidity,
    downsideTarget: nearestDownsideLiquidity,
  });

  const estNetRR = stopCalc.netRR;
  const roomStatus: CriterionStatus =
    estNetRR >= 2.0 ? 'pass' : estNetRR >= 1.3 ? 'partial' : 'fail';
  const roomScore = computeRRScoreContribution(estNetRR, setupDirection);

  const score = clamp(
    sweepScore * 0.3 + bosScore * 0.35 + zoneScore * 0.2 + roomScore * 0.15,
    -1,
    1
  );
  const confidence = closedBeyond || sweepStatus === 'pass' ? 0.92 : 0.74;

  // Кластеры стопов только по неснятым свингам + модельные зоны ликвидаций по росту OI (25x/50x/100x)
  const zoneMarkers: ChartZoneMarker[] = [];

  if (unsweptSwingHighs.length > 0) {
    const topSwing = unsweptSwingHighs[unsweptSwingHighs.length - 1];
    zoneMarkers.push({
      price: Number((topSwing.price + atr * 0.35).toFixed(4)),
      label: 'КЛАСТЕР СТОПОВ / ЛИКВ. ШОРТОВ',
      kind: 'liq_short',
      swept: false,
    });
  } else if (allSwingHighs.length > 0) {
    const sweptTop = allSwingHighs[allSwingHighs.length - 1];
    zoneMarkers.push({
      price: Number((sweptTop.price + atr * 0.35).toFixed(4)),
      label: 'КЛАСТЕР СТОПОВ ШОРТОВ (снят)',
      kind: 'liq_short',
      swept: true,
    });
  }

  if (unsweptSwingLows.length > 0) {
    const botSwing = unsweptSwingLows[unsweptSwingLows.length - 1];
    zoneMarkers.push({
      price: Number((botSwing.price - atr * 0.35).toFixed(4)),
      label: 'КЛАСТЕР СТОПОВ / ЛИКВ. ЛОНГОВ',
      kind: 'liq_long',
      swept: false,
    });
  } else if (allSwingLows.length > 0) {
    const sweptBot = allSwingLows[allSwingLows.length - 1];
    zoneMarkers.push({
      price: Number((sweptBot.price - atr * 0.35).toFixed(4)),
      label: 'КЛАСТЕР СТОПОВ ЛОНГОВ (снят)',
      kind: 'liq_long',
      swept: true,
    });
  }

  const oiModelZones = buildModelLiquidationZones(closedCandles, oiHistory);
  zoneMarkers.push(...oiModelZones);

  return {
    layer: {
      id: 'structure',
      name: 'Структура и ликвидность',
      baseWeight: 20,
      effectiveWeight: 20,
      available: true,
      score: Number(score.toFixed(3)),
      confidence: Number(confidence.toFixed(2)),
      summary:
        score > 0.25
          ? 'Структура и ликвидность подтверждают лонг'
          : score < -0.25
            ? 'Структура и ликвидность подтверждают шорт'
            : 'Нет полного структурного подтверждения',
      criteria: [
        {
          id: 'struct-sweep',
          layerId: 'structure',
          title: `Снятие ликвидности (${isLong ? 'снизу' : 'сверху'})`,
          weightPct: 6,
          status: sweepStatus,
          explanation: sweepExplanation,
        },
        {
          id: 'struct-bos',
          layerId: 'structure',
          title: 'Структурный слом (BOS)',
          weightPct: 7,
          status: bosStatus,
          explanation: bosExplanation,
        },
        {
          id: 'struct-zone',
          layerId: 'structure',
          title: `Возврат в зону (${isLong ? 'Discount < 50%' : 'Premium > 50%'})`,
          weightPct: 4,
          status: zoneStatus,
          explanation: zoneExplanation,
        },
        {
          id: 'struct-room',
          layerId: 'structure',
          title: 'Простор до зоны ликвидности (R:R ≥ 1:2)',
          weightPct: 3,
          status: roomStatus,
          explanation: `Цель ${formatPrice(stopCalc.takeProfit)} — R:R с учётом комиссий 1:${estNetRR.toFixed(
            2
          )}${estNetRR > MAX_SCORED_RR ? ' (бонус ограничен на R:R = 3)' : ''}`,
        },
      ],
    },
    sweptLiquidity,
    bosLevel,
    bosConfirmed: closedBeyond,
    refLow,
    refHigh,
    swingHigh: lastSH,
    swingLow: lastSL,
    atr,
    rangeLow,
    rangeHigh,
    posInRange,
    rangePct,
    nearestUpsideLiquidity,
    nearestDownsideLiquidity,
    zoneMarkers,
  };
}

// ---------------------------------------------------------------------------
// Моментум: все оценки ЗНАКОВЫЕ (лонг +, шорт −) и не зависят от выбранного направления сетапа.
// Статусы pass/partial/fail для интерфейса считаются относительно направления уже ПОСЛЕ расчёта.
// (Раньше одни и те же состояния давали +0.25 при лонге и −0.25 при шорте — «подтверждали» любое
// выбранное направление, а RSI имел разрывы: RSI 67 → +0.75 «против», RSI 69 → −0.4 «за».)
// ---------------------------------------------------------------------------
function statusFromAligned(aligned: number, passAt: number, failBelow = -0.25): CriterionStatus {
  if (aligned >= passAt) return 'pass';
  if (aligned > failBelow) return 'partial';
  return 'fail';
}

/** Непрерывная функция: линейный рост от 50, сила гасится на экстремумах (|RSI-50| > 25). */
export function signedRsiScore(rsi: number): number {
  const dev = rsi - 50;
  const raw = clamp(dev / 20, -1, 1);
  const exhaustion = 1 - 0.5 * clamp((Math.abs(dev) - 25) / 10, 0, 1);
  return raw * exhaustion;
}

/** Симметрично: знак гистограммы важнее (0.65), её динамика вторична (0.35). */
export function signedMacdScore(hist: number, prevHist: number): number {
  const sgn = (x: number) => (x > 0 ? 1 : x < 0 ? -1 : 0);
  return 0.65 * sgn(hist) + 0.35 * sgn(hist - prevHist);
}

/** Расстояние до VWAP в единицах ATR; при нездоровой волатильности сигнал ослабляется. */
export function signedVwapScore(diffAtr: number, volHealthy: boolean): number {
  const raw = clamp(diffAtr / 0.8, -1, 1);
  return volHealthy ? raw : raw * 0.6;
}

export function evaluateMomentumLayer(
  candles: Candle[],
  setupDirection: SetupDirection,
  livePrice: number
): { layer: LayerResult; vwap: number } {
  const closes = candles.map((c) => c.close);
  const lastIdx = closes.length - 1;
  const isLong = setupDirection === 'LONG';
  const dirSign = isLong ? 1 : -1;
  const dirLabel = isLong ? 'Лонг' : 'Шорт';

  // --- RSI
  const rsi = calculateRSI(closes, 14)[lastIdx] ?? 50;
  const rsiScore = signedRsiScore(rsi);
  const rsiAligned = rsiScore * dirSign;
  const rsiTone = rsiScore >= 0.5 ? 'бычий импульс' : rsiScore <= -0.5 ? 'медвежий импульс' : 'импульс слабый';
  const rsiExtreme = Math.abs(rsi - 50) > 25 ? ', экстремум — сила сигнала снижена' : '';
  const rsiStatus = statusFromAligned(rsiAligned, 0.5);
  const rsiExp = `RSI(14) = ${rsi.toFixed(1)} — ${rsiTone}${rsiExtreme}`;

  // --- MACD
  const macdArr = calculateMACD(closes);
  const curMacd = macdArr[lastIdx];
  const prevMacd = macdArr[Math.max(0, lastIdx - 1)];
  let macdScore = 0;
  let macdStatus: CriterionStatus = 'partial';
  let macdExp = 'MACD около нуля';
  if (curMacd && prevMacd) {
    macdScore = signedMacdScore(curMacd.histogram, prevMacd.histogram);
    macdStatus = statusFromAligned(macdScore * dirSign, 0.9);
    const hPos = curMacd.histogram > 0;
    const hNeg = curMacd.histogram < 0;
    const rising = curMacd.histogram > prevMacd.histogram;
    const falling = curMacd.histogram < prevMacd.histogram;
    if (hPos && rising) macdExp = 'Гистограмма MACD > 0 и растёт (бычий импульс)';
    else if (hNeg && falling) macdExp = 'Гистограмма MACD < 0 и падает (медвежий импульс)';
    else if (hPos && falling) macdExp = 'Гистограмма MACD > 0, но слабеет — бычий импульс затухает';
    else if (hNeg && rising) macdExp = 'Гистограмма MACD < 0, но растёт — медвежий импульс затухает';
  }

  // --- VWAP + режим ATR
  const vwap = calculateRollingVWAP(candles, 24);
  const vwapDiffPct = vwap > 0 ? ((livePrice - vwap) / vwap) * 100 : 0;
  const atrArr = calculateATR(candles, 14);
  const curAtr = atrArr[lastIdx] || 0;
  const avgAtr =
    atrArr.slice(-50).reduce((acc, v) => acc + v, 0) / Math.max(1, atrArr.slice(-50).length);
  const atrRatio = avgAtr > 0 ? curAtr / avgAtr : 1;
  const volHealthy = atrRatio >= 0.65 && atrRatio <= 2.2;
  const diffAtr = curAtr > 0 ? (livePrice - vwap) / curAtr : vwapDiffPct / 0.5;
  const vwapScore = vwap > 0 ? signedVwapScore(diffAtr, volHealthy) : 0;
  const vwapStatus = statusFromAligned(vwapScore * dirSign, 0.5);

  const score = clamp(rsiScore * 0.35 + macdScore * 0.4 + vwapScore * 0.25, -1, 1);
  return {
    layer: {
      id: 'momentum',
      name: 'Моментум и волатильность',
      baseWeight: 10,
      effectiveWeight: 10,
      available: true,
      score: Number(score.toFixed(3)),
      confidence: volHealthy ? 0.9 : 0.65,
      summary:
        score > 0.25
          ? 'Моментум подтверждает движение вверх'
          : score < -0.25
            ? 'Моментум подтверждает движение вниз'
            : 'Импульс нейтральный или смешанный',
      criteria: [
        {
          id: 'mom-rsi',
          layerId: 'momentum',
          title: `Режим моментума RSI (14) (${dirLabel})`,
          weightPct: 3.5,
          status: rsiStatus,
          explanation: rsiExp,
        },
        {
          id: 'mom-macd',
          layerId: 'momentum',
          title: `Импульс MACD (12/26/9) (${dirLabel})`,
          weightPct: 3.5,
          status: macdStatus,
          explanation: macdExp,
        },
        {
          id: 'mom-vwap-atr',
          layerId: 'momentum',
          title: `Позиция к VWAP и режим ATR (${dirLabel})`,
          weightPct: 3,
          status: vwapStatus,
          explanation: `Живая цена ${vwapDiffPct >= 0 ? 'выше' : 'ниже'} VWAP (${formatPrice(
            vwap
          )}) на ${Math.abs(vwapDiffPct).toFixed(2)}%, ATR ${atrRatio.toFixed(2)}x от нормы`,
        },
      ],
    },
    vwap,
  };
}
