'use client';

import React from 'react';
import { Activity, BookOpen, BarChart3, Compass, Clock, PlusCircle } from 'lucide-react';
import { RecentCheck, Timeframe } from '@/types/setup';

export type ActiveTab = 'setup' | 'journal' | 'stats' | 'discovery';

interface SidebarProps {
  activeTab: ActiveTab;
  onSelectTab: (tab: ActiveTab) => void;
  activeSymbol: string | null;
  activeTimeframe: Timeframe;
  recentChecks: RecentCheck[];
  openSignalsCount: number;
  onNewCheck: () => void;
  onSelectSymbol: (symbol: string, timeframe?: Timeframe) => void;
}

function formatSnapshotTime(ts: number): string {
  const d = new Date(ts);
  const pad = (n: number) => String(n).padStart(2, '0');
  return `${pad(d.getDate())}.${pad(d.getMonth() + 1)} ${pad(d.getHours())}:${pad(d.getMinutes())}`;
}

export function Sidebar({
  activeTab,
  onSelectTab,
  activeSymbol,
  recentChecks,
  openSignalsCount,
  onNewCheck,
  onSelectSymbol,
}: SidebarProps) {
  return (
    <aside className="flex w-full flex-col justify-between border-b border-border-subtle bg-bg-secondary p-4 lg:min-h-screen lg:w-64 lg:border-b-0 lg:border-r">
      <div className="space-y-6">
        <div className="flex items-center justify-between">
          <div className="flex items-center gap-2.5">
            <div className="flex h-8 w-8 items-center justify-center rounded-xl bg-emerald-500/15 text-emerald-400">
              <Activity className="h-4 w-4" />
            </div>
            <span className="text-base font-extrabold tracking-tight text-white">
              SetupPulse
            </span>
          </div>
          <button
            onClick={() => {
              onSelectTab('setup');
              onNewCheck();
            }}
            title="Новая проверка"
            className="rounded-lg border border-border-subtle bg-bg-card p-1.5 text-slate-300 transition hover:bg-bg-hover hover:text-white"
          >
            <PlusCircle className="h-4 w-4" />
          </button>
        </div>

        <nav className="space-y-1 text-xs font-semibold">
          <button
            onClick={() => onSelectTab('setup')}
            className={`flex w-full items-center justify-between rounded-xl px-3 py-2.5 transition ${
              activeTab === 'setup'
                ? 'bg-emerald-500/15 text-emerald-400'
                : 'text-slate-400 hover:bg-bg-card hover:text-white'
            }`}
          >
            <span className="flex items-center gap-2">
              <Activity className="h-4 w-4" />
              Анализ сетапа
            </span>
          </button>

          <button
            onClick={() => onSelectTab('journal')}
            className={`flex w-full items-center justify-between rounded-xl px-3 py-2.5 transition ${
              activeTab === 'journal'
                ? 'bg-emerald-500/15 text-emerald-400'
                : 'text-slate-400 hover:bg-bg-card hover:text-white'
            }`}
          >
            <span className="flex items-center gap-2">
              <BookOpen className="h-4 w-4" />
              Журнал сигналов
            </span>
            {openSignalsCount > 0 && (
              <span className="rounded-full bg-emerald-500/20 px-2 py-0.5 text-[11px] font-bold text-emerald-400 tabular-nums">
                {openSignalsCount}
              </span>
            )}
          </button>

          <button
            onClick={() => onSelectTab('stats')}
            className={`flex w-full items-center justify-between rounded-xl px-3 py-2.5 transition ${
              activeTab === 'stats'
                ? 'bg-emerald-500/15 text-emerald-400'
                : 'text-slate-400 hover:bg-bg-card hover:text-white'
            }`}
          >
            <span className="flex items-center gap-2">
              <BarChart3 className="h-4 w-4" />
              Статистика и бэктест
            </span>
          </button>
        </nav>

        {recentChecks.length > 0 && (
          <div className="space-y-2">
            <div className="px-1 text-[11px] font-semibold uppercase tracking-wider text-slate-500">
              Недавние
            </div>
            <div className="space-y-1.5">
              {recentChecks.map((item) => {
                const calibrated =
                  Boolean(item.isCalibrated) &&
                  item.calibratedProbability !== null &&
                  item.calibratedProbability !== undefined;
                const val = calibrated
                  ? item.calibratedProbability!
                  : item.probability;
                const metricLabel = calibrated
                  ? 'Вероятность'
                  : 'Скор (не калиброван)';

                return (
                  <button
                    key={`${item.symbol}_${item.timeframe}`}
                    onClick={() => {
                      onSelectTab('setup');
                      onSelectSymbol(item.symbol, item.timeframe);
                    }}
                    className={`w-full rounded-xl border px-3 py-2 text-left text-xs transition ${
                      activeSymbol === item.symbol
                        ? 'border-emerald-500/30 bg-bg-card text-white'
                        : 'border-border-subtle bg-bg-card/50 text-slate-300 hover:bg-bg-hover'
                    }`}
                  >
                    <div className="flex items-center justify-between font-bold">
                      <span>
                        {item.symbol} · {item.timeframe}
                      </span>
                      <span
                        className={
                          item.verdict === 'LONG'
                            ? 'text-emerald-400'
                            : item.verdict === 'SHORT'
                              ? 'text-rose-400'
                              : 'text-slate-400'
                        }
                      >
                        {item.verdict === 'LONG'
                          ? 'ЛОНГ'
                          : item.verdict === 'SHORT'
                            ? 'ШОРТ'
                            : 'ЖДАТЬ'}
                      </span>
                    </div>
                    <div className="mt-1 flex items-center justify-between text-[11px] text-slate-400 tabular-nums">
                      <span>
                        {metricLabel}: <strong className="text-slate-200">{val}%</strong>
                      </span>
                    </div>
                    <div className="mt-0.5 flex items-center gap-1 text-[10px] text-slate-500 tabular-nums">
                      <Clock className="h-3 w-3" />
                      <span>Снимок: {formatSnapshotTime(item.timestamp)}</span>
                    </div>
                  </button>
                );
              })}
            </div>
          </div>
        )}
      </div>

      <div className="hidden pt-4 text-[11px] text-slate-500 lg:block">
        Binance USDT-M Futures
      </div>
    </aside>
  );
}

