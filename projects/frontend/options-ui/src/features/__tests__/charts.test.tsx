import React from 'react';
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { render, screen } from '@testing-library/react';
import type { Candle } from '@sixseven/contracts';
// UI-1: los colores se comprueban contra la paleta del tema activo (mismo rol, igualdad exacta), no contra hex fijos.
import { chartPalette } from '../../theme/tokens';

const h = vi.hoisted(() => {
  const state = {
    setData: vi.fn(),
    setMarkers: vi.fn(),
    detach: vi.fn(),
    remove: vi.fn(),
    applyOptions: vi.fn(),
    fitContent: vi.fn(),
    addSeries: vi.fn(),
    removeSeries: vi.fn(),
    createChart: vi.fn(),
    createSeriesMarkers: vi.fn(),
    createPriceLine: vi.fn(),
    removePriceLine: vi.fn(),
  };
  return state;
});

vi.mock('lightweight-charts', () => ({
  ColorType: { Solid: 'solid' },
  CandlestickSeries: { kind: 'Candlestick' },
  LineSeries: { kind: 'Line' },
  LineStyle: { Solid: 0, Dashed: 2 },
  createChart: (...args: unknown[]) => {
    h.createChart(...args);
    return {
      addSeries: (...a: unknown[]) => {
        h.addSeries(...a);
        return {
          setData: h.setData,
          createPriceLine: h.createPriceLine,
          removePriceLine: h.removePriceLine,
          priceToCoordinate: vi.fn((p: number) => 300 - p),
        };
      },
      removeSeries: h.removeSeries,
      timeScale: () => ({
        fitContent: h.fitContent,
        timeToCoordinate: vi.fn(() => 450),
        subscribeVisibleLogicalRangeChange: vi.fn(),
        subscribeVisibleTimeRangeChange: vi.fn(),
      }),
      applyOptions: h.applyOptions,
      remove: h.remove,
    };
  },
  createSeriesMarkers: (...args: unknown[]) => {
    h.createSeriesMarkers(...args);
    return { setMarkers: h.setMarkers, detach: h.detach };
  },
}));

import { LightweightCandleChart } from '../charts/LightweightCandleChart';
import {
  aggregateDailyToWeekly,
  buildMarkers,
  catalystBanner,
  eventsFromCoreResults,
  isRegularSessionBar,
  markerStyle,
  synthesizeIntradayFromDaily,
  toCandlestickData,
  toChartTime,
} from '../charts/markerAdapter';
import { MARKER_CATEGORIES } from '../charts/chartTypes';
import { dto } from './helpers';

function daily(dateStr: string, close = 100): Candle {
  // Alpaca fecha las velas diarias a medianoche ET (04:00Z en EDT, 05:00Z en EST).
  const ts = Date.parse(`${dateStr}T05:00:00.000Z`);
  return { timestamp: new Date(ts).toISOString(), time: ts / 1000, open: close, high: close + 1, low: close - 1, close, volume: 10 };
}
function hourly(iso: string): Candle {
  const ts = Date.parse(iso);
  return { timestamp: new Date(ts).toISOString(), time: ts / 1000, open: 10, high: 11, low: 9, close: 10.5, volume: 5 };
}

beforeEach(() => {
  Object.values(h).forEach((f) => f.mockClear());
});

