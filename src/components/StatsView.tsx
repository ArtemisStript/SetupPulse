'use client';

import React, { useState } from 'react';
import { AlertTriangle, BarChart3, CheckCircle2, Play, ShieldCheck } from 'lucide-react';
import { formatPrice } from '@/engine/indicators';
import { formatScoreDisplay } from '@/engine/stage27Fixes';
import { PredictivePowerCard } from '@/components/PredictivePowerCard';
import { Stage27StatsPanel } from './Stage27StatsPanel';
import {
  BacktestMode,
  BacktestReport,
  HistoricalBucketStat,
  StoredCalibration,
  Timeframe,
} from '@/types/setup';

interface StatsViewProps {
  onCalibrationReady: (
    symbol: string,
    timeframe: Timeframe,
    calibration: StoredCalibration
  ) => void;
}

const SYMBOLS = ['BTCUSDT', 'ETHUSDT', 'SOLUSDT'];
const TIMEFRAMES: Timeframe[] = ['M15', 'H1', 'H4'];

function formatDateTime(sec: number | null): string {
  if (!sec) return '—';
  const d = new Date(sec * 1000);
  const pad = (n: number) => String(n).padStart(2, '0');
  return `${pad(d.getDate())}.${pad(d.getMonth() + 1)}.${d.getFullYear()} ${pad(
    d.getHours()
  )}:${pad(d.getMinutes())}`;
}

