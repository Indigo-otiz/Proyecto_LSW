// UI-1 (VID-01, opción A): la gráfica toma sus colores del tema activo y, al cambiar de tema, los reaplica sobre las
// instancias existentes sin crear otro gráfico ni volver a entregar datos.
import React from 'react';
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { act, render } from '@testing-library/react';
import type { Candle } from '@sixseven/contracts';
import { CHART_PALETTE, FONT_FAMILY_SANS } from '../../theme/tokens';

const h = vi.hoisted(() => ({
  createChart: vi.fn(),
  chartApplyOptions: vi.fn(),
  seriesApplyOptions: vi.fn(),
  setData: vi.fn(),
  remove: vi.fn(),
}));

vi.mock('lightweight-charts', () => ({
  ColorType: { Solid: 'solid' },
  CandlestickSeries: { kind: 'Candlestick' },
  LineSeries: { kind: 'Line' },
  LineStyle: { Solid: 0, Dashed: 2 },
  createChart: (...args: unknown[]) => {
    h.createChart(...args);
    return {
      addSeries: () => ({ setData: h.setData, applyOptions: h.seriesApplyOptions, createPriceLine: vi.fn(), removePriceLine: vi.fn() }),
      removeSeries: vi.fn(),
      timeScale: () => ({ fitContent: vi.fn(), timeToCoordinate: vi.fn(), subscribeVisibleLogicalRangeChange: vi.fn(), subscribeVisibleTimeRangeChange: vi.fn() }),
      applyOptions: h.chartApplyOptions,
      remove: h.remove,
    };
  },
  createSeriesMarkers: () => ({ setMarkers: vi.fn(), detach: vi.fn() }),
}));

import { LightweightCandleChart } from '../charts/LightweightCandleChart';
import { markerStyle } from '../charts/markerAdapter';

const candles: Candle[] = ['2026-11-04', '2026-11-05', '2026-11-06'].map((d, i) => {
  const ts = Date.parse(`${d}T05:00:00.000Z`);
  return { timestamp: new Date(ts).toISOString(), time: ts / 1000, open: 100 + i, high: 102 + i, low: 99 + i, close: 101 + i, volume: 10 };
});

const setTheme = async (theme: 'light' | 'dark') => {
  await act(async () => {
    document.documentElement.classList.remove('light', 'dark');
    document.documentElement.classList.add(theme);
    await Promise.resolve();
  });
};

describe('tema de la gráfica', () => {
  beforeEach(() => { Object.values(h).forEach((f) => f.mockClear()); document.documentElement.classList.remove('dark'); document.documentElement.classList.add('light'); });
  afterEach(() => { document.documentElement.classList.remove('light', 'dark'); });

  it('crea la gráfica con la paleta del tema activo', () => {
    render(<LightweightCandleChart source="ALPACA" candles={candles} timeframe="1Day" />);
    const options = h.createChart.mock.calls[0]![1] as { layout: { textColor: string } };
    expect(options.layout.textColor).toBe(CHART_PALETTE.light.axisText);
  });

  it('al cambiar de tema reaplica colores sin recrear la gráfica ni volver a entregar datos', async () => {
    render(<LightweightCandleChart source="ALPACA" candles={candles} timeframe="1Day" />);
    const created = h.createChart.mock.calls.length;
    const dataCalls = h.setData.mock.calls.length;
    await setTheme('dark');
    expect(h.createChart.mock.calls.length).toBe(created);
    expect(h.remove).not.toHaveBeenCalled();
    expect(h.setData.mock.calls.length).toBe(dataCalls);
    expect(h.chartApplyOptions).toHaveBeenCalledWith(expect.objectContaining({ layout: { textColor: CHART_PALETTE.dark.axisText } }));
    expect(h.seriesApplyOptions).toHaveBeenCalledWith(expect.objectContaining({ upColor: CHART_PALETTE.dark.up, downColor: CHART_PALETTE.dark.down }));
  });

  it('los marcadores usan la paleta indicada sin cambiar forma ni texto', () => {
    const light = markerStyle({ category: 'POSITION_ASSIGNED', strategy: 'COVERED_CALL', asOf: 'x' }, CHART_PALETTE.light);
    const dark = markerStyle({ category: 'POSITION_ASSIGNED', strategy: 'COVERED_CALL', asOf: 'x' }, CHART_PALETTE.dark);
    expect([light.shape, light.text, light.position]).toEqual([dark.shape, dark.text, dark.position]);
    expect(light.color).toBe(CHART_PALETTE.light.markerAssigned);
    expect(dark.color).toBe(CHART_PALETTE.dark.markerAssigned);
  });
});

// VID-06 / S1: la fuente de la gráfica es Inter y, si llega después de crearla, se aplica a la misma instancia.
describe('fuente de la gráfica', () => {
  let resolveFont: () => void = () => {};
  const load = vi.fn(() => new Promise<void>((r) => { resolveFont = r; }));
  beforeEach(() => {
    Object.values(h).forEach((f) => f.mockClear()); load.mockClear();
    Object.defineProperty(document, 'fonts', { configurable: true, value: { load } });
  });
  afterEach(() => { delete (document as { fonts?: unknown }).fonts; });
  const fontCalls = () => h.chartApplyOptions.mock.calls.filter(([o]) => (o as { layout?: { fontFamily?: string } }).layout?.fontFamily);

  it('crea la gráfica con la pila de Inter', () => {
    render(<LightweightCandleChart source="ALPACA" candles={candles} timeframe="1Day" />);
    const options = h.createChart.mock.calls[0]![1] as { layout: { fontFamily: string } };
    expect(options.layout.fontFamily).toBe(FONT_FAMILY_SANS);
    expect(FONT_FAMILY_SANS.startsWith("'Inter Variable'")).toBe(true);
    expect(load).toHaveBeenCalledWith('12px "Inter Variable"');
  });

  it('al terminar de cargar Inter reaplica la familia sin recrear la gráfica ni volver a entregar datos', async () => {
    render(<LightweightCandleChart source="ALPACA" candles={candles} timeframe="1Day" />);
    const created = h.createChart.mock.calls.length;
    const dataCalls = h.setData.mock.calls.length;
    expect(fontCalls()).toHaveLength(0);
    await act(async () => { resolveFont(); await Promise.resolve(); });
    expect(fontCalls()).toEqual([[{ layout: { fontFamily: FONT_FAMILY_SANS } }]]);
    expect(h.createChart.mock.calls.length).toBe(created);
    expect(h.remove).not.toHaveBeenCalled();
    expect(h.setData.mock.calls.length).toBe(dataCalls);
  });

  it('si la gráfica se desmonta antes de cargar la fuente no se aplican opciones a una instancia eliminada', async () => {
    const view = render(<LightweightCandleChart source="ALPACA" candles={candles} timeframe="1Day" />);
    view.unmount();
    await act(async () => { resolveFont(); await Promise.resolve(); });
    expect(h.remove).toHaveBeenCalledTimes(1);
    expect(fontCalls()).toHaveLength(0);
  });
});
