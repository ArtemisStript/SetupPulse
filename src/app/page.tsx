'use client';

import React, { useCallback, useEffect, useRef, useState } from 'react';
import { ResultDashboard } from '@/components/ResultDashboard';
import { ActiveTab, Sidebar } from '@/components/Sidebar';
import { SignalJournal } from '@/components/SignalJournal';
import { StartScreen } from '@/components/StartScreen';
import { StatsView } from '@/components/StatsView';
import { EdgeDiscoveryView } from '@/components/EdgeDiscoveryView';
import { evaluateSetup } from '@/engine/evaluator';
import { TARGET_WINDOW_CANDLES } from '@/config/setupConfig';
import {
  requestBrowserAlertPermission,
  triggerSetupEntryAlert,
} from '@/lib/alerts';
import { fetchMarketBundle, subscribeFuturesStream } from '@/lib/binance';
import {
  loadJournal,
  recordEntrySignalIfNew,
  saveJournal,
  updateOpenSignalsWithPrice,
} from '@/lib/journal';
import { normalizeTicker, TIMEFRAME_CONFIG } from '@/lib/ticker';
import {
  Candle,
  LiquidationEvent,
  MarketBundle,
  OrderFlowSnapshot,
  RecentCheck,
  SetupEvaluation,
  SignalJournalEntry,
  StoredCalibration,
  Timeframe,
  VerdictType,
} from '@/types/setup';

const RECENT_STORAGE_KEY = 'setuppulse_recent_v1';
const CALIBRATION_STORAGE_KEY = 'setuppulse_calibration_v2';
const TICK_THROTTLE_MS = 1000;

function formatCountdown(durationMs: number, nowMs: number): string {
  const remainingMs = durationMs - (nowMs % durationMs);
  const totalSec = Math.max(0, Math.floor(remainingMs / 1000));
  const hrs = Math.floor(totalSec / 3600);
  const mins = Math.floor((totalSec % 3600) / 60);
  const secs = totalSec % 60;
  const pad = (n: number) => String(n).padStart(2, '0');
  return hrs > 0
    ? `${pad(hrs)}:${pad(mins)}:${pad(secs)}`
    : `${pad(mins)}:${pad(secs)}`;
}

