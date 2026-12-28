'use client';

import React from 'react';
import type { BacktestReport } from '@/types/setup';

const LAYER_LABELS: Record<string, string> = {
  composite: 'Итоговый скор',
  engine_htf: 'Тренд старших ТФ',
  engine_structure: 'Структура и ликвидность',
  engine_momentum: 'Моментум и волатильность',
  engine_flow: 'Поток ордеров (CVD по klines)',
  trend_structure: 'Импульс (упрощённая модель)',
  mean_reversion_rsi: 'RSI обратно к среднему (упрощённая модель)',
  volatility_breakout: 'Положение в канале (упрощённая модель)',
  taker_flow_cvd: 'Taker flow (упрощённая модель)',
  oi_ls_positioning: 'OI / L-S (упрощённая модель)',
};

const STATUS_STYLE: Record<string, string> = {
  CONFIRMED: 'border-emerald-500/30 bg-emerald-500/10 text-emerald-200',
  NOT_CONFIRMED: 'border-rose-500/40 bg-rose-500/10 text-rose-200',
  INSUFFICIENT_DATA: 'border-amber-500/40 bg-amber-500/10 text-amber-200',
};

export function PredictivePowerCard({ report }: { report: BacktestReport }) {
  const pr = report.stage27?.predictiveReport;
  if (!pr) return null;
  const v = pr.verdict;
  const fmt = (x: number | null | undefined, d = 3) => (x === null || x === undefined ? '—' : x.toFixed(d));
  const cutoff = pr.holdoutGuard.holdoutCutoffTime
    ? new Date(pr.holdoutGuard.holdoutCutoffTime).toLocaleDateString('ru-RU')
    : '—';
  const rows = [...pr.metrics].sort((a, b) =>
    a.layer === 'composite' && b.layer !== 'composite' ? -1 : b.layer === 'composite' && a.layer !== 'composite' ? 1 : a.horizon - b.horizon
  );

  return (
    <div className="overflow-x-auto rounded-2xl border border-border-subtle bg-bg-secondary">
      <div className="border-b border-border-subtle px-5 py-3">
        <div className="text-sm font-bold text-white">Предсказательная сила скора (по каждой свече, без порога входа)</div>
        <div className="mt-0.5 text-[11px] text-slate-400">
          Источник скора:{' '}
          {pr.scoreSource === 'engine' ? 'движок приложения (evaluateSetup)' : 'ЗАПАСНАЯ упрощённая модель — к вердиктам продукта не относится'}
          {' · '}Период отбора: до {cutoff} · Холдаут:{' '}
          {pr.holdoutGuard.holdoutTouched ? 'оценён (один раз на версию правил)' : 'не оценивался'}
        </div>
      </div>

      <div className={`mx-5 mt-4 rounded-xl border p-3.5 text-xs ${STATUS_STYLE[v.status] ?? STATUS_STYLE.NOT_CONFIRMED}`}>
        <div className="font-bold">{v.badgeText}</div>
        <div className="mt-0.5">{v.explanation}</div>
      </div>

      <table className="mt-4 w-full text-left text-xs tabular-nums">
        <thead className="border-b border-border-subtle bg-bg-card text-[11px] uppercase text-slate-400">
          <tr>
            <th className="px-4 py-3">Слой</th>
            <th className="px-4 py-3">Горизонт, баров</th>
            <th className="px-4 py-3">Наблюдений (эфф.)</th>
            <th className="px-4 py-3">IC (95% ДИ)</th>
            <th className="px-4 py-3">q (BH)</th>
            <th className="px-4 py-3">Знак совпал / шанс</th>
            <th className="px-4 py-3">Ср. доходность по знаку, ATR</th>
          </tr>
        </thead>
        <tbody className="divide-y divide-border-subtle">
          {rows.map((m) => (
            <tr key={`${m.layer}-${m.horizon}`} className={m.layer === 'composite' ? 'bg-emerald-500/5' : ''}>
              <td className="px-4 py-2.5 font-semibold text-slate-200">{LAYER_LABELS[m.layer] ?? m.layer}</td>
              <td className="px-4 py-2.5">{m.horizon}</td>
              <td className="px-4 py-2.5">
                {m.n} ({Math.floor(m.n / m.horizon)})
              </td>
              <td className="px-4 py-2.5">
                {fmt(m.spearmanIC, 4)} [{fmt(m.ciLow, 3)}; {fmt(m.ciHigh, 3)}]
              </td>
              <td className={`px-4 py-2.5 ${m.qValueBH < 0.05 ? 'font-bold text-emerald-300' : 'text-slate-400'}`}>{fmt(m.qValueBH, 3)}</td>
              <td className="px-4 py-2.5">
                {fmt(m.directionalHitRate * 100, 1)}% / {fmt((m.chanceHitRate ?? 0.5) * 100, 1)}%
              </td>
              <td className="px-4 py-2.5">{fmt(m.meanSignedForwardAtr, 3)}</td>
            </tr>
          ))}
        </tbody>
      </table>

      {pr.holdout && (
        <div className="m-5 rounded-xl border border-border-subtle bg-bg-card p-3.5 text-xs text-slate-300">
          <div className="font-bold text-white">Отложенная выборка</div>
          {pr.holdout.metrics.map((h) => (
            <div key={h.horizon} className="mt-1 tabular-nums">
              горизонт {h.horizon}: наблюдений {h.n} (эфф. {h.effectiveN}), IC {fmt(h.spearmanIC, 4)}, p {fmt(h.pValueRaw, 4)}, ср. доходность {fmt(h.meanSignedForwardAtr, 3)} ATR
            </div>
          ))}
        </div>
      )}
      <div className="px-5 pb-4 text-[11px] text-slate-500">
        Издержки круга: {fmt(pr.costReport.roundTripCostPct * 100, 2)}% от цены. «Эфф.» = наблюдения / горизонт (окна перекрываются).
        Не является финансовой рекомендацией.
      </div>
    </div>
  );
}