describe('LightweightCandleChart (task 2.1)', () => {
  it('crea el gráfico nativo v5, añade la serie de velas y le entrega los datos convertidos', () => {
    const candles = [daily('2026-11-04'), daily('2026-11-05'), daily('2026-11-06')];
    const { unmount } = render(<LightweightCandleChart source="ALPACA" candles={candles} timeframe="1Day" />);
    expect(h.createChart).toHaveBeenCalledTimes(1);
    expect(h.addSeries).toHaveBeenCalledWith({ kind: 'Candlestick' }, expect.objectContaining({ upColor: chartPalette().up }));
    expect(h.createSeriesMarkers).toHaveBeenCalledTimes(1);
    const sent = h.setData.mock.calls.at(-1)![0] as { time: string }[];
    expect(sent.map((c) => c.time)).toEqual(['2026-11-04', '2026-11-05', '2026-11-06']);
    unmount();
    expect(h.detach).toHaveBeenCalled();
    expect(h.remove).toHaveBeenCalled();
  });

  it('sin velas no dibuja series de ejemplo y lo indica', () => {
    render(<LightweightCandleChart source="ALPACA" candles={[]} timeframe="1Day" />);
    expect(h.setData.mock.calls.at(-1)![0]).toEqual([]);
    expect(screen.getByTestId('chart-empty')).toBeDefined();
  });

  it('se redimensiona con ResizeObserver cuando existe', () => {
    let callback: ResizeObserverCallback | undefined;
    const disconnect = vi.fn();
    vi.stubGlobal('ResizeObserver', class {
      constructor(cb: ResizeObserverCallback) { callback = cb; }
      observe() {}
      disconnect() { disconnect(); }
    });
    const { unmount } = render(<LightweightCandleChart source="ALPACA" candles={[daily('2026-11-04')]} timeframe="1Day" />);
    callback!([{ contentRect: { width: 777 } } as ResizeObserverEntry], {} as ResizeObserver);
    expect(h.applyOptions).toHaveBeenCalledWith({ width: 777 });
    unmount();
    expect(disconnect).toHaveBeenCalled();
    vi.unstubAllGlobals();
  });

  it('muestra el banner de catalizador futuro y entrega los marcadores al plugin', () => {
    const markers = [{ time: '2026-11-06', position: 'belowBar', color: '#fff', shape: 'arrowUp', text: 'x' }] as never;
    render(<LightweightCandleChart source="ALPACA" candles={[daily('2026-11-06')]} timeframe="1Day" markers={markers}
      banner={catalystBanner('2026-11-20', '2026-11-10T15:00:00.000Z')} />);
    expect(screen.getByTestId('catalyst-banner').textContent).toContain('2026-11-20');
    expect(h.setMarkers).toHaveBeenLastCalledWith(markers);
  });

  it('soporta capas y niveles de soporte/resistencia/strike/breakeven de forma segura', () => {
    const candles = [daily('2026-11-04'), daily('2026-11-05')];
    const { unmount } = render(
      <LightweightCandleChart
        source="ALPACA"
        candles={candles}
        timeframe="1Day"
        supportPrice={95}
        resistancePrice={105}
        strikePrice={100}
        breakevenPrice={98}
        spotPrice={102.5}
        layers={{ spot: true, supportResistance: true, strikeBreakeven: true, emas: true, bollinger: true }}
      />
    );
    expect(h.createChart).toHaveBeenCalled();
    unmount();
  });

  it('renderiza la línea de Spot cuando layers.spot es true', () => {
    const candles = [daily('2026-11-04'), daily('2026-11-05')];
    const { unmount } = render(
      <LightweightCandleChart
        source="ALPACA"
        candles={candles}
        timeframe="1Day"
        spotPrice={102.5}
        layers={{ spot: true }}
      />
    );
    expect(h.createChart).toHaveBeenCalled();
    unmount();
  });

  it('soporta proyecciones de Monte Carlo en modo cono P5-P95', () => {
    const candles = [daily('2026-11-04'), daily('2026-11-05')];
    const { unmount } = render(
      <LightweightCandleChart
        source="ALPACA"
        candles={candles}
        timeframe="1Day"
        spotPrice={100}
        monteCarloTargetPrice={105}
        monteCarloP5Price={95}
        monteCarloP95Price={115}
        monteCarloExpiration="2026-11-20"
        projections={{ mcMode: 'cone' }}
      />
    );
    expect(h.addSeries).toHaveBeenCalledWith({ kind: 'Line' }, expect.objectContaining({ color: chartPalette().mcEdge }));
    unmount();
  });

  it('soporta proyecciones de Monte Carlo en modo spaghetti (5 trayectorias)', () => {
    const candles = [daily('2026-11-04'), daily('2026-11-05')];
    const { unmount } = render(
      <LightweightCandleChart
        source="ALPACA"
        candles={candles}
        timeframe="1Day"
        spotPrice={100}
        monteCarloTargetPrice={105}
        monteCarloP5Price={95}
        monteCarloP95Price={115}
        monteCarloExpiration="2026-11-20"
        projections={{ mcMode: 'spaghetti' }}
      />
    );
    expect(h.addSeries).toHaveBeenCalledWith({ kind: 'Line' }, expect.objectContaining({ color: chartPalette().mcPath }));
    unmount();
  });

  it('soporta proyecciones de Monte Carlo en modo threeLevels y zonas de P&L', () => {
    const candles = [daily('2026-11-04'), daily('2026-11-05')];
    const { unmount } = render(
      <LightweightCandleChart
        source="ALPACA"
        candles={candles}
        timeframe="1Day"
        spotPrice={100}
        strikePrice={95}
        breakevenPrice={93}
        monteCarloTargetPrice={105}
        monteCarloP5Price={92}
        monteCarloP95Price={118}
        monteCarloExpiration="2026-11-20"
        projections={{ mcMode: 'threeLevels', pnlZones: true }}
      />
    );
    expect(h.createPriceLine).toHaveBeenCalledWith(expect.objectContaining({ title: expect.stringContaining('MC P95') }));
    expect(h.createPriceLine).toHaveBeenCalledWith(expect.objectContaining({ title: expect.stringContaining('Ganancia Máxima (Strike)') }));
    expect(h.createPriceLine).toHaveBeenCalledWith(expect.objectContaining({ title: expect.stringContaining('Límite Breakeven') }));
    unmount();
  });

  it('muestra aviso de catalizador de earnings si está activado en proyecciones', () => {
    const candles = [daily('2026-11-04'), daily('2026-11-05')];
    render(
      <LightweightCandleChart
        source="ALPACA"
        candles={candles}
        timeframe="1Day"
        earningsDate="2026-11-15"
        monteCarloExpiration="2026-11-20"
        projections={{ mcMode: 'none', earningsCatalyst: true }}
      />
    );
    const banner = screen.getByTestId('catalyst-banner');
    expect(banner.textContent).toContain('Catalizador C06: Resultados trimestrales (Earnings) el 2026-11-15');
  });

  it('soporta activación simultánea combinada (cono + spaghetti + tres percentiles)', () => {
    const candles = [daily('2026-11-04'), daily('2026-11-05')];
    const { unmount } = render(
      <LightweightCandleChart
        source="ALPACA"
        candles={candles}
        timeframe="1Day"
        spotPrice={100}
        strikePrice={95}
        breakevenPrice={93}
        monteCarloTargetPrice={105}
        monteCarloP5Price={92}
        monteCarloP95Price={118}
        monteCarloExpiration="2026-11-20"
        projections={{ cone: true, spaghetti: true, threeLevels: true, pnlZones: true }}
      />
    );
    expect(h.addSeries).toHaveBeenCalledWith({ kind: 'Line' }, expect.objectContaining({ color: chartPalette().mcEdge }));
    expect(h.addSeries).toHaveBeenCalledWith({ kind: 'Line' }, expect.objectContaining({ color: chartPalette().mcPath }));
    expect(h.createPriceLine).toHaveBeenCalledWith(expect.objectContaining({ title: expect.stringContaining('MC P95') }));
    unmount();
  });

  it('soporta campana de Gauss en fecha de expiración', () => {
    const candles = [daily('2026-11-04'), daily('2026-11-05')];
    const { unmount } = render(
      <LightweightCandleChart
        source="ALPACA"
        candles={candles}
        timeframe="1Day"
        spotPrice={100}
        monteCarloTargetPrice={105}
        monteCarloP5Price={92}
        monteCarloP95Price={118}
        monteCarloExpiration="2026-11-20"
        projections={{ bellCurve: true }}
      />
    );
    expect(screen.getByTestId('bell-curve-svg')).toBeDefined();
    unmount();
  });

  it('permite selección granular de EMAs (20, 50, 200) y muestra la leyenda flotante correspondiente', () => {
    // Generar 250 velas para permitir convergencia de EMA 20, 50 y 200
    const candles250 = Array.from({ length: 250 }, (_, i) => {
      const d = new Date(Date.parse('2025-01-01T05:00:00Z') + i * 86400000);
      return daily(d.toISOString().slice(0, 10), 100 + i * 0.1);
    });

    const { unmount, rerender } = render(
      <LightweightCandleChart
        source="ALPACA"
        candles={candles250}
        timeframe="1Day"
        layers={{
          emas: true,
          emaOptions: { ema20: true, ema50: true, ema200: true },
        }}
      />
    );

    // Las 3 series deben ser añadidas con sus colores respectivos
    expect(h.addSeries).toHaveBeenCalledWith({ kind: 'Line' }, expect.objectContaining({ color: chartPalette().ema20 })); // EMA 20
    expect(h.addSeries).toHaveBeenCalledWith({ kind: 'Line' }, expect.objectContaining({ color: chartPalette().ema50 })); // EMA 50
    expect(h.addSeries).toHaveBeenCalledWith({ kind: 'Line' }, expect.objectContaining({ color: chartPalette().ema200 })); // EMA 200

    const legend = screen.getByTestId('ema-legend');
    expect(legend.textContent).toContain('EMA 20');
    expect(legend.textContent).toContain('EMA 50');
    expect(legend.textContent).toContain('EMA 200');

    // Desactivar EMA 20 y EMA 50, dejando solo EMA 200
    rerender(
      <LightweightCandleChart
        source="ALPACA"
        candles={candles250}
        timeframe="1Day"
        layers={{
          emas: true,
          emaOptions: { ema20: false, ema50: false, ema200: true },
        }}
      />
    );

    const legend2 = screen.getByTestId('ema-legend');
    expect(legend2.textContent).not.toMatch(/EMA 20\b/);
    expect(legend2.textContent).not.toContain('EMA 50');
    expect(legend2.textContent).toContain('EMA 200');

    unmount();
  });
});

