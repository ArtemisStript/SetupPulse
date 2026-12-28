import {
  DEFAULT_CHART_VISIBLE_CANDLES,
} from '@/config/setupConfig';
import {
  CandlestickData,
  ColorType,
  createChart,
  IChartApi,
  IPriceLine,
  ISeriesApi,
  LineStyle,
  SeriesMarker,
  UTCTimestamp,
} from 'lightweight-charts';
import React, { useEffect, useRef } from 'react';
import { Candle, LiquidationEvent, TradeLevels } from '@/types/setup';

interface CandleChartProps {
  candles: Candle[];
  levels: TradeLevels | null;
  liquidationEvents?: LiquidationEvent[];
  symbol: string;
  timeframe: string;
}

export function CandleChart({
  candles,
  levels,
  liquidationEvents = [],
  symbol,
  timeframe,
}: CandleChartProps) {
  const containerRef = useRef<HTMLDivElement | null>(null);
  const chartRef = useRef<IChartApi | null>(null);
  const seriesRef = useRef<ISeriesApi<'Candlestick'> | null>(null);
  const priceLinesRef = useRef<IPriceLine[]>([]);
  const lastViewKeyRef = useRef<string>('');

  useEffect(() => {
    if (!containerRef.current) return;

    const chart = createChart(containerRef.current, {
      layout: {
        background: { type: ColorType.Solid, color: '#0F131C' },
        textColor: '#94A3B8',
      },
      grid: {
        vertLines: { color: '#1A2233' },
        horzLines: { color: '#1A2233' },
      },
      crosshair: { mode: 1 },
      rightPriceScale: { borderColor: '#1E2638' },
      timeScale: {
        borderColor: '#1E2638',
        timeVisible: true,
        secondsVisible: false,
      },
      height: 400,
    });

    const candleSeries = chart.addCandlestickSeries({
      upColor: '#10B981',
      downColor: '#F43F5E',
      borderVisible: false,
      wickUpColor: '#10B981',
      wickDownColor: '#F43F5E',
    });

    chartRef.current = chart;
    seriesRef.current = candleSeries;

    const handleResize = () => {
      if (containerRef.current && chartRef.current) {
        chartRef.current.applyOptions({
          width: containerRef.current.clientWidth,
        });
      }
    };

    handleResize();
    window.addEventListener('resize', handleResize);
    return () => {
      window.removeEventListener('resize', handleResize);
      chart.remove();
    };
  }, []);

  useEffect(() => {
    const series = seriesRef.current;
    if (!series || candles.length === 0) return;

    const formatted: CandlestickData[] = candles.map((c) => ({
      time: c.time as UTCTimestamp,
      open: c.open,
      high: c.high,
      low: c.low,
      close: c.close,
    }));

    series.setData(formatted);

    // Реальные ликвидации из WebSocket (forceOrder) маркерами на графике
    if (liquidationEvents.length > 0) {
      const candleTimes = candles.map((c) => c.time);
      const markers: SeriesMarker<UTCTimestamp>[] = [];
      for (const ev of liquidationEvents) {
        let matchedTime = candleTimes[candleTimes.length - 1];
        for (let i = candleTimes.length - 1; i >= 0; i--) {
          if (candleTimes[i] <= ev.time) {
            matchedTime = candleTimes[i];
            break;
          }
        }
        const isLongLiq = ev.side === 'SELL';
        const usdLabel =
          ev.usdValue >= 1000
            ? `$${(ev.usdValue / 1000).toFixed(0)}k`
            : `$${Math.round(ev.usdValue)}`;
        markers.push({
          time: matchedTime as UTCTimestamp,
          position: isLongLiq ? 'belowBar' : 'aboveBar',
          color: isLongLiq ? '#F97316' : '#A855F7',
          shape: isLongLiq ? 'arrowUp' : 'arrowDown',
          text: isLongLiq ? `Ликв. L ${usdLabel}` : `Ликв. S ${usdLabel}`,
        });
      }
      markers.sort((a, b) => Number(a.time) - Number(b.time));
      series.setMarkers(markers);
    } else {
      series.setMarkers([]);
    }

    const viewKey = `${symbol}_${timeframe}`;
    if (lastViewKeyRef.current !== viewKey) {
      lastViewKeyRef.current = viewKey;
      const total = formatted.length;
      chartRef.current?.timeScale().setVisibleLogicalRange({
        from: Math.max(0, total - DEFAULT_CHART_VISIBLE_CANDLES),
        to: total + 3,
      });
    }

    series.applyOptions({
      autoscaleInfoProvider: (original: () => any) => {
        const res = original();
        if (!res || !levels) return res;
        const minValue = Math.min(
          res.priceRange.minValue,
          levels.entry,
          levels.stopLoss,
          levels.takeProfit
        );
        const maxValue = Math.max(
          res.priceRange.maxValue,
          levels.entry,
          levels.stopLoss,
          levels.takeProfit
        );
        return {
          ...res,
          priceRange: { minValue, maxValue },
        };
      },
    });

    for (const line of priceLinesRef.current) {
      series.removePriceLine(line);
    }
    priceLinesRef.current = [];

    if (levels) {
      priceLinesRef.current.push(
        series.createPriceLine({
          price: levels.entry,
          color: '#38BDF8',
          lineWidth: 2,
          lineStyle: LineStyle.Solid,
          axisLabelVisible: true,
          title: 'ВХОД',
        })
      );

      priceLinesRef.current.push(
        series.createPriceLine({
          price: levels.stopLoss,
          color: '#F43F5E',
          lineWidth: 2,
          lineStyle: LineStyle.Dashed,
          axisLabelVisible: true,
          title: 'СТОП',
        })
      );

      priceLinesRef.current.push(
        series.createPriceLine({
          price: levels.takeProfit,
          color: '#10B981',
          lineWidth: 2,
          lineStyle: LineStyle.Dashed,
          axisLabelVisible: true,
          title: `ТЕЙК (1:${levels.rr.toFixed(1)})`,
        })
      );

      if (levels.sweptLiquidity !== null) {
        priceLinesRef.current.push(
          series.createPriceLine({
            price: levels.sweptLiquidity,
            color: '#64748B',
            lineWidth: 1,
            lineStyle: LineStyle.Dotted,
            axisLabelVisible: true,
            title: 'СВИНГ ЛИКВ. (снят)',
          })
        );
      }

      for (const z of levels.zoneMarkers ?? []) {
        const isSwept = Boolean(z.swept);
        const zoneColor = isSwept
          ? '#64748B'
          : z.kind === 'liq_short'
            ? '#A855F7'
            : z.kind === 'liq_long'
              ? '#F97316'
              : '#38BDF8';
        priceLinesRef.current.push(
          series.createPriceLine({
            price: z.price,
            color: zoneColor,
            lineWidth: isSwept ? 1 : 2,
            lineStyle: isSwept ? LineStyle.Dotted : LineStyle.SparseDotted,
            axisLabelVisible: true,
            title: z.label,
          })
        );
      }
    }
  }, [candles, levels, liquidationEvents, symbol, timeframe]);

  const hasZones = Boolean(levels?.zoneMarkers && levels.zoneMarkers.length > 0);
  const hasWsLiquidations = liquidationEvents.length > 0;

  return (
    <div className="overflow-hidden rounded-2xl border border-border-subtle bg-bg-secondary">
      <div className="flex flex-wrap items-center justify-between gap-2 border-b border-border-subtle px-4 py-3 text-xs">
        <div className="font-semibold text-slate-200">
          График {symbol} PERP · {timeframe}
        </div>
        <div className="flex flex-wrap items-center gap-3 text-[11px]">
          <span className="flex items-center gap-1.5 text-sky-400">
            <span className="h-2 w-2 rounded-full bg-sky-400" /> Вход
          </span>
          <span className="flex items-center gap-1.5 text-rose-400">
            <span className="h-2 w-2 rounded-full bg-rose-400" /> Стоп
          </span>
          <span className="flex items-center gap-1.5 text-emerald-400">
            <span className="h-2 w-2 rounded-full bg-emerald-400" /> Тейк
          </span>
          {hasZones && (
            <span className="flex items-center gap-1.5 text-purple-400">
              <span className="h-2 w-2 rounded-full bg-purple-400" /> Зоны ликв. / стопов
            </span>
          )}
          {hasWsLiquidations && (
            <span className="flex items-center gap-1.5 text-amber-400">
              <span className="h-2 w-2 rounded-full bg-amber-400" /> Ликвидации (WS)
            </span>
          )}
        </div>
      </div>
      <div ref={containerRef} className="w-full" />
    </div>
  );
}