export function StatsView({ onCalibrationReady }: StatsViewProps) {
  const [symbol, setSymbol] = useState('BTCUSDT');
  const [timeframe, setTimeframe] = useState<Timeframe>('H1');
  const [mode, setMode] = useState<BacktestMode>('price_only');
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [report, setReport] = useState<BacktestReport | null>(null);

  const runBacktest = async () => {
    setLoading(true);
    setError(null);
    try {
      const res = await fetch(
        `/api/backtest?symbol=${symbol}&timeframe=${timeframe}&months=12&mode=${mode}`,
        { cache: 'no-store' }
      );
      const data = await res.json();
      if (!res.ok) {
        throw new Error(data?.error || 'Ошибка запуска бэктеста');
      }
      const typedReport = data as BacktestReport;
      setReport(typedReport);
      onCalibrationReady(symbol, timeframe, {
        mode: typedReport.mode,
        buckets: typedReport.buckets,
        trainedAt: Date.now(),
      });
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Сбой загрузки истории');
    } finally {
      setLoading(false);
    }
  };

  const renderEquitySvg = (curve: BacktestReport['equityCurve']) => {
    if (curve.length < 2) return null;
    const width = 620;
    const height = 200;
    const pad = 20;
    const vals = curve.map((p) => p.equityR);
    const minV = Math.min(0, ...vals);
    const maxV = Math.max(1, ...vals);
    const span = Math.max(0.1, maxV - minV);

    const points = curve
      .map((p, idx) => {
        const x = pad + (idx / (curve.length - 1)) * (width - pad * 2);
        const y = height - pad - ((p.equityR - minV) / span) * (height - pad * 2);
        return `${x.toFixed(1)},${y.toFixed(1)}`;
      })
      .join(' ');

    const zeroY = height - pad - ((0 - minV) / span) * (height - pad * 2);

    return (
      <svg viewBox={`0 0 ${width} ${height}`} className="h-52 w-full">
        <line
          x1={pad}
          y1={zeroY}
          x2={width - pad}
          y2={zeroY}
          stroke="#334155"
          strokeDasharray="4 4"
        />
        <polyline
          fill="none"
          stroke={vals[vals.length - 1] >= 0 ? '#10B981' : '#F43F5E'}
          strokeWidth="2.5"
          points={points}
        />
      </svg>
    );
  };

  const renderCalibrationSvg = (buckets: HistoricalBucketStat[]) => {
    const width = 420;
    const height = 200;
    const pad = 28;
    const toX = (pct: number) => pad + ((pct - 45) / 50) * (width - pad * 2);
    const toY = (pct: number) => height - pad - (pct / 100) * (height - pad * 2);

    const valid = buckets.filter((b) => b.count > 0);
    const pts = valid
      .map((b) => `${toX(b.expectedMidPct).toFixed(1)},${toY(b.winRatePct).toFixed(1)}`)
      .join(' ');

    return (
      <svg viewBox={`0 0 ${width} ${height}`} className="h-52 w-full">
        <line
          x1={toX(50)}
          y1={toY(50)}
          x2={toX(90)}
          y2={toY(90)}
          stroke="#475569"
          strokeDasharray="4 4"
        />
        {valid.length >= 2 && (
          <polyline fill="none" stroke="#38BDF8" strokeWidth="2.5" points={pts} />
        )}
        {valid.map((b) => (
          <g key={b.bucket}>
            <circle
              cx={toX(b.expectedMidPct)}
              cy={toY(b.winRatePct)}
              r="4.5"
              fill={b.count < 30 ? '#F59E0B' : '#10B981'}
            />
            <text
              x={toX(b.expectedMidPct)}
              y={toY(b.winRatePct) - 8}
              textAnchor="middle"
              fill="#CBD5E1"
              fontSize="10"
            >
              {b.winRatePct}% (n={b.count})
            </text>
          </g>
        ))}
      </svg>
    );
  };

  return (
    <div className="mx-auto max-w-7xl space-y-6 p-4 sm:p-6">
      <div className="flex flex-wrap items-center justify-between gap-4 rounded-2xl border border-border-subtle bg-bg-secondary px-5 py-4">
        <div className="flex items-center gap-3">
          <BarChart3 className="h-5 w-5 text-emerald-400" />
          <div>
            <h1 className="text-lg font-bold text-white">
              Статистика и Walk-Forward бэктест (12 месяцев)
            </h1>
            <p className="text-xs text-slate-400">
              Без заглядывания в будущее · Вход на открытии след. свечи · Стоп раньше тейка · Комиссии + фандинг · Holdout 2 мес.
            </p>
          </div>
        </div>

        <div className="flex flex-wrap items-center gap-2.5">
          <div className="flex rounded-xl border border-border-subtle bg-bg-card p-1 text-xs">
            <button
              onClick={() => setMode('price_only')}
              className={`rounded-lg px-2.5 py-1.5 font-semibold transition ${
                mode === 'price_only'
                  ? 'bg-emerald-500 text-slate-950'
                  : 'text-slate-400 hover:text-white'
              }`}
            >
              Price-only (62.5%)
            </button>
            <button
              onClick={() => setMode('full')}
              className={`rounded-lg px-2.5 py-1.5 font-semibold transition ${
                mode === 'full'
                  ? 'bg-sky-500 text-slate-950'
                  : 'text-slate-400 hover:text-white'
              }`}
            >
              Full (все данные)
            </button>
          </div>

          <select
            value={symbol}
            onChange={(e) => setSymbol(e.target.value)}
            className="rounded-xl border border-border-subtle bg-bg-card px-3 py-2 text-xs font-semibold text-white"
          >
            {SYMBOLS.map((s) => (
              <option key={s} value={s}>
                {s} PERP
              </option>
            ))}
          </select>

          <select
            value={timeframe}
            onChange={(e) => setTimeframe(e.target.value as Timeframe)}
            className="rounded-xl border border-border-subtle bg-bg-card px-3 py-2 text-xs font-semibold text-white"
          >
            {TIMEFRAMES.map((tf) => (
              <option key={tf} value={tf}>
                {tf}
              </option>
            ))}
          </select>

          <button
            onClick={runBacktest}
            disabled={loading}
            className="flex items-center gap-2 rounded-xl bg-emerald-500 px-4 py-2 text-xs font-bold text-slate-950 transition hover:opacity-90 disabled:opacity-50"
          >
            <Play className="h-3.5 w-3.5" />
            {loading ? 'Загрузка истории и расчёт...' : 'Запустить бэктест'}
          </button>
        </div>
      </div>

      {error && (
        <div className="rounded-xl border border-rose-500/30 bg-rose-500/10 p-4 text-xs text-rose-300">
          {error}
        </div>
      )}

      {!report && !loading && (
        <div className="rounded-2xl border border-dashed border-border-subtle bg-bg-secondary/50 p-10 text-center text-sm text-slate-400">
          Выберите режим («Price-only» для 12 мес. по цене/структуре или «Full» для периода с полным архивом OI/L/S/Funding/Taker CVD), монету и ТФ, затем запустите бэктест.
        </div>
      )}

      {report && (
        <>
          <div className="flex flex-wrap items-center justify-between gap-3 rounded-2xl border border-border-subtle bg-bg-secondary px-5 py-3.5 text-xs">
            <div className="flex flex-wrap items-center gap-2">
              <span
                className={`rounded-lg px-2.5 py-1 font-bold ${
                  report.mode === 'price_only'
                    ? 'bg-emerald-500/15 text-emerald-400'
                    : 'bg-sky-500/15 text-sky-400'
                }`}
              >
                Режим: {report.modeLabel}
              </span>
              <span className="text-slate-400">
                Покрытие: {formatDateTime(report.coverageStart)} — {formatDateTime(report.coverageEnd)} ({report.coverageDays} дн., {report.totalCandles} свечей)
              </span>
            </div>
            <div className="flex items-center gap-1.5 text-slate-400">
              <AlertTriangle className="h-4 w-4 shrink-0 text-amber-400" />
              <span>{report.searchedParamsNote}</span>
            </div>
          </div>

          <div
            className={`flex items-start gap-3 rounded-2xl border p-4 text-xs ${
              report.baselines.beatsRandom
                ? 'border-emerald-500/30 bg-emerald-500/10 text-emerald-200'
                : report.honestSummary.startsWith('НЕДОСТАТОЧНО')
                  ? 'border-amber-500/40 bg-amber-500/10 text-amber-200'
                  : 'border-rose-500/40 bg-rose-500/10 text-rose-200'
            }`}
          >
            <AlertTriangle
              className={`mt-0.5 h-4 w-4 shrink-0 ${
                report.baselines.beatsRandom ? 'text-emerald-400' : 'text-rose-400'
              }`}
            />
            <div>
              <div className="font-bold">
                {report.baselines.beatsRandom
                  ? 'Оценка результата и калибровки:'
                  : report.honestSummary.startsWith('НЕДОСТАТОЧНО')
                    ? 'Недостаточно данных для вывода о преимуществе'
                    : 'Внимание: система не превосходит случайный вход'}
              </div>
              <div className="mt-0.5">{report.honestSummary}</div>
            </div>
          </div>

          {/* Основные метрики Out-of-Sample */}
          <div className="grid grid-cols-2 gap-3 sm:grid-cols-4 lg:grid-cols-7">
            <div className="rounded-xl border border-border-subtle bg-bg-secondary p-3.5">
              <div className="text-[11px] text-slate-400">Сделок (OOS)</div>
              <div className="mt-1 text-lg font-bold text-white tabular-nums">
                {report.testTradesCount}{' '}
                <span className="text-[11px] font-normal text-slate-500">
                  (train: {report.trainTradesCount})
                </span>
              </div>
            </div>
            <div className="rounded-xl border border-border-subtle bg-bg-secondary p-3.5">
              <div className="text-[11px] text-slate-400">Винрейт (95% ДИ Уилсона)</div>
              <div className="mt-1 text-lg font-bold text-emerald-400 tabular-nums">
                {report.winRatePct}%
              </div>
              <div className="text-[10px] text-slate-400 tabular-nums">
                [{report.wilson95.lowPct}% – {report.wilson95.highPct}%]
              </div>
            </div>
            <div className="rounded-xl border border-border-subtle bg-bg-secondary p-3.5">
              <div className="text-[11px] text-slate-400">Матожидание / Средн. R</div>
              <div
                className={`mt-1 text-lg font-bold tabular-nums ${
                  report.expectancyR >= 0 ? 'text-emerald-400' : 'text-rose-400'
                }`}
              >
                {report.expectancyR >= 0 ? `+${report.expectancyR}R` : `${report.expectancyR}R`}
              </div>
              <div className="text-[10px] text-slate-500 tabular-nums">
                Фандинг: {report.totalFundingR >= 0 ? `+${report.totalFundingR}R` : `${report.totalFundingR}R`}
              </div>
            </div>
            <div className="rounded-xl border border-border-subtle bg-bg-secondary p-3.5">
              <div className="text-[11px] text-slate-400">Итоговый R</div>
              <div
                className={`mt-1 text-lg font-bold tabular-nums ${
                  report.totalR >= 0 ? 'text-emerald-400' : 'text-rose-400'
                }`}
              >
                {report.totalR >= 0 ? `+${report.totalR}R` : `${report.totalR}R`}
              </div>
            </div>
            <div className="rounded-xl border border-border-subtle bg-bg-secondary p-3.5">
              <div className="text-[11px] text-slate-400">Profit Factor</div>
              <div className="mt-1 text-lg font-bold text-white tabular-nums">
                {report.profitFactor}
              </div>
            </div>
            <div className="rounded-xl border border-border-subtle bg-bg-secondary p-3.5">
              <div className="text-[11px] text-slate-400">Макс. просадка</div>
              <div className="mt-1 text-lg font-bold text-rose-400 tabular-nums">
                −{report.maxDrawdownR}R
              </div>
            </div>
            <div className="rounded-xl border border-border-subtle bg-bg-secondary p-3.5">
              <div className="text-[11px] text-slate-400">Brier Score</div>
              <div className="mt-1 text-lg font-bold text-sky-400 tabular-nums">
                {report.brierScoreCalibrated ?? report.brierScoreRaw ?? '—'}
              </div>
              {report.brierScoreRaw !== null && report.brierScoreCalibrated !== null && (
                <div className="text-[10px] text-slate-500 tabular-nums">
                  до калибр.: {report.brierScoreRaw}
                </div>
              )}
            </div>
          </div>

          {/* Предсказательная сила скора по каждой свече (источник — движок) */}
          <PredictivePowerCard report={report} />

          {/* Сравнение с бейзлайнами */}
          <div className="overflow-x-auto rounded-2xl border border-border-subtle bg-bg-secondary">
            <div className="border-b border-border-subtle px-5 py-3 text-sm font-bold text-white">
              Сравнение с бейзлайнами (на том же OOS-окне и с теми же издержками)
            </div>
            <table className="w-full text-left text-xs tabular-nums">
              <thead className="border-b border-border-subtle bg-bg-card text-[11px] uppercase text-slate-400">
                <tr>
                  <th className="px-4 py-3">Модель / Бейзлайн</th>
                  <th className="px-4 py-3">Сделок</th>
                  <th className="px-4 py-3">Винрейт (95% ДИ)</th>
                  <th className="px-4 py-3">Матожидание (R)</th>
                  <th className="px-4 py-3">Итоговый R</th>
                  <th className="px-4 py-3">Profit Factor</th>
                  <th className="px-4 py-3">Макс. просадка</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-border-subtle">
                <tr className="bg-emerald-500/5">
                  <td className="px-4 py-3 font-bold text-emerald-400">
                    SetupPulse ({report.mode === 'price_only' ? 'Price-only' : 'Full'})
                  </td>
                  <td className="px-4 py-3 text-white">{report.testTradesCount}</td>
                  <td className="px-4 py-3 text-white">
                    {report.winRatePct}% ({report.wilson95.lowPct}–{report.wilson95.highPct}%)
                  </td>
                  <td className="px-4 py-3 font-bold text-white">
                    {report.expectancyR >= 0 ? `+${report.expectancyR}R` : `${report.expectancyR}R`}
                  </td>
                  <td className="px-4 py-3 font-bold text-white">
                    {report.totalR >= 0 ? `+${report.totalR}R` : `${report.totalR}R`}
                  </td>
                  <td className="px-4 py-3 text-white">{report.profitFactor}</td>
                  <td className="px-4 py-3 text-rose-400">−{report.maxDrawdownR}R</td>
                </tr>
                {[
                  report.baselines.randomEntry,
                  report.baselines.emaTrend,
                  report.baselines.buyAndHold,
                ].map((b) => (
                  <tr key={b.name}>
                    <td className="px-4 py-3">
                      <div className="font-semibold text-slate-200">{b.name}</div>
                      <div className="text-[11px] text-slate-500">{b.description}</div>
                    </td>
                    <td className="px-4 py-3 text-slate-300">{b.tradesCount}</td>
                    <td className="px-4 py-3 text-slate-300">
                      {b.winRatePct}% ({b.wilson95.lowPct}–{b.wilson95.highPct}%)
                    </td>
                    <td className="px-4 py-3 text-slate-300">
                      {b.expectancyR >= 0 ? `+${b.expectancyR}R` : `${b.expectancyR}R`}
                    </td>
                    <td className="px-4 py-3 text-slate-300">
                      {b.totalR >= 0 ? `+${b.totalR}R` : `${b.totalR}R`}
                      {b.returnPct !== undefined && ` (${b.returnPct}%)`}
                    </td>
                    <td className="px-4 py-3 text-slate-300">{b.profitFactor}</td>
                    <td className="px-4 py-3 text-slate-400">−{b.maxDrawdownR}R</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>

          {/* Отложенная выборка Holdout (последние 2 месяца) */}
          <div className="rounded-2xl border border-sky-500/30 bg-bg-secondary p-5">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div className="text-sm font-bold text-sky-400">
                Отложенная выборка — последние {report.holdout.months} месяца (Holdout, не участвовала в обучении)
              </div>
              <div className="text-xs text-slate-400">
                {formatDateTime(report.holdout.periodStart)} — {formatDateTime(report.holdout.periodEnd)}
              </div>
            </div>
            <div className="mt-3 grid grid-cols-2 gap-3 text-xs sm:grid-cols-6 tabular-nums">
              <div>
                <div className="text-slate-400">Сделок Holdout</div>
                <div className="mt-0.5 font-bold text-white">{report.holdout.tradesCount}</div>
              </div>
              <div>
                <div className="text-slate-400">Винрейт (95% ДИ)</div>
                <div className="mt-0.5 font-bold text-white">
                  {report.holdout.winRatePct}% ({report.holdout.wilson95.lowPct}–{report.holdout.wilson95.highPct}%)
                </div>
              </div>
              <div>
                <div className="text-slate-400">Матожидание</div>
                <div className="mt-0.5 font-bold text-white">
                  {report.holdout.expectancyR >= 0 ? `+${report.holdout.expectancyR}R` : `${report.holdout.expectancyR}R`}
                </div>
              </div>
              <div>
                <div className="text-slate-400">Итоговый R</div>
                <div className="mt-0.5 font-bold text-white">
                  {report.holdout.totalR >= 0 ? `+${report.holdout.totalR}R` : `${report.holdout.totalR}R`}
                </div>
              </div>
              <div>
                <div className="text-slate-400">Profit Factor</div>
                <div className="mt-0.5 font-bold text-white">{report.holdout.profitFactor}</div>
              </div>
              <div>
                <div className="text-slate-400">Brier Score</div>
                <div className="mt-0.5 font-bold text-sky-400">
                  {report.holdout.brierScoreCalibrated ?? report.holdout.brierScoreRaw ?? '—'}
                </div>
              </div>
            </div>
          </div>

          <div className="grid grid-cols-1 gap-6 lg:grid-cols-12">
            <div className="rounded-2xl border border-border-subtle bg-bg-secondary p-5 lg:col-span-7">
              <div className="mb-2 text-sm font-bold text-white">
                Equity-кривая в R (вневыборочное окно)
              </div>
              {renderEquitySvg(report.equityCurve)}
            </div>

            <div className="rounded-2xl border border-border-subtle bg-bg-secondary p-5 lg:col-span-5">
              <div className="mb-2 text-sm font-bold text-white">
                График калибровки (ожидание vs факт)
              </div>
              {renderCalibrationSvg(report.buckets)}
              <div className="mt-1 text-[11px] text-slate-500">
                Пунктир — идеальная калибровка. Жёлтые точки — выборка {'n < 30'} («мало данных»).
              </div>
            </div>
          </div>

          {/* Таблица аудита слоёв и покрытия данными */}
          <div className="overflow-x-auto rounded-2xl border border-border-subtle bg-bg-secondary">
            <div className="border-b border-border-subtle px-5 py-3 text-sm font-bold text-white">
              Покрытие данными по слоям (аудит источников)
            </div>
            <table className="w-full text-left text-xs">
              <thead className="border-b border-border-subtle bg-bg-card text-[11px] uppercase text-slate-400">
                <tr>
                  <th className="px-4 py-3">Слой</th>
                  <th className="px-4 py-3">Есть ли история</th>
                  <th className="px-4 py-3">Источник</th>
                  <th className="px-4 py-3">Как используется</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-border-subtle">
                {report.layerCoverage.map((row) => (
                  <tr key={row.layerName}>
                    <td className="px-4 py-3 font-semibold text-white">{row.layerName}</td>
                    <td className="px-4 py-3">
                      {row.hasHistory ? (
                        <span className="inline-flex items-center gap-1 rounded bg-emerald-500/15 px-2 py-0.5 text-[11px] text-emerald-400">
                          <CheckCircle2 className="h-3 w-3" /> Да
                        </span>
                      ) : (
                        <span className="rounded bg-slate-700/60 px-2 py-0.5 text-[11px] text-slate-300">
                          Нет истории
                        </span>
                      )}
                    </td>
                    <td className="px-4 py-3 text-slate-300">{row.source}</td>
                    <td className="px-4 py-3 text-slate-400">{row.usageNote}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>

          {/* Корзины калибровки */}
          <div className="overflow-x-auto rounded-2xl border border-border-subtle bg-bg-secondary">
            <div className="border-b border-border-subtle px-5 py-3 text-sm font-bold text-white">
              Калибровка по корзинам скора
            </div>
            <table className="w-full text-left text-xs">
              <thead className="border-b border-border-subtle bg-bg-card text-[11px] uppercase text-slate-400">
                <tr>
                  <th className="px-4 py-3">Корзина скора (не калиброван)</th>
                  <th className="px-4 py-3">Сигналов (n)</th>
                  <th className="px-4 py-3">Факт. винрейт</th>
                  <th className="px-4 py-3">Вероятность (калибр.)</th>
                  <th className="px-4 py-3">Средний R</th>
                  <th className="px-4 py-3">Статус выборки</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-border-subtle tabular-nums">
                {report.buckets.map((b) => (
                  <tr key={b.bucket}>
                    <td className="px-4 py-3 font-bold text-white">{b.bucket}%</td>
                    <td className="px-4 py-3 text-slate-300">{b.count}</td>
                    <td className="px-4 py-3 font-semibold text-emerald-400">
                      {b.count > 0 ? `${b.winRatePct}%` : '—'}
                    </td>
                    <td className="px-4 py-3 text-sky-400">
                      {b.count > 0 ? `${b.calibratedPct}%` : '—'}
                    </td>
                    <td
                      className={`px-4 py-3 font-semibold ${
                        b.avgR >= 0 ? 'text-emerald-400' : 'text-rose-400'
                      }`}
                    >
                      {b.count > 0 ? `${b.avgR >= 0 ? '+' : ''}${b.avgR}R` : '—'}
                    </td>
                    <td className="px-4 py-3">
                      {b.count < 30 ? (
                        <span className="rounded bg-amber-500/15 px-2 py-0.5 text-[11px] text-amber-300">
                          мало данных ({'n < 30'})
                        </span>
                      ) : (
                        <span className="rounded bg-emerald-500/15 px-2 py-0.5 text-[11px] text-emerald-300">
                          достаточно данных
                        </span>
                      )}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>

          {/* Разбивка по месяцам */}
          {report.monthlyBreakdown.length > 0 && (
            <div className="overflow-x-auto rounded-2xl border border-border-subtle bg-bg-secondary">
              <div className="border-b border-border-subtle px-5 py-3 text-sm font-bold text-white">
                Разбивка по месяцам
              </div>
              <table className="w-full text-left text-xs tabular-nums">
                <thead className="border-b border-border-subtle bg-bg-card text-[11px] uppercase text-slate-400">
                  <tr>
                    <th className="px-4 py-3">Месяц</th>
                    <th className="px-4 py-3">Выборка</th>
                    <th className="px-4 py-3">Сделок</th>
                    <th className="px-4 py-3">Винрейт</th>
                    <th className="px-4 py-3">Фандинг (R)</th>
                    <th className="px-4 py-3">Итоговый R</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-border-subtle">
                  {report.monthlyBreakdown.map((m) => (
                    <tr key={m.month}>
                      <td className="px-4 py-3 font-bold text-white">{m.month}</td>
                      <td className="px-4 py-3">
                        {m.isHoldout ? (
                          <span className="rounded bg-sky-500/15 px-2 py-0.5 text-[11px] text-sky-300">
                            Holdout (2 мес.)
                          </span>
                        ) : (
                          <span className="text-slate-400">OOS</span>
                        )}
                      </td>
                      <td className="px-4 py-3 text-slate-300">{m.tradesCount}</td>
                      <td className="px-4 py-3 text-slate-300">{m.winRatePct}%</td>
                      <td className="px-4 py-3 text-slate-400">
                        {m.fundingR >= 0 ? `+${m.fundingR}R` : `${m.fundingR}R`}
                      </td>
                      <td
                        className={`px-4 py-3 font-bold ${
                          m.netR >= 0 ? 'text-emerald-400' : 'text-rose-400'
                        }`}
                      >
                        {m.netR >= 0 ? `+${m.netR}R` : `${m.netR}R`}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
        </>
      )}
    </div>
  );
}

