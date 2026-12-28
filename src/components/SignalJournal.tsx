'use client';

import React, { useCallback, useEffect, useState } from 'react';
import {
  Activity,
  BookOpen,
  Pause,
  Play,
  RefreshCw,
  Scale,
  Trash2,
} from 'lucide-react';
import { evaluateExperimentalShadowFilter } from '@/engine/shadowFilter';
import { formatPrice } from '@/engine/indicators';
import { SignalJournalEntry, Timeframe } from '@/types/setup';
import type { ShadowForwardStats, ShadowSignalRecord } from '@/server/shadowJournalDb';
import type { ShadowWorkerStatus } from '@/server/shadowWorker';

interface SignalJournalProps {
  entries: SignalJournalEntry[];
  onClear: () => void;
}

interface ShadowApiPayload {
  controlsAvailable: boolean;
  worker: ShadowWorkerStatus;
  stats: ShadowForwardStats;
  records: ShadowSignalRecord[];
}

function formatDateTime(ts: number): string {
  const d = new Date(ts);
  const pad = (n: number) => String(n).padStart(2, '0');
  return `${pad(d.getDate())}.${pad(d.getMonth() + 1)}.${d.getFullYear()} ${pad(
    d.getHours()
  )}:${pad(d.getMinutes())}`;
}

