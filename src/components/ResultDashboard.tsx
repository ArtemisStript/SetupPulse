'use client';

import React, { useState } from 'react';
import {
  Bell,
  BellOff,
  CheckCircle2,
  ChevronDown,
  ChevronUp,
  Clock,
  HelpCircle,
  RefreshCw,
  ShieldAlert,
  Wifi,
  WifiOff,
  XCircle,
} from 'lucide-react';
import { evaluateExperimentalShadowFilter } from '@/engine/shadowFilter';
import { formatPrice } from '@/engine/indicators';
import { SetupEvaluation, Timeframe } from '@/types/setup';
import { CandleChart } from './CandleChart';
import { PositionCalc } from './PositionCalc';

interface ResultDashboardProps {
  evaluation: SetupEvaluation;
  countdownText: string;
  wsConnected: boolean;
  isRefreshing: boolean;
  alertsEnabled: boolean;
  onToggleAlerts: () => void;
  onChangeTimeframe: (tf: Timeframe) => void;
  onManualRefresh: () => void;
}

const TIMEFRAMES: Timeframe[] = ['M5', 'M15', 'M30', 'H1', 'H4', 'D1'];

export function ResultDashboard({
  evaluation,
  countdownText,
  wsConnected,
  isRefreshing,
  alertsEnabled,
  onToggleAlerts,
  onChangeTimeframe,
  onManualRefresh,
}: ResultDashboardProps) {
  const [detailsOpen, setDetailsOpen] = useState(false);

  const {
    symbol,
    timeframe,
    currentPrice,
    priceChange24hPct,
    verdict,
    verdictLabel,
    actionHint,
    activeMode,
    isCalibrated,
    calibrationModeNote,
    probability,
    calibratedProbability,
    longProb,
    shortProb,
    neutralProb,
    layers,
    levels,
    context,
    candles,
    liquidationEvents,
    calcBreakdown,
    entryConditions,
    entryScenarios,
  } = evaluation;

  const displayedMetric =
    isCalibrated && calibratedProbability !== null
      ? calibratedProbability
      : probability;
  const metricLabel = isCalibrated ? 'Вероятность' : 'Скор (не калиброван)';

  // Условие инвалидации сетапа для Блока 1
  // Направление берём из сетапа, а не из вердикта: при «ЖДАТЬ» вердикт не содержит направления,
  // и для шорта раньше выводилось «пробое НИЖЕ стоп-лосса», хотя стоп стоит выше входа.
  const invalidationText = levels
    ? evaluation.setupDirection === 'SHORT'
      ? `Инвалидация при закреплении выше стоп-лосса $${formatPrice(levels.stopLoss)} (риск ${levels.riskPct.toFixed(2)}%)`
      : `Инвалидация при пробое ниже стоп-лосса $${formatPrice(levels.stopLoss)} (риск ${levels.riskPct.toFixed(2)}%)`
    : calcBreakdown.vetoReasons.length > 0
    ? `Вход заблокирован: ${calcBreakdown.vetoReasons[0]}`
    : 'Ожидание подтверждения структуры и прохождения фильтра R:R';

  return (
    <div className="mx-auto max-w-7xl space-y-5 p-4 sm:p-6">
      {/* Верхняя панель тикера и активного режима */}
      <div className="flex flex-wrap items-center justify-between gap-3 rounded-2xl border border-border-subtle bg-bg-secondary px-5 py-3.5">
        <div className="flex flex-wrap items-center gap-3">
          <div>
            <div className="flex items-center gap-2">
              <span className="text-lg font-extrabold text-white">
                {symbol} PERP
              </span>
              <span className="rounded-md border border-border-subtle bg-bg-card px-2 py-0.5 text-[11px] font-semibold text-slate-300">
                {activeMode === 'full' ? 'Полный (5 слоёв)' : 'Только цена'}
              </span>
            </div>
            <div className="mt-0.5 flex items-center gap-2 text-xs text-slate-400 tabular-nums">
              <span className="font-bold text-slate-200">${formatPrice(currentPrice)}</span>
              <span
                className={
                  priceChange24hPct >= 0 ? 'text-emerald-400' : 'text-rose-400'
                }
              >
                {priceChange24hPct >= 0 ? '+' : ''}
                {priceChange24hPct.toFixed(2)}%
              </span>
            </div>
          </div>

          <div className="flex flex-wrap items-center gap-1 rounded-xl border border-border-subtle bg-bg-card p-1">
            {TIMEFRAMES.map((tf) => (
              <button
                key={tf}
                onClick={() => onChangeTimeframe(tf)}
                className={`rounded-lg px-2.5 py-1 text-xs font-semibold transition ${
                  timeframe === tf
                    ? 'bg-emerald-500 text-slate-950'
                    : 'text-slate-400 hover:text-white'
                }`}
              >
                {tf}
              </button>
            ))}
          </div>
        </div>

        <div className="flex flex-wrap items-center gap-2 text-xs">
          <span className="inline-flex items-center gap-1 rounded-xl border border-border-subtle bg-bg-card px-2.5 py-1.5 text-slate-300 tabular-nums">
            <Clock className="h-3.5 w-3.5 text-slate-400" />
            {countdownText}
          </span>

          <span
            className={`inline-flex items-center gap-1 rounded-xl border px-2.5 py-1.5 ${
              wsConnected
                ? 'border-emerald-500/30 bg-emerald-500/10 text-emerald-300'
                : 'border-amber-500/30 bg-amber-500/10 text-amber-300'
            }`}
          >
            {wsConnected ? <Wifi className="h-3.5 w-3.5" /> : <WifiOff className="h-3.5 w-3.5" />}
            {wsConnected ? 'Онлайн' : 'Офлайн'}
          </span>

          <button
            onClick={onToggleAlerts}
            className={`inline-flex items-center gap-1 rounded-xl border px-2.5 py-1.5 font-semibold transition ${
              alertsEnabled
                ? 'border-sky-500/30 bg-sky-500/10 text-sky-300'
                : 'border-border-subtle bg-bg-card text-slate-400'
            }`}
          >
            {alertsEnabled ? <Bell className="h-3.5 w-3.5" /> : <BellOff className="h-3.5 w-3.5" />}
            Алерты
          </button>

          <button
            disabled={isRefreshing}
            onClick={onManualRefresh}
            className="inline-flex items-center gap-1 rounded-xl border border-border-subtle bg-bg-card px-3 py-1.5 font-semibold text-slate-200 transition hover:bg-slate-800 disabled:opacity-50"
          >
            <RefreshCw className={`h-3.5 w-3.5 ${isRefreshing ? 'animate-spin' : ''}`} />
            Обновить
          </button>
        </div>
      </div>

      {/* БЛОК 1: Главный вердикт и шкала вероятности */}
      <div className="grid grid-cols-1 gap-4 rounded-2xl border border-border-subtle bg-bg-secondary p-5 lg:grid-cols-12">
        <div className="space-y-3 lg:col-span-7">
          <div className="flex flex-wrap items-center gap-2.5">
            <span
              className={`rounded-xl px-3 py-1 text-sm font-black tracking-wide ${
                verdict === 'LONG'
                  ? 'bg-emerald-500/20 text-emerald-300'
                  : verdict === 'SHORT'
                    ? 'bg-rose-500/20 text-rose-300'
                    : 'bg-slate-700/70 text-slate-200'
              }`}
            >
              {verdictLabel}
            </span>
            <span className="text-sm text-slate-300">{actionHint}</span>
          </div>

          <div className="flex items-start gap-2 rounded-xl border border-border-subtle bg-bg-card px-3 py-2 text-xs text-slate-300">
            <ShieldAlert className="mt-0.5 h-3.5 w-3.5 shrink-0 text-amber-400" />
            <span>{invalidationText}</span>
          </div>
          <div className="text-[11px] text-slate-500">
            Вердикт и скор считаются по закрытым свечам и обновляются на закрытии свечи; уровни входа, стоп, тейк и R:R — от текущей цены.
          </div>

          {(() => {
            const lvl = levels as { entry?: number; entryPrice?: number; stopLoss?: number } | null;
            const entryVal = lvl ? (lvl.entry ?? lvl.entryPrice ?? null) : null;
            const stopVal = lvl ? (lvl.stopLoss ?? null) : null;
            const sf = evaluateExperimentalShadowFilter({
              direction: evaluation.setupDirection,
              entryPrice: entryVal,
              stopLoss: stopVal,
              layers,
            });
            if (!sf.applicable) return null;
            return (
              <div className="flex flex-wrap items-center gap-2 rounded-xl border border-border-subtle bg-bg-card/80 px-3 py-1.5 text-[11px] text-slate-300">
                <span className="font-semibold text-slate-400">Теневой фильтр (черновик):</span>
                <span
                  className={`rounded-md px-2 py-0.5 font-bold ${
                    sf.passed
                      ? 'bg-emerald-500/15 text-emerald-300'
                      : 'bg-slate-700/70 text-slate-300'
                  }`}
                >
                  {sf.passed ? 'ПРОХОДИТ' : 'ОТСЕЯН'}
                </span>
                <span className="text-slate-400">{sf.reasonText}</span>
              </div>
            );
          })()}

          {calibrationModeNote && (
            <div className="text-[11px] text-slate-400">{calibrationModeNote}</div>
          )}
        </div>
        <div className="flex flex-col justify-center rounded-xl border border-border-subtle bg-bg-card p-4 lg:col-span-5">
          <div className="flex items-baseline justify-between">
            <span className="text-xs text-slate-400">{metricLabel}</span>
            <span className="text-2xl font-black text-white tabular-nums">
              {displayedMetric}%
            </span>
          </div>
          <div className="mt-2 flex h-2 overflow-hidden rounded-full bg-slate-800">
            <div style={{ width: `${longProb}%` }} className="bg-emerald-500" />
            <div style={{ width: `${neutralProb}%` }} className="bg-slate-600" />
            <div style={{ width: `${shortProb}%` }} className="bg-rose-500" />
          </div>
          <div className="mt-1.5 flex justify-between text-[11px] text-slate-400 tabular-nums">
            <span>Лонг {longProb}%</span>
            <span>Ожидание {neutralProb}%</span>
            <span>Шорт {shortProb}%</span>
          </div>
        </div>
      </div>

      {/* БЛОК 2: График и уровни + калькулятор позиции */}
      <div className="grid grid-cols-1 gap-5 lg:grid-cols-12">
        <div className="lg:col-span-7">
          <CandleChart
            candles={candles}
            levels={levels}
            liquidationEvents={liquidationEvents}
            symbol={symbol}
            timeframe={timeframe}
          />
        </div>
        <div className="lg:col-span-5">
          <PositionCalc levels={levels} symbol={symbol} verdict={verdict} />
        </div>
      </div>

      {/* БЛОК 3: Сценарии входа (1, 2, 3) и условия */}
      {((entryScenarios && entryScenarios.length > 0) || entryConditions.length > 0) && (
        <div className="space-y-3 rounded-2xl border border-border-subtle bg-bg-secondary p-5">
          <div className="text-sm font-bold text-white">
            3. Сценарии и условия входа
          </div>

          {entryScenarios && entryScenarios.length > 0 && (
            <div className="grid grid-cols-1 gap-3 md:grid-cols-3 tabular-nums">
              {entryScenarios.map((sc) => (
                <div
                  key={sc.id}
                  className={`rounded-xl border p-3.5 text-xs ${
                    sc.passed
                      ? 'border-emerald-500/35 bg-emerald-500/5'
                      : 'border-border-subtle bg-bg-card opacity-85'
                  }`}
                >
                  <div className="flex items-center justify-between gap-2">
                    <span className="font-bold text-white">{sc.name}</span>
                    <span
                      className={`rounded-md px-2 py-0.5 text-[10px] font-bold ${
                        sc.passed
                          ? 'bg-emerald-500/20 text-emerald-300'
                          : 'bg-rose-500/15 text-rose-300'
                      }`}
                    >
                      {sc.passed ? 'Прошёл фильтр' : 'Отклонён'}
                    </span>
                  </div>
                  <div className="mt-2 space-y-1 text-slate-300">
                    <div>
                      Вход: <strong className="text-sky-400">${formatPrice(sc.entryPrice)}</strong> ·
                      Стоп: <strong className="text-rose-400">${formatPrice(sc.stopLoss)}</strong> ·
                      Тейк: <strong className="text-emerald-400">${formatPrice(sc.takeProfit)}</strong>
                    </div>
                    <div>
                      Чистый R:R: <strong className="text-white">1:{sc.netRR.toFixed(2)}</strong>{' '}
                      <span className="text-slate-400">(грязн. 1:{sc.grossRR.toFixed(2)})</span> ·
                      Издержки: {sc.costShareOfRiskPct.toFixed(1)}% риска
                    </div>
                    {!sc.passed && sc.rejectReason && (
                      <div className="pt-1 text-[11px] text-rose-300">{sc.rejectReason}</div>
                    )}
                  </div>
                </div>
              ))}
            </div>
          )}

          {entryConditions.length > 0 && (
            <ul className="space-y-1.5 text-xs text-slate-300">
              {entryConditions.map((cond, idx) => (
                <li
                  key={idx}
                  className="rounded-xl border border-border-subtle bg-bg-card px-3.5 py-2"
                >
                  {cond}
                </li>
              ))}
            </ul>
          )}
        </div>
      )}

      {/* БЛОК 4: Контекст рынка */}
      <div className="grid grid-cols-2 gap-3 sm:grid-cols-5">
        <div className="rounded-xl border border-border-subtle bg-bg-secondary p-3.5 text-xs">
          <div className="text-slate-400">Сессия</div>
          <div className="mt-1 font-bold text-white">{context.session}</div>
        </div>
        <div className="rounded-xl border border-border-subtle bg-bg-secondary p-3.5 text-xs">
          <div className="text-slate-400">Тренды H1 / H4 / D1</div>
          <div className="mt-1 font-bold text-white">
            {context.h1Trend} / {context.h4Trend} / {context.d1Trend}
          </div>
        </div>
        <div className="rounded-xl border border-border-subtle bg-bg-secondary p-3.5 text-xs">
          <div className="text-slate-400">Зона диапазона</div>
          <div className="mt-1 font-bold text-white">
            {context.rangeZone} {context.rangePct !== null ? `(${context.rangePct}%)` : ''}
          </div>
        </div>
        <div className="rounded-xl border border-border-subtle bg-bg-secondary p-3.5 text-xs">
          <div className="text-slate-400">Funding (8ч)</div>
          <div className="mt-1 font-bold text-white tabular-nums">
            {context.fundingRatePct !== null ? `${context.fundingRatePct.toFixed(4)}%` : '—'}
          </div>
        </div>
        <div className="rounded-xl border border-border-subtle bg-bg-secondary p-3.5 text-xs">
          <div className="text-slate-400">OI Δ / L/S Ratio</div>
          <div className="mt-1 font-bold text-white tabular-nums">
            {context.oiChangePct !== null ? `${context.oiChangePct}%` : '—'} /{' '}
            {context.longShortRatio !== null ? context.longShortRatio : '—'}
          </div>
        </div>
      </div>

      {/* БЛОК 5: Детализация 5 слоёв и формула расчёта (свёрнуто по умолчанию) */}
      <div className="rounded-2xl border border-border-subtle bg-bg-secondary">
        <button
          type="button"
          onClick={() => setDetailsOpen((prev) => !prev)}
          className="flex w-full items-center justify-between px-5 py-4 text-left transition hover:bg-bg-card/40"
        >
          <div>
            <div className="text-sm font-bold text-white">
              5. Детализация по 5 слоям и формула расчёта
            </div>
            <div className="mt-0.5 text-xs text-slate-400">
              {layers
                .map((l) => `${l.name}: ${l.available ? `${l.score >= 0 ? '+' : ''}${l.score.toFixed(2)}` : 'Н/Д'}`)
                .join(' · ')}
            </div>
          </div>
          <div className="flex items-center gap-1.5 rounded-xl border border-border-subtle bg-bg-card px-3 py-1.5 text-xs font-semibold text-slate-300">
            <span>{detailsOpen ? 'Свернуть' : 'Развернуть'}</span>
            {detailsOpen ? <ChevronUp className="h-4 w-4" /> : <ChevronDown className="h-4 w-4" />}
          </div>
        </button>

        {detailsOpen && (
          <div className="space-y-4 border-t border-border-subtle p-5">
            {/* Прозрачная сводка формулы расчёта */}
            <div className="rounded-xl border border-border-subtle bg-bg-card p-4 text-xs text-slate-300 tabular-nums">
              <div className="font-bold text-white">Формула расчёта и фильтры:</div>
              <div className="mt-1 text-slate-400">{calcBreakdown.formulaText}</div>
              <div className="mt-2 flex flex-wrap gap-3 text-[11px]">
                <span>Сырой Лонг: {calcBreakdown.rawLongPct}%</span>
                <span>Сырой Шорт: {calcBreakdown.rawShortPct}%</span>
                <span>Штраф за конфликт: −{calcBreakdown.conflictPenaltyPct}%</span>
                <span>
                  Итог: ЛОНГ {calcBreakdown.finalLongPct}% / Ожидание{' '}
                  {calcBreakdown.finalNeutralPct}% / ШОРТ {calcBreakdown.finalShortPct}%
                </span>
              </div>
              {calcBreakdown.vetoReasons.length > 0 && (
                <div className="mt-2 text-[11px] text-amber-300">
                  Причины вето: {calcBreakdown.vetoReasons.join('; ')}
                </div>
              )}
            </div>

            {/* 5 слоёв и их критерии */}
            <div className="space-y-3">
              {layers.map((layer) => (
                <div
                  key={layer.id}
                  className="rounded-xl border border-border-subtle bg-bg-card p-4 text-xs"
                >
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <div className="font-bold text-white">
                      {layer.name}{' '}
                      <span className="font-normal text-slate-400">
                        (вес: {layer.effectiveWeight}%, скор: {layer.score >= 0 ? '+' : ''}
                        {layer.score.toFixed(2)})
                      </span>
                    </div>
                    <div className="text-slate-300">{layer.summary}</div>
                  </div>
                  {layer.criteria.length > 0 && (
                    <div className="mt-2.5 space-y-1.5 border-t border-border-subtle pt-2.5">
                      {layer.criteria.map((c) => (
                        <div key={c.id} className="flex items-start gap-2">
                          {c.status === 'pass' ? (
                            <CheckCircle2 className="mt-0.5 h-3.5 w-3.5 shrink-0 text-emerald-400" />
                          ) : c.status === 'fail' ? (
                            <XCircle className="mt-0.5 h-3.5 w-3.5 shrink-0 text-rose-400" />
                          ) : (
                            <HelpCircle className="mt-0.5 h-3.5 w-3.5 shrink-0 text-amber-400" />
                          )}
                          <div>
                            <span className="font-semibold text-slate-200">{c.title}: </span>
                            <span className="text-slate-400">{c.explanation}</span>
                          </div>
                        </div>
                      ))}
                    </div>
                  )}
                </div>
              ))}
            </div>
          </div>
        )}
      </div>
    </div>
  );
}