export default function HomePage() {
  const [activeTab, setActiveTab] = useState<ActiveTab>('setup');
  const [selectedTimeframe, setSelectedTimeframe] = useState<Timeframe>('H1');
  const [activeSymbol, setActiveSymbol] = useState<string | null>(null);
  const [evaluation, setEvaluation] = useState<SetupEvaluation | null>(null);
  const [recentChecks, setRecentChecks] = useState<RecentCheck[]>([]);
  const [journalEntries, setJournalEntries] = useState<SignalJournalEntry[]>([]);
  const [alertsEnabled, setAlertsEnabled] = useState(false);
  const [isLoading, setIsLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [wsConnected, setWsConnected] = useState(true);
  const [countdownText, setCountdownText] = useState('--:--');

  const bundleRef = useRef<MarketBundle | null>(null);
  const wsConnectedRef = useRef<boolean>(true);
  const lastEvalTsRef = useRef<number>(0);
  const throttleTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const liqBufferRef = useRef<LiquidationEvent[]>([]);
  const prevVerdictRef = useRef<Record<string, VerdictType>>({});
  const calibrationMapRef = useRef<Record<string, StoredCalibration>>({});

  useEffect(() => {
    setJournalEntries(loadJournal());
    try {
      const savedRecent = localStorage.getItem(RECENT_STORAGE_KEY);
      if (savedRecent) {
        const parsed = JSON.parse(savedRecent);
        if (Array.isArray(parsed)) setRecentChecks(parsed);
      }
      const savedCal = localStorage.getItem(CALIBRATION_STORAGE_KEY);
      if (savedCal) {
        calibrationMapRef.current = JSON.parse(savedCal);
      }
    } catch {}
    if (typeof window !== 'undefined' && 'Notification' in window) {
      setAlertsEnabled(Notification.permission === 'granted');
    }
  }, []);

  const handleToggleAlerts = async () => {
    if (alertsEnabled) {
      setAlertsEnabled(false);
      return;
    }
    const granted = await requestBrowserAlertPermission();
    setAlertsEnabled(granted);
  };

  const handleCalibrationReady = useCallback(
    (sym: string, tf: Timeframe, calibration: StoredCalibration) => {
      const key = `${sym}_${tf}`;
      calibrationMapRef.current[key] = calibration;
      try {
        localStorage.setItem(
          CALIBRATION_STORAGE_KEY,
          JSON.stringify(calibrationMapRef.current)
        );
      } catch {}
      if (
        bundleRef.current &&
        bundleRef.current.symbol === sym &&
        bundleRef.current.timeframe === tf
      ) {
        bundleRef.current = {
          ...bundleRef.current,
          calibration,
          wsConnected: wsConnectedRef.current,
        };
        const updated = evaluateSetup(bundleRef.current, Date.now());
        setEvaluation(updated);
      }
    },
    []
  );

  const saveRecent = useCallback((evalResult: SetupEvaluation) => {
    setRecentChecks((prev) => {
      const filtered = prev.filter(
        (i) =>
          !(i.symbol === evalResult.symbol && i.timeframe === evalResult.timeframe)
      );
      const updated: RecentCheck[] = [
        {
          symbol: evalResult.symbol,
          timeframe: evalResult.timeframe,
          verdict: evalResult.verdict,
          probability: evalResult.probability,
          calibratedProbability: evalResult.calibratedProbability,
          isCalibrated: evalResult.isCalibrated,
          timestamp: evalResult.timestamp,
        },
        ...filtered,
      ].slice(0, 8);
      try {
        localStorage.setItem(RECENT_STORAGE_KEY, JSON.stringify(updated));
      } catch {}
      return updated;
    });
  }, []);

  const processVerdictSideEffects = useCallback(
    (nextEval: SetupEvaluation, latestCandle?: Candle) => {
      if (nextEval.isStale) return;
      const pairKey = `${nextEval.symbol}_${nextEval.timeframe}`;
      const prevVerdict = prevVerdictRef.current[pairKey];

      if (
        (nextEval.verdict === 'LONG' || nextEval.verdict === 'SHORT') &&
        prevVerdict !== nextEval.verdict &&
        alertsEnabled
      ) {
        triggerSetupEntryAlert(nextEval);
      }
      prevVerdictRef.current[pairKey] = nextEval.verdict;

      setJournalEntries((prev) => {
        let updated = updateOpenSignalsWithPrice(
          prev,
          nextEval.symbol,
          nextEval.currentPrice,
          latestCandle,
          nextEval.timestamp
        );
        updated = recordEntrySignalIfNew(updated, nextEval);
        return updated;
      });
    },
    [alertsEnabled]
  );

  const scheduleThrottledRecalc = useCallback(
    (forceImmediate = false, persistRecent = false) => {
      if (!wsConnectedRef.current) return;

      const now = Date.now();
      const elapsed = now - lastEvalTsRef.current;

      if (forceImmediate || elapsed >= TICK_THROTTLE_MS) {
        if (throttleTimerRef.current) {
          clearTimeout(throttleTimerRef.current);
          throttleTimerRef.current = null;
        }
        lastEvalTsRef.current = now;
        if (bundleRef.current) {
          const nextEval = evaluateSetup(
            {
              ...bundleRef.current,
              wsConnected: wsConnectedRef.current,
              liquidationEvents: liqBufferRef.current,
            },
            now
          );
          setEvaluation(nextEval);
          const lastCandle =
            bundleRef.current.targetCandles[
              bundleRef.current.targetCandles.length - 1
            ];
          processVerdictSideEffects(nextEval, lastCandle);
          if (persistRecent) saveRecent(nextEval);
        }
        return;
      }

      if (!throttleTimerRef.current) {
        throttleTimerRef.current = setTimeout(() => {
          throttleTimerRef.current = null;
          if (!wsConnectedRef.current) return;
          const ts = Date.now();
          lastEvalTsRef.current = ts;
          if (bundleRef.current) {
            const nextEval = evaluateSetup(
              {
                ...bundleRef.current,
                wsConnected: wsConnectedRef.current,
                liquidationEvents: liqBufferRef.current,
              },
              ts
            );
            setEvaluation(nextEval);
            const lastCandle =
              bundleRef.current.targetCandles[
                bundleRef.current.targetCandles.length - 1
              ];
            processVerdictSideEffects(nextEval, lastCandle);
          }
        }, TICK_THROTTLE_MS - elapsed);
      }
    },
    [processVerdictSideEffects, saveRecent]
  );

  const runAnalysis = useCallback(
    async (rawQuery: string, tf: Timeframe) => {
      const symbol = normalizeTicker(rawQuery);
      if (!symbol) {
        setError('Введите корректный тикер монеты (например, BTC или SOL).');
        return;
      }
      setIsLoading(true);
      setError(null);
      setSelectedTimeframe(tf);
      liqBufferRef.current = [];

      try {
        const bundle = await fetchMarketBundle(symbol, tf);
        const calKey = `${symbol}_${tf}`;
        bundle.calibration = calibrationMapRef.current[calKey] ?? null;
        bundle.wsConnected = true;
        bundle.liquidationEvents = [];
        wsConnectedRef.current = true;
        setWsConnected(true);
        bundleRef.current = bundle;

        const now = Date.now();
        lastEvalTsRef.current = now;
        const result = evaluateSetup(bundle, now);
        setActiveSymbol(symbol);
        setEvaluation(result);
        saveRecent(result);
        processVerdictSideEffects(
          result,
          bundle.targetCandles[bundle.targetCandles.length - 1]
        );
      } catch (err) {
        setError(
          err instanceof Error
            ? err.message
            : 'Не удалось загрузить данные Binance USDT-M Futures'
        );
      } finally {
        setIsLoading(false);
      }
    },
    [processVerdictSideEffects, saveRecent]
  );

  useEffect(() => {
    const durationMs = TIMEFRAME_CONFIG[selectedTimeframe].durationMs;
    const tick = () => setCountdownText(formatCountdown(durationMs, Date.now()));
    tick();
    const timer = setInterval(tick, 1000);
    return () => clearInterval(timer);
  }, [selectedTimeframe]);

  useEffect(() => {
    if (!activeSymbol) return;

    const unsubscribe = subscribeFuturesStream(
      activeSymbol,
      selectedTimeframe,
      {
        onStatusChange: (connected) => {
          wsConnectedRef.current = connected;
          setWsConnected(connected);
          if (!connected) {
            if (throttleTimerRef.current) {
              clearTimeout(throttleTimerRef.current);
              throttleTimerRef.current = null;
            }
            if (bundleRef.current) {
              setEvaluation(
                evaluateSetup(
                  { ...bundleRef.current, wsConnected: false },
                  Date.now()
                )
              );
            }
          } else {
            scheduleThrottledRecalc(true, false);
          }
        },
        onTickerPrice: (lastPrice: number, priceChangePct?: number) => {
          if (!wsConnectedRef.current) return;
          const currentBundle = bundleRef.current;
          if (!currentBundle) return;
          const candles = [...currentBundle.targetCandles];
          const lastIdx = candles.length - 1;
          // Закрытую свечу тиками НЕ правим: вердикт считается по закрытым свечам и не должен меняться до открытия следующей.
          if (lastIdx >= 0 && !currentBundle.lastCandleClosed) {
            candles[lastIdx] = {
              ...candles[lastIdx],
              close: lastPrice,
              high: Math.max(candles[lastIdx].high, lastPrice),
              low: Math.min(candles[lastIdx].low, lastPrice),
            };
          }
          bundleRef.current = {
            ...currentBundle,
            targetCandles: candles,
            livePrice: lastPrice,
            priceChange24hPct:
              priceChangePct !== undefined
                ? priceChangePct
                : currentBundle.priceChange24hPct,
          };
          scheduleThrottledRecalc(false, false);
        },
        onCandleUpdate: (incoming: Candle, isClosed: boolean) => {
          if (!wsConnectedRef.current) return;
          const currentBundle = bundleRef.current;
          if (!currentBundle) return;
          const candles = [...currentBundle.targetCandles];
          const lastIdx = candles.length - 1;
          if (lastIdx >= 0 && candles[lastIdx].time === incoming.time) {
            candles[lastIdx] = incoming;
          } else if (lastIdx >= 0 && incoming.time > candles[lastIdx].time) {
            candles.push(incoming);
            if (candles.length > TARGET_WINDOW_CANDLES + 5) candles.shift();
          }
          bundleRef.current = {
            ...currentBundle,
            targetCandles: candles,
            livePrice: incoming.close,
            lastCandleClosed: isClosed,
          };
          scheduleThrottledRecalc(isClosed, isClosed);
        },
        onOrderFlowUpdate: (flow: OrderFlowSnapshot) => {
          if (!wsConnectedRef.current || !bundleRef.current) return;
          bundleRef.current = { ...bundleRef.current, orderFlow: flow };
          scheduleThrottledRecalc(false, false);
        },
        onLiquidation: (liq: LiquidationEvent) => {
          if (!wsConnectedRef.current || !bundleRef.current) return;
          const cutoffSec = Math.floor(Date.now() / 1000) - 3600;
          liqBufferRef.current = [
            ...liqBufferRef.current.filter((e) => e.time >= cutoffSec),
            liq,
          ];
          const cutoff15m = Math.floor(Date.now() / 1000) - 900;
          const recent15m = liqBufferRef.current.filter((e) => e.time >= cutoff15m);
          const longLiqUsd = recent15m
            .filter((e) => e.side === 'SELL')
            .reduce((s, e) => s + e.usdValue, 0);
          const shortLiqUsd = recent15m
            .filter((e) => e.side === 'BUY')
            .reduce((s, e) => s + e.usdValue, 0);

          const prevDeriv = bundleRef.current.derivatives ?? {
            fundingRate: null,
            openInterest: null,
            oiChangePct: null,
            longShortRatio: null,
            longLiquidationUsd15m: 0,
            shortLiquidationUsd15m: 0,
            liquidationEventsCount: 0,
          };

          bundleRef.current = {
            ...bundleRef.current,
            liquidationEvents: liqBufferRef.current,
            derivatives: {
              ...prevDeriv,
              longLiquidationUsd15m: longLiqUsd,
              shortLiquidationUsd15m: shortLiqUsd,
              liquidationEventsCount: recent15m.length,
              liqUpdatedAt: Date.now(),
            },
          };
          scheduleThrottledRecalc(false, false);
        },
      },
      bundleRef.current?.orderFlow,
      () => bundleRef.current?.targetCandles ?? []
    );

    return () => {
      unsubscribe();
      if (throttleTimerRef.current) {
        clearTimeout(throttleTimerRef.current);
        throttleTimerRef.current = null;
      }
    };
  }, [activeSymbol, selectedTimeframe, scheduleThrottledRecalc]);

  const openSignalsCount = journalEntries.filter((e) => e.status === 'OPEN').length;

  return (
    <div className="flex min-h-screen flex-col lg:flex-row">
      <Sidebar
        activeTab={activeTab}
        onSelectTab={setActiveTab}
        activeSymbol={activeSymbol}
        activeTimeframe={selectedTimeframe}
        recentChecks={recentChecks}
        openSignalsCount={openSignalsCount}
        onNewCheck={() => {
          setActiveSymbol(null);
          setEvaluation(null);
          setError(null);
          bundleRef.current = null;
        }}
        onSelectSymbol={(sym, tf) => runAnalysis(sym, tf ?? selectedTimeframe)}
      />

      <main className="flex-1 overflow-y-auto">
        {activeTab === 'journal' ? (
          <SignalJournal
            entries={journalEntries}
            onClear={() => {
              setJournalEntries([]);
              saveJournal([]);
            }}
          />
        ) : activeTab === 'stats' ? (
          <StatsView onCalibrationReady={handleCalibrationReady} />
        ) : !evaluation ? (
          <StartScreen
            selectedTimeframe={selectedTimeframe}
            onSelectTimeframe={setSelectedTimeframe}
            onSubmitQuery={runAnalysis}
            isLoading={isLoading}
            error={error}
          />
        ) : (
          <ResultDashboard
            evaluation={evaluation}
            countdownText={countdownText}
            wsConnected={wsConnected}
            isRefreshing={isLoading}
            alertsEnabled={alertsEnabled}
            onToggleAlerts={handleToggleAlerts}
            onChangeTimeframe={(tf) => runAnalysis(evaluation.symbol, tf)}
            onManualRefresh={() =>
              runAnalysis(evaluation.symbol, evaluation.timeframe)
            }
          />
        )}
      </main>
    </div>
  );
}

