import {
  BacktestMode,
  CalculationBreakdown,
  HistoricalBucketStat,
  HistoricalLookupInfo,
  LayerContribution,
  MarketBundle,
  SetupDirection,
  SetupEvaluation,
  StoredCalibration,
  TradeLevels,
  VerdictType,
} from '@/types/setup';
import { buildMarketContext } from './context';
import { evaluateDerivativesLayer } from './derivatives';
import { formatPrice } from './indicators';
import { getCandleCloseTimeSec, timeframeToSeconds } from './timeframe';
import {
  evaluateHTFLayer,
  evaluateMomentumLayer,
  evaluateStructureLayer,
} from './layers';
import { buildHistoricalKlineOrderFlow, evaluateOrderFlowLayer } from './orderflow';
import { calculateStopAndTarget, evaluateEntryScenarioRule } from './risk';
import { buildStage27SetupOverlay } from './stage27Integration';
import type { EvaluationMode, Stage27Calibration } from './stage27Fixes';

export function getProbabilityBucket(prob: number): '50-60' | '60-70' | '70-80' | '80+' {
  if (prob >= 80) return '80+';
  if (prob >= 70) return '70-80';
  if (prob >= 60) return '60-70';
  return '50-60';
}

export function buildScenarioString(params: {
  conditionPrefix: string;
  hypotheticalEntry: number;
  direction: SetupDirection;
  swingHigh: number;
  swingLow: number;
  atr: number;
  upsideTarget: number;
  downsideTarget: number;
}): string {
  const {
    conditionPrefix,
    hypotheticalEntry,
    direction,
    swingHigh,
    swingLow,
    atr,
    upsideTarget,
    downsideTarget,
  } = params;

  const sim = calculateStopAndTarget({
    direction,
    entry: hypotheticalEntry,
    swingHigh,
    swingLow,
    atr,
    upsideTarget,
    downsideTarget,
  });

  const warningPart = sim.narrowStopWarning ? ' — проверь стоп: слишком узкий' : '';

  return `${conditionPrefix}: вход $${formatPrice(hypotheticalEntry)}, стоп $${formatPrice(
    sim.stopLoss
  )}, тейк $${formatPrice(sim.takeProfit)}, R:R с комиссиями 1:${sim.netRR.toFixed(
    2
  )}${warningPart}`;
}

function filterClosedCandlesAsOf(
  candles: MarketBundle['h4Candles'],
  tf: 'H1' | 'H4' | 'D1',
  cutoffSec: number
) {
  if (!candles || candles.length === 0) return null;
  const tfSec = timeframeToSeconds(tf);
  const closed = candles.filter((c) => getCandleCloseTimeSec(c.time, tfSec) <= cutoffSec);
  return closed.length > 0 ? closed : null;
}