describe('aggregateDailyToWeekly', () => {
  it('agrupa velas diarias por semana de lunes a viernes', () => {
    const dailyBars = [
      daily('2026-11-02', 100), // Lunes
      daily('2026-11-03', 102), // Martes
      daily('2026-11-04', 104), // Miércoles
      daily('2026-11-05', 101), // Jueves
      daily('2026-11-06', 105), // Viernes
      daily('2026-11-09', 106), // Siguiente lunes
      daily('2026-11-10', 108), // Siguiente martes
    ];

    const weekly = aggregateDailyToWeekly(dailyBars);
    expect(weekly).toHaveLength(2);
    expect(weekly[0]!.open).toBe(100);
    expect(weekly[0]!.close).toBe(105);
    expect(weekly[1]!.open).toBe(106);
    expect(weekly[1]!.close).toBe(108);
  });

  it('subdivide velas diarias en velas intradía de alta resolución (1H y 15M) para sesión regular', () => {
    const dailyBars: Candle[] = [
      { timestamp: '2026-11-19T05:00:00.000Z', time: 1795150800, open: 100, high: 105, low: 98, close: 104, volume: 7000 },
      { timestamp: '2026-11-20T05:00:00.000Z', time: 1795237200, open: 104, high: 108, low: 102, close: 107, volume: 14000 },
    ];

    const hourly = synthesizeIntradayFromDaily(dailyBars, '1Hour');
    expect(hourly).toHaveLength(14); // 7 velas por día * 2 días
    expect(hourly.every((b) => isRegularSessionBar(b.timestamp, 60))).toBe(true);

    const chartDataHourly = toCandlestickData(hourly, '1Hour');
    expect(chartDataHourly).toHaveLength(14);
    // Verificar orden estrictamente ascendente
    for (let i = 1; i < chartDataHourly.length; i++) {
      expect(Number(chartDataHourly[i]!.time)).toBeGreaterThan(Number(chartDataHourly[i - 1]!.time));
    }

    const min15 = synthesizeIntradayFromDaily(dailyBars, '15Min');
    expect(min15).toHaveLength(52); // 26 velas por día * 2 días
    expect(min15.every((b) => isRegularSessionBar(b.timestamp, 15))).toBe(true);

    const chartData15 = toCandlestickData(min15, '15Min');
    expect(chartData15).toHaveLength(52);
    for (let i = 1; i < chartData15.length; i++) {
      expect(Number(chartData15[i]!.time)).toBeGreaterThan(Number(chartData15[i - 1]!.time));
    }
  });
});

