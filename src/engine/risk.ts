import {
  MAX_SCORED_RR,
  MIN_STOP_ATR_MULT,
  NARROW_STOP_RR_WARNING,
  SLIPPAGE_RATE,
  STOP_ATR_BUFFER_K,
  TAKER_FEE_RATE,
} from '@/config/setupConfig';
import { SetupDirection } from '@/types/setup';

export function calculateNetRR(
  entry: number,
  stopLoss: number,
  takeProfit: number
): { grossRR: number; netRR: number; costShareOfRiskPct: number } {
  const riskDist = Math.abs(entry - stopLoss);
  const rewardDist = Math.abs(takeProfit - entry);
  if (riskDist <= 0 || entry <= 0) {
    return { grossRR: 0, netRR: 0, costShareOfRiskPct: 100 };
  }

  const grossRR = Number((rewardDist / riskDist).toFixed(2));
  const entryCost = entry * (TAKER_FEE_RATE + SLIPPAGE_RATE);
  const tpExitCost = takeProfit * (TAKER_FEE_RATE + SLIPPAGE_RATE);
  const slExitCost = stopLoss * (TAKER_FEE_RATE + SLIPPAGE_RATE);

  const roundTripStopCost = entryCost + slExitCost;
  const netReward = Math.max(0, rewardDist - entryCost - tpExitCost);
  const netRisk = riskDist + roundTripStopCost;
  const netRR = netRisk > 0 ? Number((netReward / netRisk).toFixed(2)) : 0;
  const costShareOfRiskPct =
    netRisk > 0 ? Number(((roundTripStopCost / netRisk) * 100).toFixed(2)) : 100;

  return { grossRR, netRR, costShareOfRiskPct };
}

export function calculateStopAndTarget(params: {
  direction: SetupDirection;
  entry: number;
  swingHigh: number;
  swingLow: number;
  atr: number;
  upsideTarget: number;
  downsideTarget: number;
}) {
  const { direction, entry, swingHigh, swingLow, atr, upsideTarget, downsideTarget } = params;
  const roundTripCostApprox = entry * 2 * (TAKER_FEE_RATE + SLIPPAGE_RATE);
  const minCostValidStopDist = roundTripCostApprox * 3.01;
  const minStopDist = Math.max(MIN_STOP_ATR_MULT * atr, minCostValidStopDist);

  const stopLoss =
    direction === 'LONG'
      ? Math.min(swingLow - STOP_ATR_BUFFER_K * atr, entry - minStopDist)
      : Math.max(swingHigh + STOP_ATR_BUFFER_K * atr, entry + minStopDist);

  const takeProfit =
    direction === 'LONG'
      ? Math.max(upsideTarget, entry + atr * 1.2)
      : Math.min(downsideTarget, entry - atr * 1.2);

  const { grossRR, netRR, costShareOfRiskPct } = calculateNetRR(entry, stopLoss, takeProfit);
  const narrowStopWarning = costShareOfRiskPct > 25;

  return {
    stopLoss,
    takeProfit,
    grossRR,
    netRR,
    narrowStopWarning,
  };
}

export function computeRRScoreContribution(
  netRR: number,
  direction: SetupDirection
): number {
  const cappedRR = Math.min(Math.max(0, netRR), MAX_SCORED_RR);
  const isLong = direction === 'LONG';
  if (cappedRR >= 2.0) {
    // Плавная шкала от 0.70 при R:R=2.0 до максимума 0.85 при R:R=3.0 (выше 3.0 не растёт)
    const bonus = ((cappedRR - 2.0) / (MAX_SCORED_RR - 2.0)) * 0.15;
    const mag = Number((0.7 + bonus).toFixed(4));
    return isLong ? mag : -mag;
  }
  if (cappedRR >= 1.3) return 0;
  return isLong ? -0.4 : 0.4;
}

export function calculatePositionRisk(
  depositUsd: number,
  riskPct: number,
  entry: number,
  stopLoss: number,
  takeProfit: number
) {
  const riskUsd = Math.max(0, depositUsd * (riskPct / 100));
  const stopDist = Math.abs(entry - stopLoss);
  const stopPct = entry > 0 ? stopDist / entry : 0;

  const positionNotionalUsd = stopPct > 0 ? riskUsd / stopPct : 0;
  const positionQty = entry > 0 ? positionNotionalUsd / entry : 0;

  const commissionUsd = positionNotionalUsd * TAKER_FEE_RATE * 2;
  const slippageUsd = positionNotionalUsd * SLIPPAGE_RATE * 2;
  const commissionShareOfRiskPct =
    riskUsd > 0 ? Number(((commissionUsd / riskUsd) * 100).toFixed(1)) : 0;

  const rewardDist = Math.abs(takeProfit - entry);
  const grossRewardUsd = positionQty * rewardDist;
  const netRewardUsd = Math.max(0, grossRewardUsd - commissionUsd - slippageUsd);

  return {
    riskUsd,
    positionNotionalUsd,
    positionQty,
    commissionUsd,
    slippageUsd,
    commissionShareOfRiskPct,
    netRewardUsd,
  };
}
export function evaluateEntryScenarioRule(params: {
  id: 1 | 2 | 3;
  name: string;
  direction: SetupDirection;
  entryPrice: number;
  stopLoss: number;
  takeProfit: number;
}) {
  const { grossRR, netRR, costShareOfRiskPct } = calculateNetRR(
    params.entryPrice,
    params.stopLoss,
    params.takeProfit
  );
  const reasons: string[] = [];
  if (netRR < 2.0) {
    reasons.push(`R:R ${netRR.toFixed(2)} (< 2.00)`);
  }
  if (costShareOfRiskPct > 25) {
    reasons.push(`стоп слишком узкий: издержки ${costShareOfRiskPct.toFixed(1)}% риска (> 25%)`);
  }
  return {
    ...params,
    grossRR,
    netRR,
    costShareOfRiskPct,
    passed: reasons.length === 0,
    rejectReason: reasons.length > 0 ? `не проходит: ${reasons.join('; ')}` : null,
  };
}