export function evaluateSetup(
  bundle: MarketBundle,
  nowUtcMs = Date.now()
): SetupEvaluation {
  const {
    symbol,
    timeframe,
    targetCandles,
    h1Candles,
    h4Candles,
    d1Candles,
    lastCandleClosed = false,
    wsConnected = true,
    oiHistory = null,
    liquidationEvents = [],
    derivatives,
    orderFlow,
    evaluationMode,
    calibration,
    calibrationBuckets,
  } = bundle;

  const isStale = wsConnected === false;
  const livePrice = bundle.livePrice ?? targetCandles[targetCandles.length - 1].close;

  // ВЕРДИКТ считается ТОЛЬКО по закрытым свечам (так же, как в бэктесте): формирующаяся свеча
  // отбрасывается, цена скоринга = close последней закрытой свечи. Живая цена нужна только для
  // уровней входа/стопа/тейка и R:R. Иначе RSI/MACD/VWAP «перерисовываются» внутри свечи и
  // live-вердикт не совпадает с тем, что проверялось на истории.
  const signalCandles =
    lastCandleClosed || targetCandles.length < 2 ? targetCandles : targetCandles.slice(0, -1);
  const signalPrice = signalCandles[signalCandles.length - 1].close;

  const prevBarClose =
    signalCandles.length >= 4
      ? signalCandles[signalCandles.length - 4].close
      : signalCandles[0].open;
  const recentPriceChangePct =
    prevBarClose > 0 ? ((signalPrice - prevBarClose) / prevBarClose) * 100 : 0;

  // ПОТОК ОРДЕРОВ: в скор входит только CVD/Taker Buy-Sell по закрытым свечам (klines[9]) — тот же источник
  // и та же формула, что в бэктесте. Живые стакан и крупные сделки (WebSocket) показываются как информация
  // с весом 0: на истории они не проверялись, поэтому в скор не входят.
  const klineFlow = buildHistoricalKlineOrderFlow(signalCandles, timeframe);
  const scoredFlow = klineFlow ?? (orderFlow && orderFlow.available ? orderFlow : null);
  const infoFlow = orderFlow && orderFlow.available && !orderFlow.historicalKlineOnly ? orderFlow : null;

  // Определяем активный режим: если не задан явно, в live 'full' когда есть данные деривативов и потока ордеров
  const hasFullData =
    Boolean(derivatives && (derivatives.fundingRate !== null || derivatives.openInterest !== null)) &&
    Boolean(scoredFlow && scoredFlow.available);
  const activeMode: BacktestMode =
    evaluationMode ?? (hasFullData ? 'full' : 'price_only');

  const lastSignalBar = signalCandles[signalCandles.length - 1];
  const cutoffSec = getCandleCloseTimeSec(lastSignalBar.time, timeframeToSeconds(timeframe));

  const closedH4Candles = filterClosedCandlesAsOf(h4Candles, 'H4', cutoffSec);
  const closedD1Candles = filterClosedCandlesAsOf(d1Candles, 'D1', cutoffSec);
  const closedOiHistory =
    oiHistory && oiHistory.length > 0
      ? oiHistory.filter((p) => p.time <= cutoffSec)
      : oiHistory;

  // Структура зависит от направления (сторона снятия ликвидности, цель R:R). Чтобы оценка не
  // «подтверждала» заранее выбранное направление, считаем её для ОБЕИХ сторон и берём среднее.
  const structLong = evaluateStructureLayer(
    signalCandles, 'LONG', signalPrice, true, timeframe, closedOiHistory
  );
  const structShort = evaluateStructureLayer(
    signalCandles, 'SHORT', signalPrice, true, timeframe, closedOiHistory
  );
  const structNeutralScore = Number(
    ((structLong.layer.score + structShort.layer.score) / 2).toFixed(3)
  );
  const structNeutralConf = Number(
    ((structLong.layer.confidence + structShort.layer.confidence) / 2).toFixed(2)
  );
  const pickStruct = (d: SetupDirection) => {
    const o = d === 'LONG' ? structLong : structShort;
    return {
      ...o,
      layer: { ...o.layer, score: structNeutralScore, confidence: structNeutralConf },
    };
  };

  // Все слои отдают ЗНАКОВЫЙ скор (лонг +, шорт −), не зависящий от направления.
  // Направление нужно только для подписей/статусов критериев в интерфейсе.
  const assemble = (direction: SetupDirection) => {
    const htfLayer = evaluateHTFLayer(closedH4Candles, closedD1Candles, direction);
    const structOut = pickStruct(direction);
    const momOut = evaluateMomentumLayer(signalCandles, direction, signalPrice);

    // В режиме Price-only деривативы и поток ордеров не используются и нули не подставляются
    const derivOut =
      activeMode === 'price_only'
        ? {
            layer: {
              id: 'derivatives' as const,
              name: 'Деривативы (отключено в Price-only)',
              baseWeight: 15,
              effectiveWeight: 0,
              available: false,
              score: 0,
              confidence: 0,
              summary: 'режим Price-only',
              criteria: [],
            },
            conflictNote: null,
            funding8hPct: null,
          }
        : evaluateDerivativesLayer(derivatives, direction, recentPriceChangePct, nowUtcMs);

    const orderFlowLayer =
      activeMode === 'price_only'
        ? {
            id: 'orderflow' as const,
            name: 'Поток ордеров (отключено в Price-only)',
            baseWeight: 15,
            effectiveWeight: 0,
            available: false,
            score: 0,
            confidence: 0,
            summary: 'режим Price-only',
            criteria: [],
          }
        : evaluateOrderFlowLayer(scoredFlow, direction, infoFlow);

    const rawLayers = [htfLayer, structOut.layer, momOut.layer, derivOut.layer, orderFlowLayer];

    const activeWeightSum = rawLayers
      .filter((l) => l.available)
      .reduce((sum, l) => sum + l.baseWeight, 0);

    const layers = rawLayers.map((layer) => {
      if (!layer.available || activeWeightSum === 0) {
        return { ...layer, effectiveWeight: 0 };
      }
      const normalized = Number(((layer.baseWeight / activeWeightSum) * 100).toFixed(1));
      const scaleFactor = normalized / layer.baseWeight;
      return {
        ...layer,
        effectiveWeight: normalized,
        criteria: layer.criteria.map((c) => ({
          ...c,
          weightPct: Number((c.weightPct * scaleFactor).toFixed(1)),
        })),
      };
    });

    const activeLayers = layers.filter((l) => l.available);
    let rawLongMass = 0;
    let rawShortMass = 0;

    const layerContributions: LayerContribution[] = layers.map((l) => {
      if (!l.available) {
        return {
          layerId: l.id,
          name: l.name,
          available: false,
          score: 0,
          confidence: 0,
          effectiveWeight: 0,
          contributionPct: 0,
        };
      }
      const w = l.effectiveWeight / 100;
      const contrib = l.score * l.confidence * w;
      if (contrib > 0) rawLongMass += contrib;
      if (contrib < 0) rawShortMass += Math.abs(contrib);
      return {
        layerId: l.id,
        name: l.name,
        available: true,
        score: l.score,
        confidence: l.confidence,
        effectiveWeight: l.effectiveWeight,
        contributionPct: Number((contrib * 100).toFixed(1)),
      };
    });

    return {
      htfLayer, structOut, momOut, derivOut, orderFlowLayer,
      layers, activeLayers, layerContributions, rawLongMass, rawShortMass,
    };
  };

  let asm = assemble('LONG');
  const maxScore = Math.max(...asm.activeLayers.map((l) => l.score));
  const minScore = Math.min(...asm.activeLayers.map((l) => l.score));
  const hasConflict = maxScore > 0.25 && minScore < -0.25;

  const conflictPenaltyFactor = hasConflict ? 0.45 : 0;
  const adjLong = asm.rawLongMass * (1 - conflictPenaltyFactor);
  const adjShort = asm.rawShortMass * (1 - conflictPenaltyFactor);
  const neutralPool = Math.max(0.04, 1 - adjLong - adjShort);
  const totalPool = adjLong + adjShort + neutralPool;

  const longProb = Math.round((adjLong / totalPool) * 100);
  const shortProb = Math.round((adjShort / totalPool) * 100);
  const neutralProb = Math.max(0, 100 - longProb - shortProb);

  // Направление = знак суммы слоёв (а не выбор по старшему ТФ с последующим «подтверждением»).
  const candidateDirection: SetupDirection = longProb >= shortProb ? 'LONG' : 'SHORT';
  const setupDirection: SetupDirection = candidateDirection;
  if (candidateDirection === 'SHORT') asm = assemble('SHORT'); // только ради подписей/статусов
  const { structOut, momOut, derivOut, layers, layerContributions, rawLongMass, rawShortMass } = asm;
  const probability = candidateDirection === 'LONG' ? longProb : shortProb;

  // Калибровка применяется только если режим калибровки совпадает с текущим активным режимом!
  let historicalLookup: HistoricalLookupInfo | null = null;
  let calibratedProbability: number | null = null;
  let calibrationModeNote: string | null = null;

  const effectiveCalibration: StoredCalibration | null =
    calibration ??
    (calibrationBuckets && calibrationBuckets.length > 0
      ? { mode: activeMode, buckets: calibrationBuckets, trainedAt: nowUtcMs }
      : null);

  if (effectiveCalibration) {
    if (effectiveCalibration.mode !== activeMode) {
      calibrationModeNote = `Калибровка обучена на режиме «${
        effectiveCalibration.mode === 'price_only' ? 'Price-only' : 'Full'
      }» и не применяется к текущему режиму «${
        activeMode === 'price_only' ? 'Price-only' : 'Full'
      }»`;
    } else {
      const bucketKey = getProbabilityBucket(probability);
      const matched: HistoricalBucketStat | undefined =
        probability >= 50
          ? effectiveCalibration.buckets.find((b) => b.bucket === bucketKey)
          : undefined; // скор < 50 не относим к корзине «50-60»
      if (matched) {
        const hasEnough = matched.count >= 30;
        historicalLookup = {
          bucket: bucketKey,
          sampleSize: matched.count,
          empiricalWinRatePct: hasEnough ? matched.winRatePct : null,
          calibratedProbPct: hasEnough ? matched.calibratedPct : null,
          overconfident: hasEnough && matched.winRatePct + 5 < probability,
        };
        if (hasEnough) {
          calibratedProbability = matched.calibratedPct;
          calibrationModeNote = `Калибровка применена (режим ${
            activeMode === 'price_only' ? 'Price-only' : 'Full'
          })`;
        } else {
          calibrationModeNote = `Недостаточно сделок для калибровки в корзине ${bucketKey}% (n=${matched.count} < 30)`;
        }
      }
    }
  }

  const isCalibrated = calibratedProbability !== null;

  const entry = livePrice;
  const stopTarget = calculateStopAndTarget({
    direction: candidateDirection,
    entry,
    swingHigh: structOut.swingHigh,
    swingLow: structOut.swingLow,
    atr: structOut.atr,
    upsideTarget: structOut.nearestUpsideLiquidity,
    downsideTarget: structOut.nearestDownsideLiquidity,
  });

  const riskDist = Math.abs(entry - stopTarget.stopLoss);
  const rewardDist = Math.abs(stopTarget.takeProfit - entry);

  const levels: TradeLevels = {
    entry,
    stopLoss: stopTarget.stopLoss,
    takeProfit: stopTarget.takeProfit,
    rr: stopTarget.netRR,
    grossRR: stopTarget.grossRR,
    narrowStopWarning: stopTarget.narrowStopWarning,
    swingHigh: structOut.swingHigh,
    swingLow: structOut.swingLow,
    riskPct: Number(((riskDist / entry) * 100).toFixed(2)),
    rewardPct: Number(((rewardDist / entry) * 100).toFixed(2)),
    sweptLiquidity: structOut.sweptLiquidity,
    bosLevel: structOut.bosLevel,
    atr: structOut.atr,
    zoneMarkers: structOut.zoneMarkers,
  };

  const vetoReasons: string[] = [];
  if (isStale) {
    vetoReasons.push('Потеряно соединение WebSocket — данные устарели, сигнал заблокирован');
  }
  if (derivOut.conflictNote) {
    vetoReasons.push(derivOut.conflictNote);
  }
  if (hasConflict) {
    vetoReasons.push(
      'Конфликт слоёв (разнонаправленные сигналы > 0.25 и < −0.25) → штраф 45% и вето «ЖДАТЬ»'
    );
  }
  if (stopTarget.netRR < 2.0) {
    vetoReasons.push(
      `Недостаточный R:R с учётом комиссий (1:${stopTarget.netRR.toFixed(2)} < 1:2) → вето «ЖДАТЬ»`
    );
  }

  let verdict: VerdictType = 'WAIT';
  let verdictLabel = 'ЖДАТЬ';
  let actionHint = 'Ожидание более чистого сетапа';

  if (isStale) {
    verdict = 'WAIT';
    verdictLabel = 'ЖДАТЬ — данные устарели';
    actionHint = 'Соединение WebSocket прервано — расчёт сигнала приостановлен до восстановления потока';
  } else if (hasConflict) {
    actionHint = 'Конфликт слоёв: сигналы ТФ, деривативов и индикаторов противоречат друг другу';
  } else if (stopTarget.netRR < 2.0) {
    actionHint = `Недостаточный R:R с учётом комиссий (1:${stopTarget.netRR.toFixed(2)} < 1:2) до ближайшей зоны ликвидности`;
  } else if (probability >= 70) {
    verdict = candidateDirection;
    verdictLabel = candidateDirection === 'LONG' ? 'ЛОНГ' : 'ШОРТ';
    actionHint = 'Заходить по плану: скор ≥ 70%, конфликт отсутствует, R:R с комиссиями ≥ 1:2';
  } else if (probability >= 50) {
    actionHint = 'Ждать подтверждения (скор 50–70% — не хватает импульса/структуры)';
  } else {
    actionHint = 'Скор < 50%: преимущества на стороне сетапа нет';
  }

  const calcBreakdown: CalculationBreakdown = {
    formulaText:
      activeMode === 'price_only'
        ? 'Режим Price-only (62.5% веса: HTF + Структура + Моментум → 100% активных); нули за деривативы не подставляются'
        : 'Режим Full (HTF + Структура + Моментум + Деривативы + Поток ордеров → 100% активных); Итог = Нормировка(Σ Вкладов × (1 − Штраф_конфликта))',
    reservedPhase3Pct: 20,
    layerContributions,
    rawLongPct: Number((rawLongMass * 100).toFixed(1)),
    rawShortPct: Number((rawShortMass * 100).toFixed(1)),
    conflictPenaltyPct: Math.round(conflictPenaltyFactor * 100),
    vetoReasons,
    derivativesConflictNote: derivOut.conflictNote,
    finalLongPct: longProb,
    finalShortPct: shortProb,
    finalNeutralPct: neutralProb,
  };

  const baseContext = buildMarketContext(
    targetCandles,
    h1Candles,
    h4Candles,
    d1Candles,
    nowUtcMs,
    timeframe,
    livePrice,
    lastCandleClosed
  );
  const isLongEval = setupDirection === 'LONG';
  const safeAtr = Math.max(structOut.atr, livePrice * 0.001);
  const rawScenariosA4: Array<{
    id: 1 | 2 | 3;
    name: string;
    entryPrice: number;
    stopLoss: number;
    takeProfit: number;
  }> = [
    {
      id: 1,
      name: '\u0421\u0446\u0435\u043d\u0430\u0440\u0438\u0439 1: \u0411\u0430\u0437\u043e\u0432\u044b\u0439 \u043e\u0442 \u0442\u0435\u043a\u0443\u0449\u0435\u0439 \u0437\u043e\u043d\u044b',
      entryPrice: livePrice,
      stopLoss: levels.stopLoss,
      takeProfit: levels.takeProfit,
    },
    {
      id: 2,
      name: '\u0421\u0446\u0435\u043d\u0430\u0440\u0438\u0439 2: \u041f\u0440\u043e\u0431\u043e\u0439 BOS',
      entryPrice: structOut.bosLevel,
      stopLoss: isLongEval
        ? structOut.swingLow - 0.5 * safeAtr
        : structOut.swingHigh + 0.5 * safeAtr,
      takeProfit: isLongEval
        ? structOut.nearestUpsideLiquidity
        : structOut.nearestDownsideLiquidity,
    },
    {
      id: 3,
      name: '\u0421\u0446\u0435\u043d\u0430\u0440\u0438\u0439 3: \u0417\u0430\u043a\u0440\u0435\u043f\u043b\u0435\u043d\u0438\u0435 \u0437\u0430 VWAP',
      entryPrice: momOut.vwap,
      stopLoss: isLongEval
        ? structOut.swingLow - 1.0 * safeAtr
        : structOut.swingHigh + 1.0 * safeAtr,
      takeProfit: levels.takeProfit,
    },
  ];

  const evaluatedScenariosA4 = rawScenariosA4.map((sc) =>
    evaluateEntryScenarioRule({
      id: sc.id,
      name: sc.name,
      direction: setupDirection,
      entryPrice: Number(sc.entryPrice.toFixed(6)),
      stopLoss: Number(sc.stopLoss.toFixed(6)),
      takeProfit: Number(sc.takeProfit.toFixed(6)),
    })
  );
  const passedScenariosA4 = evaluatedScenariosA4.filter((s) => s.passed);
  const finalEntryConditionsA4 =
    passedScenariosA4.length > 0
      ? passedScenariosA4.map(
          (s) =>
            `${s.name}: \u0432\u0445\u043e\u0434 ${formatPrice(s.entryPrice)}, \u0441\u0442\u043e\u043f ${formatPrice(s.stopLoss)}, \u0442\u0435\u0439\u043a ${formatPrice(s.takeProfit)} (R:R 1:${s.netRR.toFixed(2)}, \u0438\u0437\u0434\u0435\u0440\u0436\u043a\u0438 ${s.costShareOfRiskPct.toFixed(1)}% \u0440\u0438\u0441\u043a\u0430)`
        )
      : ['\u041d\u0435\u0442 \u0441\u0446\u0435\u043d\u0430\u0440\u0438\u044f, \u043f\u0440\u043e\u0445\u043e\u0434\u044f\u0449\u0435\u0433\u043e \u043f\u0440\u0430\u0432\u0438\u043b\u0430. \u0416\u0434\u0430\u0442\u044c \u0441\u043c\u0435\u043d\u044b \u043a\u043e\u043d\u0442\u0435\u043a\u0441\u0442\u0430'];

  return {
    symbol,
    timeframe,
    timestamp: nowUtcMs,
    currentPrice: livePrice,
    priceChange24hPct: bundle.priceChange24hPct,
    setupDirection,
    verdict,
    verdictLabel,
    actionHint,
    isStale,
    activeMode,
    isCalibrated,
    calibrationModeNote,
    probability,
    calibratedProbability,
    longProb,
    shortProb,
    neutralProb,
    hasConflict,
    layers,
    chain: layers.flatMap((l) => l.criteria),
    levels,
    context: {
      ...baseContext,
      fundingRatePct: derivOut.funding8hPct,
      oiChangePct: derivatives?.oiChangePct ?? null,
      longShortRatio: derivatives?.longShortRatio ?? null,
      fundingUpdatedAt: derivatives?.fundingUpdatedAt ?? null,
      oiUpdatedAt: derivatives?.oiUpdatedAt ?? null,
      lsUpdatedAt: derivatives?.lsUpdatedAt ?? null,
    },
    candles: targetCandles,
    liquidationEvents,
    calcBreakdown,
    entryConditions: finalEntryConditionsA4,
    entryScenarios: evaluatedScenariosA4,
    historicalLookup,
  };
}
