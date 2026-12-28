'use client';
import React, { useState } from 'react';
import { Activity, ArrowRight, ShieldAlert } from 'lucide-react';
import { QUICK_CHIPS, TIMEFRAME_CONFIG } from '@/lib/ticker';
import { Timeframe } from '@/types/setup';

interface StartScreenProps {
  selectedTimeframe: Timeframe;
  onSelectTimeframe: (tf: Timeframe) => void;
  onSubmitQuery: (query: string, tf: Timeframe) => void;
  isLoading: boolean;
  error: string | null;
}

const TIMEFRAMES: Timeframe[] = ['M5', 'M15', 'M30', 'H1', 'H4', 'D1'];

export function StartScreen({ selectedTimeframe, onSelectTimeframe, onSubmitQuery, isLoading, error }: StartScreenProps) {
  const [input, setInput] = useState('');

  const handleSubmit = (e: React.FormEvent) => {
    e.preventDefault();
    if (!input.trim() || isLoading) return;
    onSubmitQuery(input, selectedTimeframe);
  };

  return (
    <div className="flex min-h-[calc(100vh-65px)] flex-col items-center justify-between px-4 py-12 lg:min-h-screen">
      <div />
      <div className="w-full max-w-2xl space-y-8 text-center">
        <div className="space-y-4">
          <div className="mx-auto flex h-16 w-16 items-center justify-center rounded-2xl border border-emerald-500/30 bg-gradient-to-br from-emerald-500/20 via-cyan-500/10 to-transparent shadow-lg shadow-emerald-950/30">
            <Activity className="h-8 w-8 text-emerald-400" />
          </div>
          <h1 className="text-3xl font-bold tracking-tight text-white sm:text-4xl">SetupPulse</h1>
          <p className="mx-auto max-w-lg text-base text-slate-400 sm:text-lg">
            Напиши монету — проверю цепочку входа и скажу: заходить или ждать
          </p>
        </div>

        <div className="flex flex-wrap items-center justify-center gap-1.5">
          {TIMEFRAMES.map((tf) => (
            <button
              key={tf}
              type="button"
              onClick={() => onSelectTimeframe(tf)}
              className={`rounded-lg px-3.5 py-1.5 text-xs font-semibold transition ${
                selectedTimeframe === tf
                  ? 'bg-emerald-500 text-slate-950 shadow-sm shadow-emerald-500/30'
                  : 'border border-border-subtle bg-bg-card text-slate-400 hover:border-slate-600 hover:text-white'
              }`}
            >
              {TIMEFRAME_CONFIG[tf].label}
            </button>
          ))}
        </div>

        <form onSubmit={handleSubmit} className="relative mx-auto max-w-xl">
          <div className="flex items-center rounded-2xl border border-border-subtle bg-bg-card p-2 shadow-2xl transition focus-within:border-emerald-500/50">
            <input
              type="text"
              value={input}
              onChange={(e) => setInput(e.target.value)}
              placeholder="Введи тикер или название: BTC, ETHUSDT, «солана»..."
              disabled={isLoading}
              className="w-full bg-transparent px-4 py-3 text-sm text-white placeholder-slate-500 focus:outline-none sm:text-base"
            />
            <button
              type="submit"
              disabled={isLoading || !input.trim()}
              className="flex shrink-0 items-center gap-2 rounded-xl bg-gradient-to-r from-emerald-500 to-teal-400 px-5 py-3 text-sm font-semibold text-slate-950 transition hover:opacity-95 disabled:cursor-not-allowed disabled:opacity-40"
            >
              {isLoading ? 'Сверка...' : 'Проверить'}
              <ArrowRight className="h-4 w-4" />
            </button>
          </div>
        </form>

        <div className="flex flex-wrap items-center justify-center gap-2">
          <span className="text-xs text-slate-500">Быстрый выбор:</span>
          {QUICK_CHIPS.map((chip) => (
            <button
              key={chip.symbol}
              type="button"
              disabled={isLoading}
              onClick={() => onSubmitQuery(chip.symbol, selectedTimeframe)}
              className="rounded-full border border-border-subtle bg-bg-secondary px-3.5 py-1 text-xs font-medium text-slate-300 transition hover:border-emerald-500/40 hover:bg-bg-hover hover:text-white"
            >
              {chip.label}
            </button>
          ))}
        </div>

        {error && (
          <div className="mx-auto flex max-w-xl items-center gap-2.5 rounded-xl border border-rose-500/30 bg-rose-500/10 px-4 py-3 text-left text-xs text-rose-300">
            <ShieldAlert className="h-4 w-4 shrink-0 text-rose-400" />
            <span>{error}</span>
          </div>
        )}
      </div>

      <footer className="mt-10 text-center text-xs text-slate-500">Не является финансовой рекомендацией</footer>
    </div>
  );
}