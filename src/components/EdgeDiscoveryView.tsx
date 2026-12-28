'use client';

import React, { useCallback, useEffect, useState } from 'react';
import {
  AlertTriangle,
  CheckCircle2,
  Download,
  FlaskConical,
  RefreshCw,
  ShieldCheck,
  XCircle,
} from 'lucide-react';
import { buildEdgeDiscoveryCsv, EdgeDiscoveryReport } from '@/engine/edgeDiscovery';
import { BacktestMode } from '@/types/setup';

export function EdgeDiscoveryView() {
  const [mode, setMode] = useState<BacktestMode>('price_only');
  const [splitPreset, setSplitPreset] = useState<'4_2' | '6_2' | '9_3'>('4_2');
  const [report, setReport] = useState<EdgeDiscoveryReport | null>(null);
  const [loading, setLoading] = useState<boolean>(false);
  const [error, setError] = useState<string | null>(null);
  const [onlyConfirmed, setOnlyConfirmed] = useState<boolean>(false);

  const [searchMonths, confirmMonths] =
    splitPreset === '9_3' ? [9, 3] : splitPreset === '6_2' ? [6, 2] : [4, 2];

  const loadReport = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const res = await fetch(
        `/api/edge-discovery?mode=${mode}&searchMonths=${searchMonths}&confirmMonths=${confirmMonths}`,
        { cache: 'no-store' }
      );
      const data = await res.json();
      if (!res.ok) {
        throw new Error(data.error || 'Не удалось загрузить отчёт по срезам');
      }
      setReport(data as EdgeDiscoveryReport);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Ошибка загрузки');
    } finally {
      setLoading(false);
    }
  }, [mode, searchMonths, confirmMonths]);

  useEffect(() => {
    void loadReport();
  }, [loadReport]);

  const handleDownloadCsv = () => {
    if (!report) return;
    const csvContent = buildEdgeDiscoveryCsv(report);
    const blob = new Blob([csvContent], { type: 'text/csv;charset=utf-8;' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = `setuppulse-edge-discovery-${report.mode}-${report.searchPeriod.startTimeSec}-${report.confirmPeriod.endTimeSec}.csv`;
    document.body.appendChild(a);
    a.click();
    document.body.removeChild(a);
    URL.revokeObjectURL(url);
  };

  const visibleSlices = report
    ? onlyConfirmed
      ? report.confirmedSlices
      : report.allSlices
    : [];

  return (
    <div className="space-y-5">
      <div className="flex flex-wrap items-center justify-between gap-3 rounded-2xl border border-border-subtle bg-bg-secondary p-5">
        <div>
          <div className="flex items-center gap-2 text-base font-bold text-white">
            <FlaskConical className="h-5 w-5 text-emerald-400" />
            <span>Протокол отбора срезов (Поиск → Отложенное подтверждение)</span>
          </div>
          <p className="mt-1 text-xs text-slate-400">
            Срез признаётся подтверждённым только при{' '}
            <strong className="text-slate-200">{'q < 0.05'}</strong> (Benjamini–Hochberg по всему
            семейству) на периоде поиска и{' '}
            <strong className="text-slate-200">{'R > 0 после издержек'}</strong> на
            непересекающемся периоде подтверждения.
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-2 text-xs">
          <select
            value={splitPreset}
            onChange={(e) => setSplitPreset(e.target.value as '4_2' | '6_2' | '9_3')}
            className="rounded-xl border border-border-subtle bg-bg-card px-3 py-2 text-slate-200"
          >
            <option value="4_2">Поиск: 4 мес. | Подтверждение: 2 мес.</option>
            <option value="6_2">Поиск: 6 мес. | Подтверждение: 2 мес.</option>
            <option value="9_3">Поиск: 9 мес. | Подтверждение: 3 мес.</option>
          </select>

          <select
            value={mode}
            onChange={(e) => setMode(e.target.value as BacktestMode)}
            className="rounded-xl border border-border-subtle bg-bg-card px-3 py-2 text-slate-200"
          >
            <option value="price_only">Режим: Только цена (честная история)</option>
            <option value="full">Режим: Полный (5 слоёв)</option>
          </select>

          <button
            disabled={loading}
            onClick={() => void loadReport()}
            className="flex items-center gap-1.5 rounded-xl border border-emerald-500/30 bg-emerald-500/10 px-3 py-2 font-semibold text-emerald-300 transition hover:bg-emerald-500/20 disabled:opacity-50"
          >
            <RefreshCw className={`h-3.5 w-3.5 ${loading ? 'animate-spin' : ''}`} />
            Пересчитать
          </button>

          <button
            disabled={!report || loading}
            onClick={handleDownloadCsv}
            className="flex items-center gap-1.5 rounded-xl border border-sky-500/30 bg-sky-500/10 px-3 py-2 font-semibold text-sky-300 transition hover:bg-sky-500/20 disabled:opacity-50"
          >
            <Download className="h-3.5 w-3.5" />
            Экспорт всех срезов в CSV
          </button>
        </div>
      </div>

      {error && (
        <div className="flex items-center gap-2 rounded-2xl border border-rose-500/40 bg-rose-500/10 p-4 text-xs text-rose-300">
          <AlertTriangle className="h-4 w-4 shrink-0" />
          <span>{error}</span>
        </div>
      )}

      {report && (
        <div className="grid grid-cols-1 gap-3 sm:grid-cols-2 lg:grid-cols-4">
          <div className="rounded-2xl border border-border-subtle bg-bg-secondary p-4">
            <div className="text-[11px] uppercase text-slate-400">
              Всего проверено срезов (M)
            </div>
            <div className="mt-1 text-2xl font-black text-white tabular-nums">
              {report.totalTestedSlices}
            </div>
            <div className="mt-0.5 text-[11px] text-slate-400">
              Единое семейство гипотез для поправки BH
            </div>
          </div>

          <div className="rounded-2xl border border-border-subtle bg-bg-secondary p-4">
            <div className="text-[11px] uppercase text-slate-400">
              Период поиска (Discovery)
            </div>
            <div className="mt-1 text-sm font-bold text-sky-300 tabular-nums">
              {report.searchPeriod.label}
            </div>
            <div className="mt-1 text-[11px] text-slate-400 tabular-nums">
              Сделок на поиске: <strong className="text-slate-200">{report.searchSamplesCount}</strong>
            </div>
          </div>

          <div className="rounded-2xl border border-border-subtle bg-bg-secondary p-4">
            <div className="text-[11px] uppercase text-slate-400">
              Период подтверждения (Holdout)
            </div>
            <div className="mt-1 text-sm font-bold text-amber-300 tabular-nums">
              {report.confirmPeriod.label}
            </div>
            <div className="mt-1 text-[11px] text-slate-400 tabular-nums">
              Сделок на подтверждении:{' '}
              <strong className="text-slate-200">{report.confirmSamplesCount}</strong>
            </div>
          </div>

          <div className="rounded-2xl border border-border-subtle bg-bg-secondary p-4">
            <div className="text-[11px] uppercase text-slate-400">
              Подтверждённых срезов
            </div>
            <div
              className={`mt-1 text-2xl font-black tabular-nums ${
                report.confirmedSlicesCount > 0 ? 'text-emerald-400' : 'text-slate-300'
              }`}
            >
              {report.confirmedSlicesCount} / {report.totalTestedSlices}
            </div>
            <div className="mt-0.5 text-[11px] text-slate-400">
              {'q < 0.05 на поиске + R > 0 на подтверждении'}
            </div>
          </div>
        </div>
      )}

      {report && (
        <div className="space-y-3">
          <div className="flex flex-wrap items-center justify-between gap-2 text-xs">
            <label className="flex cursor-pointer items-center gap-2 text-slate-300">
              <input
                type="checkbox"
                checked={onlyConfirmed}
                onChange={(e) => setOnlyConfirmed(e.target.checked)}
                className="rounded border-border-subtle bg-bg-card text-emerald-500"
              />
              <span>Показать только подтверждённые срезы ({report.confirmedSlicesCount})</span>
            </label>
            <span className="text-slate-400">
              Показано строк: <strong className="text-slate-200">{visibleSlices.length}</strong> из{' '}
              {report.totalTestedSlices} (в CSV выгружаются все {report.totalTestedSlices})
            </span>
          </div>

          <div className="overflow-x-auto rounded-2xl border border-border-subtle bg-bg-secondary">
            <table className="w-full text-left text-xs tabular-nums">
              <thead className="border-b border-border-subtle bg-bg-card text-[11px] uppercase text-slate-400">
                <tr>
                  <th className="px-3 py-3">ID</th>
                  <th className="px-3 py-3">Определение среза</th>
                  <th className="px-3 py-3">Поиск: n / ср. R (чист.)</th>
                  <th className="px-3 py-3">p / q (BH по M={report.totalTestedSlices})</th>
                  <th className="px-3 py-3">Подтверждение: n / ср. R (чист.)</th>
                  <th className="px-3 py-3">Знак совпал</th>
                  <th className="px-3 py-3">Итог протокола</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-border-subtle">
                {visibleSlices.map((row) => (
                  <tr
                    key={row.sliceId}
                    className={row.isConfirmed ? 'bg-emerald-500/5' : 'hover:bg-bg-card/50'}
                  >
                    <td className="px-3 py-2.5 font-mono text-[11px] text-slate-400">
                      {row.sliceId}
                    </td>
                    <td className="px-3 py-2.5 text-slate-200">
                      <div className="font-semibold text-white">{row.conditionSpec}</div>
                      <div className="text-[11px] text-slate-400">
                        {row.symbolSpec} · {row.timeframeSpec} · {row.regimeSpec}
                      </div>
                    </td>
                    <td className="px-3 py-2.5">
                      {row.searchTradesCount > 0 ? (
                        <div>
                          <span
                            className={`font-bold ${
                              row.searchAvgNetR > 0 ? 'text-emerald-400' : 'text-rose-400'
                            }`}
                          >
                            {row.searchAvgNetR >= 0 ? '+' : ''}
                            {row.searchAvgNetR.toFixed(3)}R
                          </span>
                          <span className="ml-1.5 text-slate-400">
                            (n={row.searchTradesCount}, WR={row.searchWinRatePct.toFixed(1)}%)
                          </span>
                        </div>
                      ) : (
                        <span className="text-slate-500">n=0</span>
                      )}
                    </td>
                    <td className="px-3 py-2.5">
                      <div className="text-slate-300">p = {row.searchPValue.toFixed(4)}</div>
                      <div
                        className={`font-semibold ${
                          row.searchQValueBH < 0.05 ? 'text-emerald-400' : 'text-slate-400'
                        }`}
                      >
                        q = {row.searchQValueBH.toFixed(4)}
                      </div>
                    </td>
                    <td className="px-3 py-2.5">
                      {row.confirmTradesCount > 0 ? (
                        <div>
                          <span
                            className={`font-bold ${
                              row.confirmAvgNetR > 0 ? 'text-emerald-400' : 'text-rose-400'
                            }`}
                          >
                            {row.confirmAvgNetR >= 0 ? '+' : ''}
                            {row.confirmAvgNetR.toFixed(3)}R
                          </span>
                          <span className="ml-1.5 text-slate-400">
                            (n={row.confirmTradesCount}, WR={row.confirmWinRatePct.toFixed(1)}%)
                          </span>
                        </div>
                      ) : (
                        <span className="text-slate-500">n=0</span>
                      )}
                    </td>
                    <td className="px-3 py-2.5">
                      {row.signMatched ? (
                        <span className="inline-flex items-center gap-1 rounded-lg bg-emerald-500/15 px-2 py-0.5 text-[11px] font-semibold text-emerald-300">
                          <CheckCircle2 className="h-3 w-3" />
                          Да
                        </span>
                      ) : (
                        <span className="inline-flex items-center gap-1 rounded-lg bg-slate-800 px-2 py-0.5 text-[11px] text-slate-400">
                          <XCircle className="h-3 w-3" />
                          Нет
                        </span>
                      )}
                    </td>
                    <td className="px-3 py-2.5">
                      {row.isConfirmed ? (
                        <span className="inline-flex items-center gap-1 rounded-lg border border-emerald-500/40 bg-emerald-500/15 px-2.5 py-1 text-[11px] font-bold text-emerald-300">
                          <ShieldCheck className="h-3.5 w-3.5" />
                          Подтверждён
                        </span>
                      ) : (
                        <span className="text-[11px] text-slate-500">Не подтверждён</span>
                      )}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </div>
      )}
    </div>
  );
}

export default EdgeDiscoveryView;