export function SignalJournal({ entries, onClear }: SignalJournalProps) {
  const [activeTab, setActiveTab] = useState<'shadow' | 'manual'>('shadow');
  const [shadowData, setShadowData] = useState<ShadowApiPayload | null>(null);
  const [loadingShadow, setLoadingShadow] = useState(false);
  const [tickBusy, setTickBusy] = useState(false);
  const [symbolFilter, setSymbolFilter] = useState<string>('ALL');
  const [tfFilter, setTfFilter] = useState<Timeframe | 'ALL'>('ALL');
  const [statusFilter, setStatusFilter] = useState<'ALL' | 'OPEN' | 'CLOSED'>('ALL');
  const [expandedId, setExpandedId] = useState<number | null>(null);

  // Опорные показатели бэктеста (если пользователь уже прогонял бэктест в текущей сессии, берём из sessionStorage)
  const [backtestRef, setBacktestRef] = useState<{
    winRatePct: number;
    avgNetR: number;
    trades: number;
  }>({
    winRatePct: 54.0,
    avgNetR: 0.35,
    trades: 0,
  });

  useEffect(() => {
    try {
      const raw = sessionStorage.getItem('setuppulse_last_backtest_summary');
      if (raw) {
        const parsed = JSON.parse(raw);
        if (typeof parsed.winRatePct === 'number' && typeof parsed.avgNetR === 'number') {
          setBacktestRef({
            winRatePct: parsed.winRatePct,
            avgNetR: parsed.avgNetR,
            trades: Number(parsed.trades ?? 0),
          });
        }
      }
    } catch {
      // ignore
    }
  }, []);

  const loadShadowJournal = useCallback(async () => {
    setLoadingShadow(true);
    try {
      const params = new URLSearchParams({
        symbol: symbolFilter,
        timeframe: tfFilter,
        status: statusFilter,
      });
      const res = await fetch(`/api/shadow-journal?${params.toString()}`, {
        cache: 'no-store',
      });
      if (res.ok) {
        const json = (await res.json()) as ShadowApiPayload;
        setShadowData(json);
      }
    } finally {
      setLoadingShadow(false);
    }
  }, [symbolFilter, tfFilter, statusFilter]);

  useEffect(() => {
    if (activeTab === 'shadow') {
      void loadShadowJournal();
      const id = setInterval(() => {
        void loadShadowJournal();
      }, 30_000);
      return () => clearInterval(id);
    }
  }, [activeTab, loadShadowJournal]);

  const handleWorkerAction = async (action: 'tick' | 'pause' | 'resume') => {
    setTickBusy(true);
    try {
      await fetch('/api/shadow-journal', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ action }),
      });
      await loadShadowJournal();
    } finally {
      setTickBusy(false);
    }
  };

  const hasAnyCalibrated = entries.some((e) => Boolean(e.isCalibrated));
  const stats = shadowData?.stats;
  const worker = shadowData?.worker;

  const wrDiffPp =
    stats && stats.closedSignals > 0
      ? Number((stats.winRatePct - backtestRef.winRatePct).toFixed(1))
      : null;
  const rDiff =
    stats && stats.closedSignals > 0
      ? Number((stats.avgNetR - backtestRef.avgNetR).toFixed(2))
      : null;
  const hasDegradation = wrDiffPp !== null && wrDiffPp < -10;

  return (
    <div className="mx-auto max-w-7xl space-y-6 p-4 sm:p-6">
      {/* Шапка и переключатель вкладок */}
      <div className="flex flex-wrap items-center justify-between gap-4 rounded-2xl border border-border-subtle bg-bg-secondary px-5 py-4">
        <div className="flex items-center gap-2.5">
          <BookOpen className="h-5 w-5 text-emerald-400" />
          <div>
            <h1 className="text-lg font-bold text-white">Журнал сигналов</h1>
            <p className="text-xs text-slate-400">
              Автоматический forward-тест на закрытых свечах и ручные снимки сетапов
            </p>
          </div>
        </div>

        <div className="flex items-center gap-2 rounded-xl border border-border-subtle bg-bg-card p-1">
          <button
            onClick={() => setActiveTab('shadow')}
            className={`rounded-lg px-3.5 py-1.5 text-xs font-semibold transition ${
              activeTab === 'shadow'
                ? 'bg-emerald-500/20 text-emerald-300 border border-emerald-500/40'
                : 'text-slate-400 hover:text-white'
            }`}
          >
            Теневой forward-тест {stats ? `(${stats.totalSignals})` : ''}
          </button>
          <button
            onClick={() => setActiveTab('manual')}
            className={`rounded-lg px-3.5 py-1.5 text-xs font-semibold transition ${
              activeTab === 'manual'
                ? 'bg-sky-500/20 text-sky-300 border border-sky-500/40'
                : 'text-slate-400 hover:text-white'
            }`}
          >
            Ручные снимки ({entries.length})
          </button>
        </div>
      </div>

      {activeTab === 'shadow' ? (
        <div className="space-y-6">
          {/* Индикатор фонового воркера */}
          <div className="flex flex-wrap items-center justify-between gap-4 rounded-2xl border border-border-subtle bg-bg-secondary px-5 py-3.5">
            <div className="flex flex-wrap items-center gap-3 text-xs">
              <span
                className={`inline-flex items-center gap-1.5 rounded-full px-2.5 py-1 font-semibold ${
                  worker?.paused
                    ? 'bg-amber-500/15 text-amber-300 border border-amber-500/30'
                    : 'bg-emerald-500/15 text-emerald-300 border border-emerald-500/30'
                }`}
              >
                <Activity className="h-3.5 w-3.5" />
                {worker?.paused
                  ? 'Воркер на паузе'
                  : worker?.busy
                  ? 'Сканирование свечей...'
                  : 'Фоновый воркер активен (M15 · H1 · H4)'}
              </span>
              <span className="text-slate-400">
                Пары: <strong className="text-slate-200">BTC, ETH, SOL, BNB, XRP, DOGE</strong>
              </span>
              {worker?.lastTickAt && (
                <span className="text-slate-400">
                  Последний проход: <strong className="text-slate-200">{formatDateTime(worker.lastTickAt)}</strong>
                </span>
              )}
              {worker?.lastError && (
                <span className="text-rose-400">Ошибка: {worker.lastError}</span>
              )}
            </div>

            <div className="flex items-center gap-2">
              {shadowData?.controlsAvailable && <>
              <button
                disabled={tickBusy || worker?.busy}
                onClick={() => void handleWorkerAction('tick')}
                className="flex items-center gap-1.5 rounded-xl border border-emerald-500/30 bg-emerald-500/10 px-3 py-1.5 text-xs font-semibold text-emerald-300 transition hover:bg-emerald-500/20 disabled:opacity-50"
              >
                <RefreshCw className={`h-3.5 w-3.5 ${tickBusy || worker?.busy ? 'animate-spin' : ''}`} />
                Проверить закрытые свечи
              </button>
              <button
                disabled={tickBusy}
                onClick={() => void handleWorkerAction(worker?.paused ? 'resume' : 'pause')}
                className="flex items-center gap-1.5 rounded-xl border border-border-subtle bg-bg-card px-3 py-1.5 text-xs font-semibold text-slate-300 transition hover:text-white disabled:opacity-50"
              >
                {worker?.paused ? <Play className="h-3.5 w-3.5" /> : <Pause className="h-3.5 w-3.5" />}
                {worker?.paused ? 'Возобновить' : 'Пауза'}
              </button>
              </>}
              <a
                href="/api/shadow-scores?format=csv"
                className="flex items-center gap-1.5 rounded-xl border border-border-subtle bg-bg-card px-3 py-1.5 text-xs font-semibold text-slate-300 transition hover:text-white"
                title="Скоры по каждой закрытой свече + форвардная доходность. Для проверки предсказательной силы (ic_test.py)"
              >
                Скачать CSV (все свечи)
              </a>
              {/* Кнопки «Сбросить» нет намеренно: журнал forward-теста — единственное честное свидетельство, его нельзя стирать из интерфейса. */}
            </div>
          </div>

          {/* Карточки сводки статистики forward-теста (B4) */}
          {stats && (
            <div className="grid grid-cols-2 gap-3 sm:grid-cols-3 lg:grid-cols-6">
              <div className="rounded-2xl border border-border-subtle bg-bg-secondary p-4">
                <div className="text-[11px] uppercase text-slate-400">Сигналов (закр / откр)</div>
                <div className="mt-1 text-xl font-bold text-white tabular-nums">
                  {stats.totalSignals}{' '}
                  <span className="text-xs font-normal text-slate-400">
                    ({stats.closedSignals} / {stats.openSignals})
                  </span>
                </div>
              </div>

              <div className="rounded-2xl border border-border-subtle bg-bg-secondary p-4">
                <div className="text-[11px] uppercase text-slate-400">Доля выигрышей (95% ДИ)</div>
                <div className="mt-1 text-xl font-bold text-emerald-400 tabular-nums">
                  {stats.closedSignals > 0 ? `${stats.winRatePct}%` : '—'}
                </div>
                <div className="mt-0.5 text-[11px] text-slate-400 tabular-nums">
                  {stats.closedSignals > 0
                    ? `ДИ Вилсона: ${stats.wilsonLowPct}%–${stats.wilsonHighPct}%`
                    : 'Нет закрытых сделок'}
                </div>
              </div>

              <div className="rounded-2xl border border-border-subtle bg-bg-secondary p-4">
                <div className="text-[11px] uppercase text-slate-400">Средний R / Сумма R</div>
                <div
                  className={`mt-1 text-xl font-bold tabular-nums ${
                    stats.avgNetR >= 0 ? 'text-emerald-400' : 'text-rose-400'
                  }`}
                >
                  {stats.closedSignals > 0
                    ? `${stats.avgNetR >= 0 ? '+' : ''}${stats.avgNetR.toFixed(2)}R`
                    : '—'}
                </div>
                <div className="mt-0.5 text-[11px] text-slate-400 tabular-nums">
                  Всего: {stats.totalNetR >= 0 ? '+' : ''}
                  {stats.totalNetR.toFixed(2)}R
                </div>
              </div>

              <div className="rounded-2xl border border-border-subtle bg-bg-secondary p-4">
                <div className="text-[11px] uppercase text-slate-400">Профит-фактор</div>
                <div className="mt-1 text-xl font-bold text-sky-400 tabular-nums">
                  {stats.closedSignals > 0 ? stats.profitFactor.toFixed(2) : '—'}
                </div>
                <div className="mt-0.5 text-[11px] text-slate-400 tabular-nums">
                  W: {stats.wins} · L: {stats.losses} · 48б: {stats.expired}
                </div>
              </div>

              <div className="rounded-2xl border border-border-subtle bg-bg-secondary p-4">
                <div className="text-[11px] uppercase text-slate-400">Макс. просадка</div>
                <div className="mt-1 text-xl font-bold text-rose-400 tabular-nums">
                  {stats.closedSignals > 0 ? `-${stats.maxDrawdownR.toFixed(2)}R` : '—'}
                </div>
                <div className="mt-0.5 text-[11px] text-slate-400">По закрытым сделкам</div>
              </div>

              <div className="rounded-2xl border border-border-subtle bg-bg-secondary p-4">
                <div className="text-[11px] uppercase text-slate-400">Ошибка вероятности</div>
                <div className="mt-1 text-xl font-bold text-slate-200 tabular-nums">
                  {stats.brierScore !== null ? stats.brierScore.toFixed(4) : 'Н/Д'}
                </div>
                <div className="mt-0.5 text-[11px] text-slate-400">
                  {stats.calibratedCount > 0
                    ? `Brier (${stats.calibratedCount} калибр.)`
                    : 'Только сырой скор'}
                </div>
              </div>
            </div>
          )}

          {/* Блок «Бэктест против Forward-тест» */}
          {stats && (
            <div
              className={`rounded-2xl border p-4 ${
                hasDegradation
                  ? 'border-rose-500/40 bg-rose-500/10'
                  : 'border-border-subtle bg-bg-secondary'
              }`}
            >
              <div className="flex flex-wrap items-center justify-between gap-3">
                <div className="flex items-center gap-2">
                  <Scale className="h-4 w-4 text-sky-400" />
                  <span className="text-xs font-bold uppercase tracking-wide text-white">
                    Бэктест против Forward-тест
                  </span>
                </div>
                {hasDegradation && (
                  <span className="rounded-lg bg-rose-500/20 px-2.5 py-1 text-xs font-semibold text-rose-300">
                    Деградация {'>'} 10 п.п.: модель переобучена или рынок сменил режим
                  </span>
                )}
              </div>

              <div className="mt-3 grid grid-cols-1 gap-3 text-xs sm:grid-cols-3 tabular-nums">
                <div className="rounded-xl border border-border-subtle bg-bg-card p-3">
                  <div className="text-slate-400">Бэктест (опорный)</div>
                  <div className="mt-1 font-bold text-slate-200">
                    Доля выигрышей: {backtestRef.winRatePct.toFixed(1)}% · Средний R:{' '}
                    {backtestRef.avgNetR >= 0 ? '+' : ''}
                    {backtestRef.avgNetR.toFixed(2)}R
                  </div>
                </div>
                <div className="rounded-xl border border-border-subtle bg-bg-card p-3">
                  <div className="text-slate-400">Forward-тест (реальные закрытые свечи)</div>
                  <div className="mt-1 font-bold text-white">
                    {stats.closedSignals > 0
                      ? `Доля выигрышей: ${stats.winRatePct.toFixed(1)}% · Средний R: ${
                          stats.avgNetR >= 0 ? '+' : ''
                        }${stats.avgNetR.toFixed(2)}R`
                      : 'Ожидание закрытия первых теневых сделок'}
                  </div>
                </div>
                <div className="rounded-xl border border-border-subtle bg-bg-card p-3">
                  <div className="text-slate-400">Расхождение (Forward − Бэктест)</div>
                  <div
                    className={`mt-1 font-bold ${
                      wrDiffPp === null
                        ? 'text-slate-400'
                        : hasDegradation
                        ? 'text-rose-400'
                        : 'text-emerald-400'
                    }`}
                  >
                    {wrDiffPp !== null && rDiff !== null
                      ? `${wrDiffPp >= 0 ? '+' : ''}${wrDiffPp} п.п. · ${
                          rDiff >= 0 ? '+' : ''
                        }${rDiff.toFixed(2)}R`
                      : '—'}
                  </div>
                </div>
              </div>
            </div>
          )}

          {/* Разбивки по режимам рынка и по 5 слоям */}
          {stats && (
            <div className="grid grid-cols-1 gap-4 lg:grid-cols-2">
              <div className="overflow-x-auto rounded-2xl border border-border-subtle bg-bg-secondary">
                <div className="border-b border-border-subtle px-4 py-2.5 text-xs font-bold uppercase text-slate-300">
                  Разрез по режимам рынка
                </div>
                <table className="w-full text-left text-xs tabular-nums">
                  <thead className="border-b border-border-subtle bg-bg-card text-[11px] text-slate-400">
                    <tr>
                      <th className="px-4 py-2">Режим</th>
                      <th className="px-4 py-2">Сигналов (закр.)</th>
                      <th className="px-4 py-2">Выигрышей</th>
                      <th className="px-4 py-2">Средний R</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-border-subtle">
                    {stats.byRegime.map((row) => (
                      <tr key={row.regime}>
                        <td className="px-4 py-2 font-semibold text-white">{row.regime}</td>
                        <td className="px-4 py-2 text-slate-300">
                          {row.total} ({row.closed})
                        </td>
                        <td className="px-4 py-2 text-emerald-400">
                          {row.closed > 0 ? `${row.winRatePct}%` : '—'}
                        </td>
                        <td
                          className={`px-4 py-2 font-semibold ${
                            row.avgNetR >= 0 ? 'text-emerald-400' : 'text-rose-400'
                          }`}
                        >
                          {row.closed > 0
                            ? `${row.avgNetR >= 0 ? '+' : ''}${row.avgNetR.toFixed(2)}R`
                            : '—'}
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>

              <div className="overflow-x-auto rounded-2xl border border-border-subtle bg-bg-secondary">
                <div className="border-b border-border-subtle px-4 py-2.5 text-xs font-bold uppercase text-slate-300">
                  Точность по 5 слоям на закрытых сделках
                </div>
                <table className="w-full text-left text-xs tabular-nums">
                  <thead className="border-b border-border-subtle bg-bg-card text-[11px] text-slate-400">
                    <tr>
                      <th className="px-4 py-2">Слой</th>
                      <th className="px-4 py-2">Выборка</th>
                      <th className="px-4 py-2">Совпало с исходом</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-border-subtle">
                    {stats.byLayer.map((row) => (
                      <tr key={row.layerId}>
                        <td className="px-4 py-2 font-semibold text-white">{row.title}</td>
                        <td className="px-4 py-2 text-slate-300">{row.samples}</td>
                        <td className="px-4 py-2 font-semibold text-sky-400">
                          {row.samples > 0 ? `${row.matchRatePct}% (${row.matchedCount}/${row.samples})` : '—'}
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            </div>
          )}

          {/* Фильтры и таблица теневых сигналов */}
          <div className="space-y-3">
            <div className="flex flex-wrap items-center gap-2 text-xs">
              <select
                value={symbolFilter}
                onChange={(e) => setSymbolFilter(e.target.value)}
                className="rounded-xl border border-border-subtle bg-bg-secondary px-3 py-1.5 text-slate-200"
              >
                <option value="ALL">Все пары (6)</option>
                <option value="BTCUSDT">BTCUSDT</option>
                <option value="ETHUSDT">ETHUSDT</option>
                <option value="SOLUSDT">SOLUSDT</option>
                <option value="BNBUSDT">BNBUSDT</option>
                <option value="XRPUSDT">XRPUSDT</option>
                <option value="DOGEUSDT">DOGEUSDT</option>
              </select>

              <select
                value={tfFilter}
                onChange={(e) => setTfFilter(e.target.value as Timeframe | 'ALL')}
                className="rounded-xl border border-border-subtle bg-bg-secondary px-3 py-1.5 text-slate-200"
              >
                <option value="ALL">Все ТФ</option>
                <option value="M15">M15</option>
                <option value="H1">H1</option>
                <option value="H4">H4</option>
              </select>

              <select
                value={statusFilter}
                onChange={(e) => setStatusFilter(e.target.value as 'ALL' | 'OPEN' | 'CLOSED')}
                className="rounded-xl border border-border-subtle bg-bg-secondary px-3 py-1.5 text-slate-200"
              >
                <option value="ALL">Все статусы</option>
                <option value="OPEN">Открытые</option>
                <option value="CLOSED">Закрытые</option>
              </select>

              {loadingShadow && <span className="text-slate-400">Обновление...</span>}
            </div>

            {!shadowData || shadowData.records.length === 0 ? (
              <div className="rounded-2xl border border-dashed border-border-subtle bg-bg-secondary/50 p-10 text-center text-sm text-slate-400">
                В теневом журнале пока нет сигналов по выбранному фильтру. Фоновый воркер автоматически
                фиксирует вердикты «ЛОНГ» и «ШОРТ» при закрытии свечей M15, H1 и H4.
              </div>
            ) : (
              <div className="overflow-x-auto rounded-2xl border border-border-subtle bg-bg-secondary">
                <table className="w-full text-left text-xs tabular-nums">
                  <thead className="border-b border-border-subtle bg-bg-card text-[11px] uppercase text-slate-400">
                    <tr>
                      <th className="px-3.5 py-3">Закрытие свечи</th>
                      <th className="px-3.5 py-3">Пара / ТФ</th>
                      <th className="px-3.5 py-3">Направление</th>
                      <th className="px-3.5 py-3">Режим</th>
                      <th className="px-3.5 py-3">Скор / Вер-ть</th>
                        <th className="px-3.5 py-3">Теневой фильтр</th>
                      <th className="px-3.5 py-3">Вход / SL / TP</th>
                      <th className="px-3.5 py-3">R:R (чист.)</th>
                      <th className="px-3.5 py-3">Свечей</th>
                      <th className="px-3.5 py-3">Исход / Итог R</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-border-subtle">
                    {shadowData.records.map((rec) => {
                      const isExpanded = expandedId === rec.id;
                        const shadowFilter = evaluateExperimentalShadowFilter({
                          direction: rec.direction,
                          entryPrice: rec.entryPrice,
                          stopLoss: rec.stopLoss,
                          layers: rec.layers,
                        });
                      return (
                        <React.Fragment key={rec.id}>
                          <tr
                            onClick={() => setExpandedId(isExpanded ? null : rec.id)}
                            className="cursor-pointer transition hover:bg-bg-card/60"
                          >
                            <td className="px-3.5 py-3 text-slate-400">
                              {formatDateTime(rec.candleCloseTime)}
                            </td>
                            <td className="px-3.5 py-3 font-bold text-white">
                              {rec.symbol} · {rec.timeframe}
                            </td>
                            <td
                              className={`px-3.5 py-3 font-bold ${
                                rec.direction === 'LONG' ? 'text-emerald-400' : 'text-rose-400'
                              }`}
                            >
                              {rec.direction === 'LONG' ? 'ЛОНГ' : 'ШОРТ'}
                            </td>
                            <td className="px-3.5 py-3 text-slate-300">{rec.regime}</td>
                            <td className="px-3.5 py-3 text-slate-200">
                              {rec.isCalibrated && rec.calibratedProb !== null
                                ? `${rec.calibratedProb}% (калибр.)`
                                : `${rec.rawScore}% (скор)`}
                            </td>
                            <td className="px-3.5 py-3 text-slate-300">
                              <td className="px-3.5 py-3">
                                <span
                                  title={shadowFilter.reasonText}
                                  className={`inline-block rounded-md px-2 py-0.5 text-[11px] font-semibold ${
                                    !shadowFilter.applicable
                                      ? 'bg-slate-800 text-slate-400'
                                      : shadowFilter.passed
                                        ? 'bg-emerald-500/15 text-emerald-300'
                                        : 'bg-slate-800 text-slate-400'
                                  }`}
                                >
                                  {shadowFilter.statusLabel}
                                </span>
                                {shadowFilter.stopDistancePct !== null && (
                                  <div className="mt-0.5 text-[10px] text-slate-500">
                                    стоп {shadowFilter.stopDistancePct.toFixed(2)}%
                                  </div>
                                )}
                              </td>
                              <span className="text-sky-400">${formatPrice(rec.entryPrice)}</span> /{' '}
                              <span className="text-rose-400">${formatPrice(rec.stopLoss)}</span> /{' '}
                              <span className="text-emerald-400">${formatPrice(rec.takeProfit)}</span>
                            </td>
                            <td className="px-3.5 py-3 text-slate-300">1:{rec.netRR.toFixed(2)}</td>
                            <td className="px-3.5 py-3 text-slate-400">{rec.barsElapsed}/48</td>
                            <td className="px-3.5 py-3 font-semibold">
                              {rec.status === 'OPEN' ? (
                                <span className="text-amber-300">ОТКРЫТ</span>
                              ) : rec.outcome === 'WIN_TP' ? (
                                <span className="text-emerald-400">
                                  ТЕЙК (+{rec.netResultR?.toFixed(2)}R)
                                </span>
                              ) : rec.outcome === 'LOSS_SL' ? (
                                <span className="text-rose-400">
                                  СТОП ({rec.netResultR?.toFixed(2)}R)
                                </span>
                              ) : (
                                <span className="text-slate-300">
                                  48 БАРОВ ({(rec.netResultR ?? 0) >= 0 ? '+' : ''}
                                  {rec.netResultR?.toFixed(2)}R)
                                </span>
                              )}
                            </td>
                          </tr>

                          {isExpanded && (
                            <tr className="bg-bg-card/40">
                              <td colSpan={9} className="px-4 py-3 text-xs text-slate-300">
                                <div className="grid grid-cols-1 gap-3 md:grid-cols-2">
                                  <div>
                                    <div className="font-semibold text-white">Вклады по 5 слоям:</div>
                                    <div className="mt-1 flex flex-wrap gap-2">
                                      {rec.layers.map((l) => (
                                        <span
                                          key={l.id}
                                          className="rounded-lg border border-border-subtle bg-bg-secondary px-2 py-1 text-[11px]"
                                        >
                                          {l.title}:{' '}
                                          <strong>
                                            {l.available
                                              ? `${l.score >= 0 ? '+' : ''}${l.score.toFixed(2)}`
                                              : 'Н/Д'}
                                          </strong>
                                        </span>
                                      ))}
                                    </div>
                                  </div>
                                  <div>
                                    <div className="font-semibold text-white">Детали расчёта:</div>
                                    <div className="mt-1 text-[11px] text-slate-400">
                                      Режим данных: {rec.activeMode} · Доля издержек в риске:{' '}
                                      {rec.costShareOfRiskPct.toFixed(1)}% · Накопленный фандинг:{' '}
                                      {rec.fundingAccruedPct >= 0 ? '+' : ''}
                                      {rec.fundingAccruedPct.toFixed(4)}%
                                      {rec.exitReason ? ` · Причина выхода: ${rec.exitReason}` : ''}
                                    </div>
                                  </div>
                                </div>
                              </td>
                            </tr>
                          )}
                        </React.Fragment>
                      );
                    })}
                  </tbody>
                </table>
              </div>
            )}
          </div>
        </div>
      ) : (
        /* Вкладка 2: Ручные снимки сетапов */
        <div className="space-y-4">
          {entries.length > 0 && (
            <div className="flex justify-end">
              <button
                onClick={onClear}
                className="flex items-center gap-1.5 rounded-xl border border-rose-500/30 bg-rose-500/10 px-3 py-2 text-xs font-semibold text-rose-300 transition hover:bg-rose-500/20"
              >
                <Trash2 className="h-3.5 w-3.5" />
                Очистить ручные снимки
              </button>
            </div>
          )}

          {entries.length === 0 ? (
            <div className="rounded-2xl border border-dashed border-border-subtle bg-bg-secondary/50 p-10 text-center text-sm text-slate-400">
              Пока нет ручных снимков на вход («ЛОНГ» или «ШОРТ»).
            </div>
          ) : (
            <div className="overflow-x-auto rounded-2xl border border-border-subtle bg-bg-secondary">
              <table className="w-full text-left text-xs tabular-nums">
                <thead className="border-b border-border-subtle bg-bg-card text-[11px] uppercase text-slate-400">
                  <tr>
                    <th className="px-4 py-3">Время снимка</th>
                    <th className="px-4 py-3">Пара / ТФ</th>
                    <th className="px-4 py-3">Направление</th>
                    <th className="px-4 py-3">
                      {hasAnyCalibrated ? 'Вероятность' : 'Скор (не калиброван)'}
                    </th>
                    <th className="px-4 py-3">Вход</th>
                    <th className="px-4 py-3">Стоп</th>
                    <th className="px-4 py-3">Тейк</th>
                    <th className="px-4 py-3">R:R</th>
                    <th className="px-4 py-3">Статус</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-border-subtle">
                  {entries.map((e) => {
                    const calibrated =
                      Boolean(e.isCalibrated) &&
                      e.calibratedProbability !== null &&
                      e.calibratedProbability !== undefined;
                    const displayVal = calibrated ? e.calibratedProbability! : e.probability;

                    return (
                      <tr key={e.id}>
                        <td className="px-4 py-3 text-slate-400">{formatDateTime(e.openedAt)}</td>
                        <td className="px-4 py-3 font-bold text-white">
                          {e.symbol} · {e.timeframe}
                        </td>
                        <td
                          className={`px-4 py-3 font-bold ${
                            e.direction === 'LONG' ? 'text-emerald-400' : 'text-rose-400'
                          }`}
                        >
                          {e.direction === 'LONG' ? 'ЛОНГ' : 'ШОРТ'}
                        </td>
                        <td className="px-4 py-3 font-semibold text-slate-200">
                          {displayVal}%{' '}
                          <span className="text-[10px] text-slate-500">
                            ({calibrated ? 'Вероятность' : 'Скор (не калиброван)'})
                          </span>
                        </td>
                        <td className="px-4 py-3 text-sky-400">${formatPrice(e.entry)}</td>
                        <td className="px-4 py-3 text-rose-400">${formatPrice(e.stopLoss)}</td>
                        <td className="px-4 py-3 text-emerald-400">${formatPrice(e.takeProfit)}</td>
                        <td className="px-4 py-3 text-slate-300">1:{e.rr.toFixed(2)}</td>
                        <td className="px-4 py-3 font-semibold">
                          {e.status === 'OPEN' ? (
                            <span className="text-amber-300">ОТКРЫТ</span>
                          ) : e.status === 'WIN_TP' ? (
                            <span className="text-emerald-400">ТЕЙК (+{e.resultR}R)</span>
                          ) : (
                            <span className="text-rose-400">СТОП (−1R)</span>
                          )}
                        </td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </div>
          )}
        </div>
      )}
    </div>
  );
}