describe('conversión de velas y sesión regular (task 2.1)', () => {
  it('velas diarias usan la fecha de sesión en America/New_York', () => {
    expect(toChartTime('2026-11-09T05:00:00.000Z', '1Day')).toBe('2026-11-09');
    expect(toChartTime('2026-07-09T04:00:00.000Z', '1Day')).toBe('2026-07-09');
  });
  it('velas intradía usan segundos Unix y solo la sesión regular 09:30-16:00 ET', () => {
    // 2026-11-10 14:30Z = 09:30 EST; 13:00Z = 08:00 EST (pre-mercado); 21:00Z = 16:00 EST (post)
    expect(isRegularSessionBar('2026-11-10T14:30:00.000Z')).toBe(true);
    expect(isRegularSessionBar('2026-11-10T13:00:00.000Z')).toBe(false);
    expect(isRegularSessionBar('2026-11-10T21:00:00.000Z')).toBe(false);
    expect(isRegularSessionBar('2026-11-10T20:00:00.000Z')).toBe(true);
    const data = toCandlestickData(
      [hourly('2026-11-10T13:00:00.000Z'), hourly('2026-11-10T15:00:00.000Z'), hourly('2026-11-10T21:00:00.000Z')], '1Hour');
    expect(data).toHaveLength(1);
    expect(data[0]!.time).toBe(Date.parse('2026-11-10T15:00:00.000Z') / 1000);
  });
});

