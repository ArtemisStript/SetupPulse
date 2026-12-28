'use client';

import React, { useState } from 'react';
import { AlertTriangle, Calculator } from 'lucide-react';
import { formatPrice } from '@/engine/indicators';
import { calculatePositionRisk } from '@/engine/risk';
import { TradeLevels, VerdictType } from '@/types/setup';

interface PositionCalcProps {
  levels: TradeLevels | null;
  symbol: string;
  verdict: VerdictType;
}

export function PositionCalc({ levels, symbol, verdict }: PositionCalcProps) {
  const [deposit, setDeposit] = useState<string>('1000');
  const [riskPct, setRiskPct] = useState<string>('1');

  if (!levels) return null;

  const depNum = Math.max(0, Number(deposit) || 0);
  const riskNum = Math.max(0, Number(riskPct) || 0);
  const calc = calculatePositionRisk(
    depNum,
    riskNum,
    levels.entry,
    levels.stopLoss,
    levels.takeProfit
  );

  const baseAsset = symbol.replace(/USDT$/, '');

  return (
    <div className="space-y-4 rounded-2xl border border-border-subtle bg-bg-secondary p-5">
      <div className="flex items-center justify-between gap-2">
        <div className="flex min-w-0 items-center gap-1.5">
          <Calculator className="h-4 w-4 shrink-0 text-emerald-400" />
          <h2 className="whitespace-nowrap text-sm font-bold text-white sm:text-base">
            Уровни и расчёт риска
          </h2>
        </div>
        <span
          className={`shrink-0 whitespace-nowrap rounded-lg px-2 py-1 text-[11px] font-bold tabular-nums ${
            levels.rr >= 2
              ? 'bg-emerald-500/15 text-emerald-400'
              : 'bg-amber-500/15 text-amber-300'
          }`}
        >
          R:R с учётом комиссий 1:{levels.rr.toFixed(2)}
        </span>
      </div>

      {levels.narrowStopWarning && (
        <div className="flex items-center gap-2 rounded-xl border border-amber-500/40 bg-amber-500/10 px-3.5 py-2.5 text-xs font-semibold text-amber-300">
          <AlertTriangle className="h-4 w-4 shrink-0 text-amber-400" />
          <span>проверь стоп: слишком узкий ({'R:R > 4'})</span>
        </div>
      )}

      <div className="grid grid-cols-3 gap-2.5 text-xs tabular-nums">
        <div className="rounded-xl border border-border-subtle bg-bg-card p-3">
          <div className="text-slate-400">Вход</div>
          <div className="mt-1 font-bold text-sky-400">
            ${formatPrice(levels.entry)}
          </div>
        </div>
        <div className="rounded-xl border border-border-subtle bg-bg-card p-3">
          <div className="text-slate-400">Стоп (−{levels.riskPct}%)</div>
          <div className="mt-1 font-bold text-rose-400">
            ${formatPrice(levels.stopLoss)}
          </div>
        </div>
        <div className="rounded-xl border border-border-subtle bg-bg-card p-3">
          <div className="text-slate-400">Тейк (+{levels.rewardPct}%)</div>
          <div className="mt-1 font-bold text-emerald-400">
            ${formatPrice(levels.takeProfit)}
          </div>
        </div>
      </div>

      <div className="grid grid-cols-2 gap-3 text-xs">
        <div>
          <label className="mb-1 block text-slate-400">Депозит, $</label>
          <input
            type="number"
            min="0"
            value={deposit}
            onChange={(e) => setDeposit(e.target.value)}
            className="w-full rounded-xl border border-border-subtle bg-bg-card px-3 py-2 font-semibold text-white tabular-nums outline-none focus:border-emerald-500"
          />
        </div>
        <div>
          <label className="mb-1 block text-slate-400">Риск на сделку, %</label>
          <input
            type="number"
            min="0.1"
            step="0.1"
            value={riskPct}
            onChange={(e) => setRiskPct(e.target.value)}
            className="w-full rounded-xl border border-border-subtle bg-bg-card px-3 py-2 font-semibold text-white tabular-nums outline-none focus:border-emerald-500"
          />
        </div>
      </div>

      <div className="space-y-2 rounded-xl border border-border-subtle bg-bg-card p-3.5 text-xs tabular-nums">
        <div className="flex justify-between">
          <span className="text-slate-400">Объём позиции:</span>
          <span className="font-semibold text-white">
            ${calc.positionNotionalUsd.toFixed(2)} ({calc.positionQty.toFixed(4)} {baseAsset})
          </span>
        </div>
        <div className="flex justify-between">
          <span className="text-slate-400">Риск на стопе:</span>
          <span className="font-semibold text-rose-400">
            −${calc.riskUsd.toFixed(2)}
          </span>
        </div>
        <div className="flex justify-between">
          <span className="text-slate-400">Комиссии, $ (taker 0.05% × 2):</span>
          <span className="font-semibold text-amber-300">
            ${calc.commissionUsd.toFixed(2)} ({calc.commissionShareOfRiskPct}% от риска)
          </span>
        </div>
        <div className="flex justify-between">
          <span className="text-slate-400">Проскальзывание (0.02% × 2):</span>
          <span className="text-slate-300">${calc.slippageUsd.toFixed(2)}</span>
        </div>
        <div className="flex justify-between border-t border-border-subtle pt-2">
          <span className="text-slate-400">Чистый потенциал до тейка:</span>
          <span className="font-bold text-emerald-400">
            +${calc.netRewardUsd.toFixed(2)}
          </span>
        </div>
      </div>

      {verdict === 'WAIT' && (
        <div className="text-[11px] text-slate-500">
          Расчёт справочный: текущий вердикт — «ЖДАТЬ».
        </div>
      )}
    </div>
  );
}
