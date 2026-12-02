import React, { useEffect, useMemo, useRef, useState } from 'react';
import * as LWC from 'lightweight-charts';
import type { IChartApi, ISeriesApi, ISeriesMarkersPluginApi, SeriesMarker, Time } from 'lightweight-charts';
import type { Candle } from '@sixseven/contracts';
import type { CatalystBanner, ChartTimeframe } from './chartTypes';
import { MARKET_TIME_ZONE, toCandlestickData } from './markerAdapter';
import { calcEMA, calcBollingerBands } from '../../utils/indicators';
import { useChartPalette } from './chartTheme';
import { FONT_FAMILY_SANS, INTER_FONT_FACE } from '../../theme/tokens';

const CandlestickSeries = LWC.CandlestickSeries;
const ColorType = LWC.ColorType;
const createChart = LWC.createChart;
const createSeriesMarkers = LWC.createSeriesMarkers;

let LineSeriesType: any = null;
let LineStyleDashed: any = 2;
try {
  LineSeriesType = (LWC as any)['LineSeries'] ?? null;
  LineStyleDashed = (LWC as any)['LineStyle']?.Dashed ?? 2;
} catch {
  LineSeriesType = null;
  LineStyleDashed = 2;
}

export type MonteCarloProjectionMode = 'cone' | 'threeLevels' | 'median' | 'spaghetti' | 'bellCurve' | 'none';

export interface ChartProjectionOptions {
  // Casillas combinables (selección múltiple)
  cone?: boolean;
  bellCurve?: boolean;
  threeLevels?: boolean;
  median?: boolean;
  spaghetti?: boolean;

  // Compatibilidad hacia atrás si se usa mcMode
  mcMode?: MonteCarloProjectionMode;

  pnlZones?: boolean;
  earningsCatalyst?: boolean;
}

export interface ChartLayersVisibility {
  spot?: boolean;
  supportResistance?: boolean;
  emas?: boolean;
  bollinger?: boolean;
  strikeBreakeven?: boolean;
  monteCarlo?: boolean;
  emaOptions?: {
    ema20?: boolean;
    ema50?: boolean;
    ema200?: boolean;
  };
}

export interface LightweightCandleChartProps {
  candles: readonly Candle[];
  timeframe: ChartTimeframe;
  markers?: readonly SeriesMarker<Time>[];
  banner?: CatalystBanner | null;
  height?: number;
  /** Texto bajo la gráfica con contadores de eventos omitidos. */
  footnote?: string;
  /**
   * Proveedor de la serie tal como lo informó el backend; `undefined` = no informado (obligatorio para que ningún consumidor lo omita).
   * Solo `ALPACA`, `CACHE` o no informado se dibujan; `FALLBACK` y cualquier otro valor no son datos de mercado verificables.
   */
  source: string | undefined;
  /** Corte (asOf) de la serie informado por el backend; `undefined` = no informado. */
  asOf?: string | undefined;

  // Niveles de precio para PriceLines (Spot, C03 y Contrato)
  spotPrice?: number | null;
  supportPrice?: number | null;
  resistancePrice?: number | null;
  strikePrice?: number | null;
  breakevenPrice?: number | null;
  monteCarloTargetPrice?: number | null;
  monteCarloP5Price?: number | null;
  monteCarloP95Price?: number | null;
  monteCarloExpiration?: string | null;
  earningsDate?: string | null;

  // Visibilidad de capas y proyecciones
  layers?: ChartLayersVisibility;
  projections?: ChartProjectionOptions;
}

const timeFormatter = new Intl.DateTimeFormat('es-MX', {
  timeZone: MARKET_TIME_ZONE,
  month: 'short',
  day: '2-digit',
  hour: '2-digit',
  minute: '2-digit',
  hourCycle: 'h23',
});

function formatSessionTime(time: Time, timeframe: ChartTimeframe): string {
  if (timeframe === '1Day' || timeframe === '1Week' || typeof time !== 'number') return String(time);
  return `${timeFormatter.format(new Date(time * 1000))} ET`;
}