describe('markerAdapter (task 2.2 / 2.3)', () => {
  const candles = [daily('2026-11-04'), daily('2026-11-05'), daily('2026-11-06'), daily('2026-11-09')];

  it('mapea las 5 categorías del Plan Maestro a formas y colores', () => {
    const styles = MARKER_CATEGORIES.map((category) => markerStyle({ category, asOf: '2026-11-05T15:00:00.000Z' }));
    expect(styles.map((s) => s.shape)).toEqual(['arrowUp', 'circle', 'square', 'circle', 'arrowUp']);
    expect(markerStyle({ category: 'SIGNAL_GENERATED', direction: 'DOWN', asOf: 'x' }).shape).toBe('arrowDown');
    expect(markerStyle({ category: 'POSITION_CLOSED', asOf: 'x' }).color).toBe(chartPalette().markerClosed);
    expect(markerStyle({ category: 'POSITION_ASSIGNED', strategy: 'COVERED_CALL', asOf: 'x' })).toMatchObject({ shape: 'arrowDown', color: chartPalette().markerAssigned });
    expect(markerStyle({ category: 'POSITION_OPENED', strategy: 'COVERED_CALL', asOf: 'x' }).color).toBe(chartPalette().strike);
  });

  it('ancla cada marcador a la sesión de su asOf, no a la última vela', () => {
    const { markers } = buildMarkers([
      { category: 'SIGNAL_GENERATED', asOf: '2026-11-05T15:00:00.000Z', direction: 'UP' },
      { category: 'POSITION_OPENED', asOf: '2026-11-06T15:00:00.000Z', strategy: 'CASH_SECURED_PUT' },
    ], candles, '1Day');
    expect(markers.map((m) => m.time)).toEqual(['2026-11-05', '2026-11-06']);
  });

  it('asOf en fin de semana se ancla a la última sesión previa; el pasado sin historial se recorta y se cuenta', () => {
    const log = vi.fn();
    const r = buildMarkers([
      { category: 'POSITION_CLOSED', asOf: '2026-11-08T15:00:00.000Z' }, // domingo -> viernes 11-06
      { category: 'POSITION_EXPIRED', asOf: '2026-10-01T15:00:00.000Z' }, // anterior al historial
    ], candles, '1Day', log);
    expect(r.markers.map((m) => m.time)).toEqual(['2026-11-06']);
    expect(r.clippedBeforeRange).toBe(1);
    expect(log).toHaveBeenCalledWith(expect.stringContaining('1 evento(s)'));
  });

  it('sin velas ningún marcador se dibuja (unplotted)', () => {
    const r = buildMarkers([{ category: 'SIGNAL_GENERATED', asOf: '2026-11-05T15:00:00.000Z' }], [], '1Day');
    expect(r.markers).toEqual([]);
    expect(r.unplotted).toBe(1);
  });

  it('intradía ancla a la vela horaria correspondiente', () => {
    const bars = [hourly('2026-11-10T14:00:00.000Z'), hourly('2026-11-10T15:00:00.000Z'), hourly('2026-11-10T16:00:00.000Z')];
    const r = buildMarkers([{ category: 'SIGNAL_GENERATED', asOf: '2026-11-10T15:20:00.000Z' }], bars, '1Hour');
    expect(r.markers[0]!.time).toBe(Date.parse('2026-11-10T15:00:00.000Z') / 1000);
  });

  it('SIGNAL_GENERATED nace de resultados de core con señal direccional y no de UNAVAILABLE/HOLD', () => {
    const events = eventsFromCoreResults([
      dto('TECNICO', 'PASS', 0.8, { signal: 'BUY' }),
      dto('INDICADORES', 'FAIL', 0.2, { signal: 'SELL' }),
      dto('FUNDAMENTAL', 'UNAVAILABLE', 0),
      dto('NOTICIAS', 'PASS', 0.5, { signal: 'HOLD' }),
    ]);
    expect(events.map((e) => [e.coreId, e.direction])).toEqual([['TECNICO', 'UP'], ['INDICADORES', 'DOWN']]);
  });

  it('banner de catalizador: solo eventos futuros dentro de la ventana de DTE', () => {
    const asOf = '2026-11-10T15:00:00.000Z';
    expect(catalystBanner('2026-11-12', asOf)?.daysRemaining).toBe(2);
    expect(catalystBanner('2026-11-11', asOf)?.text).toContain('1 día');
    expect(catalystBanner('2026-11-10', asOf)).toBeNull(); // hoy: ya no es futuro
    expect(catalystBanner('2026-11-01', asOf)).toBeNull();
    expect(catalystBanner('2026-12-30', asOf, '2026-12-18')).toBeNull(); // después del vencimiento
    expect(catalystBanner('no-fecha', asOf)).toBeNull();
    expect(catalystBanner(undefined, asOf)).toBeNull();
  });
});
