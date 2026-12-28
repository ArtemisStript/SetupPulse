'use client';

import React from 'react';
import {
  BrierReport,
  CalibrationBannerState,
  ScoreDisplayModel,
} from '@/engine/stage27Fixes';
import {
  CostInRReport,
  EdgeVerdictBanner,
  LayerHorizonMetric,
  VisionCoverageWindow,
} from '@/engine/predictivePower';

export function Stage27StatsPanel(props: {
  calibrationBanner: CalibrationBannerState;
  scoreDisplay: ScoreDisplayModel;
  brier: BrierReport;
  verdict: EdgeVerdictBanner;
  costReport: CostInRReport;
  visionCoverage?: VisionCoverageWindow;
  metrics: LayerHorizonMetric[];
}) {
  const {
    calibrationBanner,
    scoreDisplay,
    brier,
    verdict,
    costReport,
    visionCoverage,
    metrics,
  } = props;

  const verdictStyles: Record<EdgeVerdictBanner['status'], string> = {
    CONFIRMED: 'border-emerald-500/40 bg-emerald-950/30 text-emerald-200',
    NOT_CONFIRMED: 'border-rose-500/40 bg-rose-950/30 text-rose-200',
    INSUFFICIENT_DATA: 'border-amber-500/40 bg-amber-950/30 text-amber-200',
  };

  return (
    <div className="space-y-4 text-sm text-zinc-200">
      {/* B9. Плашка вердикта */}
      <div className={`rounded-lg border p-4 ${verdictStyles[verdict.status]}`}>
        <div className="flex items-center justify-between">
          <span className="font-semibold uppercase tracking-wide">
            {verdict.badgeText}
          </span>
          {verdict.minAdjustedQ !== null && (
            <span className="font-mono text-xs">
              min q (BH): {verdict.minAdjustedQ.toFixed(4)}
            </span>
          )}
        </div>
        <p className="mt-1 text-xs opacity-90">{verdict.explanation}</p>
      </div>

      {/* A1 + A3. Баннер калибровки и честный вывод скора */}
      <div className="rounded-lg border border-zinc-800 bg-zinc-900/70 p-4 space-y-2">
        <div className="text-xs text-amber-300">{calibrationBanner.message}</div>
        <div className="flex flex-wrap items-baseline justify-between gap-2">
          <div>
            <span className="text-zinc-400">{scoreDisplay.label}: </span>
            <span className="font-mono font-semibold text-white">
              {scoreDisplay.primaryValue}
            </span>
          </div>
          <span className="text-xs text-zinc-400">
            {scoreDisplay.secondaryNote}
          </span>
        </div>
      </div>

      {/* A2. Трёхкомпонентный Brier Score */}
      <div className="rounded-lg border border-zinc-800 bg-zinc-900/70 p-4">
        <h4 className="mb-2 font-semibold text-zinc-100">
          Качество вероятностей (Brier Score на OOS)
        </h4>
        <div className="grid grid-cols-3 gap-3 font-mono text-xs">
          <div className="rounded bg-zinc-950 p-2.5">
            <div className="text-zinc-400">Сырой скор</div>
            <div className="mt-1 text-sm text-white">{brier.brierRaw.toFixed(4)}</div>
          </div>
          <div className="rounded bg-zinc-950 p-2.5">
            <div className="text-zinc-400">После калибровки</div>
            <div className="mt-1 text-sm text-white">
              {brier.brierCalibrated !== null
                ? brier.brierCalibrated.toFixed(4)
                : 'не применяется'}
            </div>
          </div>
          <div className="rounded bg-zinc-950 p-2.5">
            <div className="text-zinc-400">Базовая частота ({(brier.baseRate * 100).toFixed(1)}%)</div>
            <div className="mt-1 text-sm text-white">{brier.brierBaseline.toFixed(4)}</div>
          </div>
        </div>
      </div>

      {/* B8. Издержки в R и фильтр дистанции стопа */}
      <div className="rounded-lg border border-zinc-800 bg-zinc-900/70 p-4">
        <h4 className="mb-2 font-semibold text-zinc-100">Издержки в R и фильтр стопа</h4>
        <div className="grid grid-cols-3 gap-3 text-xs">
          <div>
            <span className="text-zinc-400">Средние издержки на сделку: </span>
            <span className="font-mono text-white">{costReport.avgCostInR.toFixed(3)}R</span>
          </div>
          <div>
            <span className="text-zinc-400">Сделок с издержками {'>'} 0.15R: </span>
            <span className="font-mono text-amber-300">
              {(costReport.shareAbove015R * 100).toFixed(1)}%
            </span>
          </div>
          <div>
            <span className="text-zinc-400">Рекомендуемый min стоп: </span>
            <span className="font-mono text-emerald-300">
              {(costReport.recommendedMinStopPct * 100).toFixed(2)}%
            </span>
          </div>
        </div>
      </div>

      {/* B6. Доступный период архива data.binance.vision */}
      {visionCoverage && (
        <div className="rounded-lg border border-zinc-800 bg-zinc-900/70 p-3 text-xs text-zinc-300">
          Архив <code className="text-zinc-100">data.binance.vision</code> (OI / L/S):{' '}
          {visionCoverage.hasFullData
            ? `${visionCoverage.startIso} — ${visionCoverage.endIso} (${visionCoverage.coveredBars} баров, ${visionCoverage.coveragePct}%)`
            : 'данные отсутствуют; режим Full недоступен'}
        </div>
      )}

      {/* B3–B4. Таблица Spearman IC и Benjamini–Hochberg */}
      {metrics.length > 0 && (
        <div className="overflow-x-auto rounded-lg border border-zinc-800">
          <table className="w-full text-left font-mono text-xs">
            <thead className="bg-zinc-900 text-zinc-400">
              <tr>
                <th className="p-2">Слой</th>
                <th className="p-2">H</th>
                <th className="p-2">N</th>
                <th className="p-2">Spearman IC</th>
                <th className="p-2">95% Block CI</th>
                <th className="p-2">Hit-Rate</th>
                <th className="p-2">p-raw</th>
                <th className="p-2">q (BH)</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-zinc-800 bg-zinc-950/60">
              {metrics.map((m, idx) => (
                <tr key={`${m.symbol}-${m.layer}-${m.horizon}-${idx}`}>
                  <td className="p-2">{m.layer}</td>
                  <td className="p-2">{m.horizon}</td>
                  <td className="p-2">{m.n}</td>
                  <td className="p-2">{m.spearmanIC.toFixed(4)}</td>
                  <td className="p-2">
                    [{m.ciLow.toFixed(3)}, {m.ciHigh.toFixed(3)}]
                  </td>
                  <td className="p-2">{(m.directionalHitRate * 100).toFixed(1)}%</td>
                  <td className="p-2">{m.pValueRaw.toFixed(4)}</td>
                  <td className={`p-2 ${m.isSignificantBH ? 'text-emerald-400' : 'text-zinc-400'}`}>
                    {m.qValueBH.toFixed(4)}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
    </div>
  );
}