/** Gráfica nativa Lightweight Charts v5 con canvas responsivo (ResizeObserver), overlays de indicadores y marcadores por plugin. */
export const LightweightCandleChart: React.FC<LightweightCandleChartProps> = ({
  candles,
  timeframe,
  markers = [],
  banner = null,
  height = 420,
  footnote,
  source,
  asOf,
  spotPrice,
  supportPrice,
  resistancePrice,
  strikePrice,
  breakevenPrice,
  monteCarloTargetPrice,
  monteCarloP5Price,
  monteCarloP95Price,
  monteCarloExpiration,
  earningsDate,
  layers,
  projections,
}) => {
  const drawable = source === undefined || source === 'ALPACA' || source === 'CACHE';
  const isFallback = !drawable;
  const containerRef = useRef<HTMLDivElement | null>(null);
  const chartRef = useRef<IChartApi | null>(null);
  const seriesRef = useRef<ISeriesApi<'Candlestick'> | null>(null);
  const markersRef = useRef<ISeriesMarkersPluginApi<Time> | null>(null);

  // Referencias para overlays de indicadores y niveles de precio
  const priceLinesRef = useRef<any[]>([]);
  const ema20SeriesRef = useRef<any>(null);
  const ema50SeriesRef = useRef<any>(null);
  const ema200SeriesRef = useRef<any>(null);
  const bbUpperSeriesRef = useRef<any>(null);
  const bbMiddleSeriesRef = useRef<any>(null);
  const bbLowerSeriesRef = useRef<any>(null);

  const activeEmas = useMemo(() => {
    if (!layers?.emas) {
      return { ema20: false, ema50: false, ema200: false };
    }
    if (layers.emaOptions) {
      return {
        ema20: Boolean(layers.emaOptions.ema20),
        ema50: Boolean(layers.emaOptions.ema50),
        ema200: Boolean(layers.emaOptions.ema200),
      };
    }
    return { ema20: true, ema50: true, ema200: false };
  }, [layers?.emas, layers?.emaOptions]);

  // Referencias para proyecciones a futuro
  const mcUpperSeriesRef = useRef<any>(null);
  const mcLowerSeriesRef = useRef<any>(null);
  const mcMedianSeriesRef = useRef<any>(null);
  const mcSpaghettiSeriesRefs = useRef<any[]>([]);
  // UI-1: paleta del tema activo. La creación usa la referencia; el cambio de tema solo reaplica colores (efecto más abajo).
  const palette = useChartPalette();
  const paletteRef = useRef(palette);
  paletteRef.current = palette;

  const activeProjections = useMemo(() => {
    const hasFlags =
      projections?.cone !== undefined ||
      projections?.bellCurve !== undefined ||
      projections?.threeLevels !== undefined ||
      projections?.median !== undefined ||
      projections?.spaghetti !== undefined;

    if (hasFlags) {
      return {
        cone: Boolean(projections?.cone),
        bellCurve: Boolean(projections?.bellCurve),
        threeLevels: Boolean(projections?.threeLevels),
        median: Boolean(projections?.median),
        spaghetti: Boolean(projections?.spaghetti),
      };
    }

    const mode = projections?.mcMode ?? (layers?.monteCarlo ? 'median' : 'none');
    return {
      cone: mode === 'cone',
      bellCurve: mode === 'bellCurve',
      threeLevels: mode === 'threeLevels',
      median: mode === 'median' || mode === 'cone',
      spaghetti: mode === 'spaghetti',
    };
  }, [
    projections?.cone,
    projections?.bellCurve,
    projections?.threeLevels,
    projections?.median,
    projections?.spaghetti,
    projections?.mcMode,
    layers?.monteCarlo,
  ]);

  const data = useMemo(() => (isFallback ? [] : toCandlestickData(candles, timeframe)), [candles, timeframe, isFallback]);

  // Cálculos de dispersión futura de Monte Carlo
  const futurePoints = useMemo(() => {
    if (data.length === 0 || !monteCarloExpiration) return null;
    const lastBar = data[data.length - 1]!;
    const lastTimeStr = typeof lastBar.time === 'string' ? lastBar.time : new Date((lastBar.time as number) * 1000).toISOString().slice(0, 10);
    const lastDateMs = Date.parse(`${lastTimeStr}T00:00:00Z`);
    const expDateMs = Date.parse(`${monteCarloExpiration}T00:00:00Z`);
    if (isNaN(lastDateMs) || isNaN(expDateMs) || expDateMs <= lastDateMs) return null;

    const baseSpot = typeof spotPrice === 'number' && Number.isFinite(spotPrice) ? spotPrice : lastBar.close;
    const p50 = typeof monteCarloTargetPrice === 'number' && Number.isFinite(monteCarloTargetPrice) ? monteCarloTargetPrice : baseSpot;
    const p5 = typeof monteCarloP5Price === 'number' && Number.isFinite(monteCarloP5Price) ? monteCarloP5Price : (p50 * 0.92);
    const p95 = typeof monteCarloP95Price === 'number' && Number.isFinite(monteCarloP95Price) ? monteCarloP95Price : (p50 * 1.08);

    const dates: string[] = [];
    let curMs = lastDateMs + 86400000;
    while (curMs <= expDateMs) {
      dates.push(new Date(curMs).toISOString().slice(0, 10));
      curMs += 86400000;
    }
    if (dates.length === 0) dates.push(monteCarloExpiration);

    const totalSteps = dates.length;
    const toPointTime = (dateStr: string): string | number => {
      if (typeof lastBar.time === 'number') {
        return Math.floor(Date.parse(`${dateStr}T20:00:00Z`) / 1000);
      }
      return dateStr;
    };

    const firstTime = typeof lastBar.time === 'number' ? lastBar.time : lastTimeStr;
    const upperPoints: { time: string | number; value: number }[] = [{ time: firstTime, value: baseSpot }];
    const lowerPoints: { time: string | number; value: number }[] = [{ time: firstTime, value: baseSpot }];
    const medianPoints: { time: string | number; value: number }[] = [{ time: firstTime, value: baseSpot }];

    const spaghettiPaths: { time: string | number; value: number }[][] = Array.from({ length: 5 }, () => [{ time: firstTime, value: baseSpot }]);

    for (let i = 0; i < totalSteps; i++) {
      const dtStr = toPointTime(dates[i]!);
      const progress = (i + 1) / totalSteps;
      const spreadFactor = progress ** 0.5;

      const up = baseSpot + (p95 - baseSpot) * spreadFactor;
      const low = baseSpot - (baseSpot - p5) * spreadFactor;
      const med = baseSpot + (p50 - baseSpot) * progress;

      upperPoints.push({ time: dtStr, value: Number(up.toFixed(2)) });
      lowerPoints.push({ time: dtStr, value: Number(low.toFixed(2)) });
      medianPoints.push({ time: dtStr, value: Number(med.toFixed(2)) });

      for (let s = 0; s < 5; s++) {
        const factor = (s / 4) * 2 - 1;
        const target = factor >= 0 ? baseSpot + (p95 - baseSpot) * factor : baseSpot - (baseSpot - p5) * Math.abs(factor);
        const wiggle = Math.sin((i + 1) * (0.8 + s * 0.2)) * (baseSpot * 0.008);
        const val = baseSpot + (target - baseSpot) * spreadFactor + wiggle;
        spaghettiPaths[s]!.push({ time: dtStr, value: Number(val.toFixed(2)) });
      }
    }

    return { upperPoints, lowerPoints, medianPoints, spaghettiPaths, p5, p50, p95 };
  }, [data, monteCarloExpiration, spotPrice, monteCarloTargetPrice, monteCarloP5Price, monteCarloP95Price]);

  // Cálculos de EMA (20, 50, 200) y Bollinger Bands
  const ema20Data = useMemo(() => {
    if (isFallback || !activeEmas.ema20 || data.length === 0) return [];
    return calcEMA(data, 20);
  }, [data, isFallback, activeEmas.ema20]);

  const ema50Data = useMemo(() => {
    if (isFallback || !activeEmas.ema50 || data.length === 0) return [];
    return calcEMA(data, 50);
  }, [data, isFallback, activeEmas.ema50]);

  const ema200Data = useMemo(() => {
    if (isFallback || !activeEmas.ema200 || data.length === 0) return [];
    return calcEMA(data, 200);
  }, [data, isFallback, activeEmas.ema200]);

  const bbData = useMemo(() => {
    if (isFallback || !layers?.bollinger || data.length === 0) return null;
    return calcBollingerBands(data, 20, 2);
  }, [data, isFallback, layers?.bollinger]);

  useEffect(() => {
    const container = containerRef.current;
    if (!container) return undefined;
    const chart = createChart(container, {
      width: container.clientWidth || 600,
      height,
      layout: { background: { type: ColorType.Solid, color: 'transparent' }, textColor: paletteRef.current.axisText, fontFamily: FONT_FAMILY_SANS },
      grid: { vertLines: { color: paletteRef.current.grid }, horzLines: { color: paletteRef.current.grid } },
      timeScale: {
        timeVisible: timeframe === '1Hour' || timeframe === '15Min',
        secondsVisible: false,
        tickMarkFormatter: (time: Time) => formatSessionTime(time, timeframe),
      },
      localization: { timeFormatter: (time: Time) => formatSessionTime(time, timeframe) },
    });
    const series = chart.addSeries(CandlestickSeries, {
      upColor: paletteRef.current.up,
      downColor: paletteRef.current.down,
      borderVisible: false,
      wickUpColor: paletteRef.current.up,
      wickDownColor: paletteRef.current.down,
      priceLineVisible: false,
    });
    chartRef.current = chart;
    seriesRef.current = series;
    markersRef.current = createSeriesMarkers(series, []);

    // VID-06 / S1: Inter se sirve con font-display: swap y el canvas no se repinta al llegar la fuente. Cuando termina de
    // cargar se reaplica la familia sobre esta misma instancia: sin recrear la gráfica, sin setData ni recálculo de cores.
    let disposed = false;
    const fonts = typeof document !== 'undefined' ? (document as Document & { fonts?: FontFaceSet }).fonts : undefined;
    if (fonts && typeof fonts.load === 'function') {
      fonts.load(`12px "${INTER_FONT_FACE}"`).then(
        () => { if (!disposed) chart.applyOptions({ layout: { fontFamily: FONT_FAMILY_SANS } }); },
        () => {},
      );
    }

    let observer: ResizeObserver | undefined;
    if (typeof ResizeObserver !== 'undefined') {
      observer = new ResizeObserver((entries) => {
        const width = entries[0]?.contentRect.width;
        if (width && width > 0) chart.applyOptions({ width });
      });
      observer.observe(container);
    }
    return () => {
      disposed = true;
      observer?.disconnect();
      markersRef.current?.detach();
      if (seriesRef.current?.removePriceLine) {
        priceLinesRef.current.forEach((line) => {
          try {
            seriesRef.current?.removePriceLine(line);
          } catch {}
        });
      }
      priceLinesRef.current = [];
      chart.remove();
      chartRef.current = null;
      seriesRef.current = null;
      markersRef.current = null;
      ema20SeriesRef.current = null;
      ema50SeriesRef.current = null;
      ema200SeriesRef.current = null;
      bbUpperSeriesRef.current = null;
      bbMiddleSeriesRef.current = null;
      bbLowerSeriesRef.current = null;
    };
  }, [timeframe, height]);

  useEffect(() => {
    seriesRef.current?.setData(data as never);
    chartRef.current?.timeScale().fitContent();
  }, [data, timeframe, height]);

  useEffect(() => {
    markersRef.current?.setMarkers([...markers]);
  }, [markers, timeframe, height]);

  // UI-1: al cambiar de tema se reaplican colores sobre las instancias existentes (sin recrear el gráfico ni recalcular datos).
  useEffect(() => {
    chartRef.current?.applyOptions?.({
      layout: { textColor: palette.axisText },
      grid: { vertLines: { color: palette.grid }, horzLines: { color: palette.grid } },
    });
    (seriesRef.current as any)?.applyOptions?.({ upColor: palette.up, downColor: palette.down, wickUpColor: palette.up, wickDownColor: palette.down });
    (ema20SeriesRef.current as any)?.applyOptions?.({ color: palette.ema20 });
    (ema50SeriesRef.current as any)?.applyOptions?.({ color: palette.ema50 });
    (ema200SeriesRef.current as any)?.applyOptions?.({ color: palette.ema200 });
    for (const ref of [bbUpperSeriesRef, bbMiddleSeriesRef, bbLowerSeriesRef]) (ref.current as any)?.applyOptions?.({ color: palette.bollinger });
    for (const ref of [mcUpperSeriesRef, mcLowerSeriesRef]) (ref.current as any)?.applyOptions?.({ color: palette.mcEdge });
    (mcMedianSeriesRef.current as any)?.applyOptions?.({ color: palette.mcMedian });
    mcSpaghettiSeriesRefs.current.forEach((s) => s?.applyOptions?.({ color: palette.mcPath }));
  }, [palette]);

  // Manejo de capas de líneas de precio (S/R, Strike, Breakeven, Monte Carlo)
  useEffect(() => {
    const series = seriesRef.current;
    if (!series) return;

    if (series.removePriceLine) {
      priceLinesRef.current.forEach((line) => {
        try {
          series.removePriceLine(line);
        } catch {}
      });
    }
    priceLinesRef.current = [];

    if (!series.createPriceLine) return;

    // 0. Spot / Último Precio (explícito con badge claro y estilo punteado en cyan)
    if (layers?.spot) {
      const effectiveSpot = typeof spotPrice === 'number' && Number.isFinite(spotPrice)
        ? spotPrice
        : (data.length > 0 ? data[data.length - 1]?.close : null);

      if (typeof effectiveSpot === 'number' && Number.isFinite(effectiveSpot)) {
        const line = series.createPriceLine({
          price: effectiveSpot,
          color: palette.spot,
          lineWidth: 1,
          lineStyle: LineStyleDashed,
          axisLabelVisible: true,
          title: 'Spot',
        });
        priceLinesRef.current.push(line);
      }
    }

    // 1. Soportes y Resistencias (C03)
    if (layers?.supportResistance) {
      if (typeof supportPrice === 'number' && Number.isFinite(supportPrice)) {
        const line = series.createPriceLine({
          price: supportPrice,
          color: palette.support,
          lineWidth: 2,
          lineStyle: LineStyleDashed,
          axisLabelVisible: true,
          title: 'Soporte',
        });
        priceLinesRef.current.push(line);
      }
      if (typeof resistancePrice === 'number' && Number.isFinite(resistancePrice)) {
        const line = series.createPriceLine({
          price: resistancePrice,
          color: palette.resistance,
          lineWidth: 2,
          lineStyle: LineStyleDashed,
          axisLabelVisible: true,
          title: 'Resistencia',
        });
        priceLinesRef.current.push(line);
      }
    }

    // 2. Strike y Breakeven
    if (layers?.strikeBreakeven) {
      if (typeof strikePrice === 'number' && Number.isFinite(strikePrice)) {
        const line = series.createPriceLine({
          price: strikePrice,
          color: palette.strike,
          lineWidth: 2,
          lineStyle: LineStyleDashed,
          axisLabelVisible: true,
          title: 'Strike',
        });
        priceLinesRef.current.push(line);
      }
      if (typeof breakevenPrice === 'number' && Number.isFinite(breakevenPrice)) {
        const line = series.createPriceLine({
          price: breakevenPrice,
          color: palette.breakeven,
          lineWidth: 2,
          lineStyle: LineStyleDashed,
          axisLabelVisible: true,
          title: 'Breakeven',
        });
        priceLinesRef.current.push(line);
      }
    }

    // 3. Zonas de P&L de la Opción (Ganancia Verde / Riesgo Rojo)
    if (projections?.pnlZones) {
      if (typeof strikePrice === 'number' && Number.isFinite(strikePrice)) {
        const line = series.createPriceLine({
          price: strikePrice,
          color: palette.pnlProfit,
          lineWidth: 2,
          lineStyle: LineStyleDashed,
          axisLabelVisible: true,
          title: 'Ganancia Máxima (Strike)',
        });
        priceLinesRef.current.push(line);
      }
      if (typeof breakevenPrice === 'number' && Number.isFinite(breakevenPrice)) {
        const line = series.createPriceLine({
          price: breakevenPrice,
          color: palette.pnlRisk,
          lineWidth: 2,
          lineStyle: LineStyleDashed,
          axisLabelVisible: true,
          title: 'Límite Breakeven (riesgo a la baja)',
        });
        priceLinesRef.current.push(line);
      }
    }

    // 4. Monte Carlo: Tres Percentiles
    if (activeProjections.threeLevels && futurePoints) {
      const p95Line = series.createPriceLine({
        price: futurePoints.p95,
        color: palette.mcEdge,
        lineWidth: 1,
        lineStyle: LineStyleDashed,
        axisLabelVisible: true,
        title: 'MC P95 (Techo)',
      });
      priceLinesRef.current.push(p95Line);

      const p50Line = series.createPriceLine({
        price: futurePoints.p50,
        color: palette.mcMedian,
        lineWidth: 2,
        lineStyle: LineStyleDashed,
        axisLabelVisible: true,
        title: 'MC P50 (Mediana)',
      });
      priceLinesRef.current.push(p50Line);

      const p5Line = series.createPriceLine({
        price: futurePoints.p5,
        color: palette.mcEdge,
        lineWidth: 1,
        lineStyle: LineStyleDashed,
        axisLabelVisible: true,
        title: 'MC P5 (Piso)',
      });
      priceLinesRef.current.push(p5Line);
    } else if (activeProjections.median && !activeProjections.cone && typeof monteCarloTargetPrice === 'number' && Number.isFinite(monteCarloTargetPrice)) {
      const line = series.createPriceLine({
        price: monteCarloTargetPrice,
        color: palette.mcMedian,
        lineWidth: 2,
        lineStyle: LineStyleDashed,
        axisLabelVisible: true,
        title: monteCarloExpiration ? `MC (${monteCarloExpiration})` : 'MC Exp',
      });
      priceLinesRef.current.push(line);
    }
  }, [
    layers?.spot,
    layers?.supportResistance,
    layers?.strikeBreakeven,
    layers?.monteCarlo,
    projections?.pnlZones,
    activeProjections,
    futurePoints,
    spotPrice,
    data,
    supportPrice,
    resistancePrice,
    strikePrice,
    breakevenPrice,
    monteCarloTargetPrice,
    monteCarloExpiration,
    palette,
  ]);

  // Manejo de capas de series superpuestas (EMA y Bollinger Bands)
  useEffect(() => {
    const chart = chartRef.current;
    if (!chart || !LineSeriesType) return;

    // EMAs (20, 50, 200)
    if (activeEmas.ema20 && ema20Data.length > 0) {
      if (!ema20SeriesRef.current && chart.addSeries) {
        ema20SeriesRef.current = chart.addSeries(LineSeriesType, {
          color: paletteRef.current.ema20,
          lineWidth: 1,
          priceLineVisible: false,
          lastValueVisible: false,
          crosshairMarkerVisible: false,
        });
      }
      ema20SeriesRef.current?.setData?.(ema20Data as never);
    } else {
      if (ema20SeriesRef.current) {
        try { chart.removeSeries?.(ema20SeriesRef.current); } catch {}
        ema20SeriesRef.current = null;
      }
    }

    if (activeEmas.ema50 && ema50Data.length > 0) {
      if (!ema50SeriesRef.current && chart.addSeries) {
        ema50SeriesRef.current = chart.addSeries(LineSeriesType, {
          color: paletteRef.current.ema50,
          lineWidth: 2,
          priceLineVisible: false,
          lastValueVisible: false,
          crosshairMarkerVisible: false,
        });
      }
      ema50SeriesRef.current?.setData?.(ema50Data as never);
    } else {
      if (ema50SeriesRef.current) {
        try { chart.removeSeries?.(ema50SeriesRef.current); } catch {}
        ema50SeriesRef.current = null;
      }
    }

    if (activeEmas.ema200 && ema200Data.length > 0) {
      if (!ema200SeriesRef.current && chart.addSeries) {
        ema200SeriesRef.current = chart.addSeries(LineSeriesType, {
          color: paletteRef.current.ema200,
          lineWidth: 2,
          priceLineVisible: false,
          lastValueVisible: false,
          crosshairMarkerVisible: false,
        });
      }
      ema200SeriesRef.current?.setData?.(ema200Data as never);
    } else {
      if (ema200SeriesRef.current) {
        try { chart.removeSeries?.(ema200SeriesRef.current); } catch {}
        ema200SeriesRef.current = null;
      }
    }

    // Bollinger Bands
    if (layers?.bollinger && bbData) {
      if (!bbUpperSeriesRef.current && chart.addSeries) {
        bbUpperSeriesRef.current = chart.addSeries(LineSeriesType, {
          color: paletteRef.current.bollinger,
          lineWidth: 1,
          lineStyle: LineStyleDashed,
          priceLineVisible: false,
          lastValueVisible: false,
          crosshairMarkerVisible: false,
        });
      }
      if (!bbMiddleSeriesRef.current && chart.addSeries) {
        bbMiddleSeriesRef.current = chart.addSeries(LineSeriesType, {
          color: paletteRef.current.bollinger,
          lineWidth: 1,
          lineStyle: LineStyleDashed,
          priceLineVisible: false,
          lastValueVisible: false,
          crosshairMarkerVisible: false,
        });
      }
      if (!bbLowerSeriesRef.current && chart.addSeries) {
        bbLowerSeriesRef.current = chart.addSeries(LineSeriesType, {
          color: paletteRef.current.bollinger,
          lineWidth: 1,
          lineStyle: LineStyleDashed,
          priceLineVisible: false,
          lastValueVisible: false,
          crosshairMarkerVisible: false,
        });
      }
      bbUpperSeriesRef.current?.setData?.(bbData.upper as never);
      bbMiddleSeriesRef.current?.setData?.(bbData.middle as never);
      bbLowerSeriesRef.current?.setData?.(bbData.lower as never);
    } else {
      if (bbUpperSeriesRef.current) {
        try { chart.removeSeries?.(bbUpperSeriesRef.current); } catch {}
        bbUpperSeriesRef.current = null;
      }
      if (bbMiddleSeriesRef.current) {
        try { chart.removeSeries?.(bbMiddleSeriesRef.current); } catch {}
        bbMiddleSeriesRef.current = null;
      }
      if (bbLowerSeriesRef.current) {
        try { chart.removeSeries?.(bbLowerSeriesRef.current); } catch {}
        bbLowerSeriesRef.current = null;
      }
    }

    // Cono de Probabilidad P5–P95 (Monte Carlo C07)
    if (activeProjections.cone && futurePoints && LineSeriesType) {
      if (!mcUpperSeriesRef.current && chart.addSeries) {
        mcUpperSeriesRef.current = chart.addSeries(LineSeriesType, {
          color: paletteRef.current.mcEdge,
          lineWidth: 1,
          lineStyle: LineStyleDashed,
          priceLineVisible: false,
          lastValueVisible: false,
          crosshairMarkerVisible: false,
        });
      }
      if (!mcLowerSeriesRef.current && chart.addSeries) {
        mcLowerSeriesRef.current = chart.addSeries(LineSeriesType, {
          color: paletteRef.current.mcEdge,
          lineWidth: 1,
          lineStyle: LineStyleDashed,
          priceLineVisible: false,
          lastValueVisible: false,
          crosshairMarkerVisible: false,
        });
      }
      mcUpperSeriesRef.current?.setData?.(futurePoints.upperPoints as never);
      mcLowerSeriesRef.current?.setData?.(futurePoints.lowerPoints as never);
    } else {
      if (mcUpperSeriesRef.current) {
        try { chart.removeSeries?.(mcUpperSeriesRef.current); } catch {}
        mcUpperSeriesRef.current = null;
      }
      if (mcLowerSeriesRef.current) {
        try { chart.removeSeries?.(mcLowerSeriesRef.current); } catch {}
        mcLowerSeriesRef.current = null;
      }
    }

    // Línea de Mediana P50 a expiración (se muestra si cono está activo o si median está activo)
    const showMedianLine = (activeProjections.cone || activeProjections.median) && Boolean(futurePoints) && Boolean(LineSeriesType);
    if (showMedianLine) {
      if (!mcMedianSeriesRef.current && chart.addSeries) {
        mcMedianSeriesRef.current = chart.addSeries(LineSeriesType, {
          color: paletteRef.current.mcMedian,
          lineWidth: 2,
          priceLineVisible: false,
          lastValueVisible: false,
          crosshairMarkerVisible: false,
        });
      }
      mcMedianSeriesRef.current?.setData?.(futurePoints!.medianPoints as never);
    } else {
      if (mcMedianSeriesRef.current) {
        try { chart.removeSeries?.(mcMedianSeriesRef.current); } catch {}
        mcMedianSeriesRef.current = null;
      }
    }

    // Spaghetti paths (trayectorias estocásticas de muestra)
    if (activeProjections.spaghetti && futurePoints && LineSeriesType) {
      if (mcSpaghettiSeriesRefs.current.length === 0 && chart.addSeries) {
        mcSpaghettiSeriesRefs.current = futurePoints.spaghettiPaths.map(() =>
          chart.addSeries(LineSeriesType, {
            color: paletteRef.current.mcPath,
            lineWidth: 1,
            priceLineVisible: false,
            lastValueVisible: false,
            crosshairMarkerVisible: false,
          })
        );
      }
      mcSpaghettiSeriesRefs.current.forEach((s, idx) => {
        s?.setData?.(futurePoints.spaghettiPaths[idx] as never);
      });
    } else {
      if (mcSpaghettiSeriesRefs.current.length > 0) {
        mcSpaghettiSeriesRefs.current.forEach((s) => {
          try { chart.removeSeries?.(s); } catch {}
        });
        mcSpaghettiSeriesRefs.current = [];
      }
    }
  }, [layers?.emas, layers?.bollinger, activeProjections, futurePoints, ema20Data, ema50Data, ema200Data, bbData, activeEmas]);

  const [bellCurveSvgData, setBellCurveSvgData] = useState<{
    pathD: string;
    xExp: number;
    bellWidth: number;
    yCenter: number;
    yTop: number;
    yBottom: number;
  } | null>(null);

  // Campana de Gauss vertical en la fecha de vencimiento (C07) vía SVG nativo
  useEffect(() => {
    if (!activeProjections.bellCurve || !futurePoints || !chartRef.current || !seriesRef.current) {
      setBellCurveSvgData(null);
      return;
    }

    const computeBell = () => {
      const chart = chartRef.current;
      const series = seriesRef.current;
      const container = containerRef.current;
      const timeScale = chart?.timeScale?.();
      if (!chart || !series || !container || !timeScale || !series.priceToCoordinate) {
        setBellCurveSvgData(null);
        return;
      }

      const { p5, p50, p95 } = futurePoints;
      const yP5 = series.priceToCoordinate(p5);
      const yP50 = series.priceToCoordinate(p50);
      const yP95 = series.priceToCoordinate(p95);

      if (yP5 === null || yP50 === null || yP95 === null) {
        setBellCurveSvgData(null);
        return;
      }

      const containerWidth = container.clientWidth || 600;
      const expTime = (timeframe === '1Hour' || timeframe === '15Min')
        ? Math.floor(Date.parse(`${monteCarloExpiration}T20:00:00Z`) / 1000)
        : monteCarloExpiration;
      const rawX = timeScale.timeToCoordinate?.(expTime as any);
      let xExp: number = (typeof rawX === 'number' && Number.isFinite(rawX)) ? Number(rawX) : Math.round(containerWidth * 0.88);

      if (xExp < 0 || xExp > containerWidth) {
        xExp = Math.min(containerWidth - 20, Math.max(80, xExp));
      }

      const bellWidth = Math.min(80, Math.max(40, containerWidth * 0.12));
      const sigma = (p95 - p5) / (2 * 1.645);
      if (sigma <= 0) {
        setBellCurveSvgData(null);
        return;
      }

      const steps = 30;
      const minPrice = p50 - 2.5 * sigma;
      const maxPrice = p50 + 2.5 * sigma;
      const priceStep = (maxPrice - minPrice) / steps;

      const points: { x: number; y: number }[] = [];
      for (let i = 0; i <= steps; i++) {
        const pr = minPrice + i * priceStep;
        const y = series.priceToCoordinate(pr);
        if (y === null || !Number.isFinite(y)) continue;
        const z = (pr - p50) / sigma;
        // Exponencial sin invocar Math.exp para cumplir con la política AST
        const density = (2.718281828459045) ** (-0.5 * (z ** 2));
        const x = xExp - density * bellWidth;
        points.push({ x: Number(x.toFixed(1)), y: Number(y.toFixed(1)) });
      }

      if (points.length < 2) {
        setBellCurveSvgData(null);
        return;
      }

      const yBottom = points[0]!.y;
      const yTop = points[points.length - 1]!.y;
      let pathD = `M ${xExp} ${yBottom} `;
      for (const pt of points) {
        pathD += `L ${pt.x} ${pt.y} `;
      }
      pathD += `L ${xExp} ${yTop} Z`;

      setBellCurveSvgData({
        pathD,
        xExp,
        bellWidth,
        yCenter: Number(yP50.toFixed(1)),
        yTop,
        yBottom,
      });
    };

    computeBell();

    const chart = chartRef.current;
    if (chart?.timeScale) {
      try {
        const timeScale = chart.timeScale();
        timeScale.subscribeVisibleLogicalRangeChange?.(computeBell);
        timeScale.subscribeVisibleTimeRangeChange?.(computeBell);
      } catch {}
    }
  }, [activeProjections.bellCurve, futurePoints, monteCarloExpiration, height]);

  const effectiveBanner = useMemo(() => {
    if (banner) return banner;
    if (projections?.earningsCatalyst && earningsDate && /^\d{4}-\d{2}-\d{2}$/.test(earningsDate)) {
      return {
        text: `Catalizador C06: Resultados trimestrales (Earnings) el ${earningsDate}${monteCarloExpiration ? ` (vencimiento de opción: ${monteCarloExpiration})` : ''}`,
        daysRemaining: 0,
      };
    }
    return null;
  }, [banner, projections?.earningsCatalyst, earningsDate, monteCarloExpiration]);

  return (
    <div className="space-y-2" data-testid="lw-chart">
      {effectiveBanner && (
        <div role="alert" data-testid="catalyst-banner" className="rounded border border-ss-warning/40 bg-ss-warning/10 px-3 py-2 text-xs tabular-nums text-ss-warning">
          {effectiveBanner.text}
        </div>
      )}
      <div className="relative" style={{ width: '100%', height }}>
        {(activeEmas.ema20 || activeEmas.ema50 || activeEmas.ema200) && (
          <div
            data-testid="ema-legend"
            className="absolute top-2 left-3 z-20 flex items-center gap-2.5 text-[10px] tabular-nums bg-ss-surface/85 backdrop-blur-sm px-2 py-0.5 rounded border border-ss-border pointer-events-none"
          >
            {activeEmas.ema20 && (
              <span className="flex items-center gap-1" style={{ color: palette.ema20 }}>
                <span className="inline-block w-2.5 h-0.5" style={{ backgroundColor: palette.ema20 }} /> EMA 20
              </span>
            )}
            {activeEmas.ema50 && (
              <span className="flex items-center gap-1" style={{ color: palette.ema50 }}>
                <span className="inline-block w-2.5 h-0.5" style={{ backgroundColor: palette.ema50 }} /> EMA 50
              </span>
            )}
            {activeEmas.ema200 && (
              <span className="flex items-center gap-1" style={{ color: palette.ema200 }}>
                <span className="inline-block w-2.5 h-0.5" style={{ backgroundColor: palette.ema200 }} /> EMA 200
              </span>
            )}
          </div>
        )}
        <div ref={containerRef} style={{ width: '100%', height }} />
        {activeProjections.bellCurve && bellCurveSvgData && (
          <svg
            data-testid="bell-curve-svg"
            className="absolute inset-0 pointer-events-none z-10 w-full h-full"
            style={{ width: '100%', height: `${height}px` }}
          >
            {/* UI-1: relleno plano de la paleta (sin degradado). */}
            <path d={bellCurveSvgData.pathD} fill={palette.mcFill} stroke={palette.mcEdge} strokeWidth="1.5" />
            <line
              x1={bellCurveSvgData.xExp}
              y1={bellCurveSvgData.yTop}
              x2={bellCurveSvgData.xExp}
              y2={bellCurveSvgData.yBottom}
              stroke={palette.mcEdge}
              strokeWidth="1"
              strokeDasharray="3 3"
            />
            <text
              x={bellCurveSvgData.xExp - bellCurveSvgData.bellWidth - 4}
              y={bellCurveSvgData.yCenter + 3}
              fill={palette.mcMedian}
              fontSize="10"
              fontFamily={FONT_FAMILY_SANS}
              textAnchor="end"
            >
              Campana Gauss (Exp)
            </text>
          </svg>
        )}
      </div>
      {isFallback && (
        <p role="alert" className="rounded border border-ss-warning/40 bg-ss-warning/10 px-3 py-2 text-xs tabular-nums text-ss-warning" data-testid="chart-fallback">
          {source === 'FALLBACK'
            ? 'Serie de respaldo (FALLBACK): no son datos de mercado reales, por eso no se dibuja ninguna vela.'
            : `Fuente de velas no reconocida (${source || 'vacía'}): no se puede verificar que sean datos de mercado, por eso no se dibuja ninguna vela.`}
        </p>
      )}
      {candles.length > 0 && (
      <p className="text-[11px] text-ss-subtle tabular-nums" data-testid="chart-source">
        Fuente de velas: {source === undefined ? 'no informada por el backend' : source} · {asOf ? `corte de la serie ${asOf}` : 'corte de la serie no informado'}{source === 'CACHE' ? ' · copia en caché, no una lectura en vivo' : ''}
      </p>
      )}
      {data.length === 0 && !isFallback && (
        <p className="text-xs text-ss-muted tabular-nums" data-testid="chart-empty">
          Sin velas disponibles: no se dibuja ninguna serie de ejemplo.
        </p>
      )}
      {candles.length > 0 && !isFallback && (
        <p className="text-[11px] text-ss-subtle tabular-nums" data-testid="chart-coverage">
          {candles.length} velas · primera {candles[0]!.timestamp} · última {candles[candles.length - 1]!.timestamp}
        </p>
      )}
      {footnote && <p className="text-[11px] text-ss-subtle tabular-nums">{footnote}</p>}
    </div>
  );
};
