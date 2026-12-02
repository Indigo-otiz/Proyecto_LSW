import { vi } from 'vitest';

/** Doble de `lightweight-charts` para jsdom (sin canvas). */
export const chartSpies = {
  setData: vi.fn(),
  setMarkers: vi.fn(),
  createChart: vi.fn(),
};

export const lightweightChartsMock = {
  ColorType: { Solid: 'solid' },
  CandlestickSeries: { kind: 'Candlestick' },
  createChart: (...args: unknown[]) => {
    chartSpies.createChart(...args);
    return {
      addSeries: () => ({ setData: chartSpies.setData }),
      timeScale: () => ({ fitContent: () => {} }),
      applyOptions: () => {},
      remove: () => {},
    };
  },
  createSeriesMarkers: () => ({ setMarkers: chartSpies.setMarkers, detach: () => {} }),
};
