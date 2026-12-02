import React from 'react';
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { render, screen } from '@testing-library/react';

vi.mock('lightweight-charts', async () => (await import('./mockLightweightCharts')).lightweightChartsMock);

import { AppProvider } from '../../context/AppContext';
import { AnalysisView } from '../../screens/AnalysisView';
import { SimulatorChart } from '../charts/SimulatorChart';

const bars = Array.from({ length: 30 }, (_, i) => ({
  timestamp: new Date(Date.UTC(2026, 0, 1 + i)).toISOString(), open: 100 + i, high: 102 + i, low: 99 + i, close: 101 + i, volume: 1000,
}));

let calls: string[] = [];
const stub = (candles: 'ok' | 'down') =>
  vi.stubGlobal('fetch', vi.fn(async (url: string, init?: RequestInit) => {
    calls.push(`${init?.method ?? 'GET'} ${String(url)}`);
    if (String(url).includes('/market-data/candles')) {
      return candles === 'ok'
        ? new Response(JSON.stringify({ bars, source: 'ALPACA' }), { status: 200 })
        : new Response(JSON.stringify({ message: 'caído' }), { status: 503 });
    }
    return new Response(JSON.stringify({ status: 'error' }), { status: 503 });
  }));
beforeEach(() => { calls = []; });
afterEach(() => vi.unstubAllGlobals());

describe('W-2 · el simulador usa Lightweight Charts, sin iframe', () => {
  it('con velas disponibles muestra la gráfica nativa y la fuente', async () => {
    stub('ok');
    const { container } = render(<AppProvider><SimulatorChart symbol="SPY" /></AppProvider>);
    expect(await screen.findByText(/Fuente de velas: ALPACA/, {}, { timeout: 5000 })).toBeDefined();
    expect(container.querySelector('iframe')).toBeNull();
    expect(calls.some((c) => c.startsWith('GET') && c.includes('symbol=SPY'))).toBe(true);
  });

  it('con velas no disponibles avisa y no se cae', async () => {
    stub('down');
    render(<AppProvider><SimulatorChart symbol="SPY" /></AppProvider>);
    expect((await screen.findByTestId('simulator-chart-unavailable', {}, { timeout: 5000 })).textContent).toContain('caído');
  });

  it('el componente SimulatorChart monta la gráfica nativa sin iframe ni TradingView', async () => {
    stub('down');
    const { container } = render(<AppProvider><SimulatorChart symbol="SPY" /></AppProvider>);
    expect(await screen.findByTestId('simulator-chart-unavailable', {}, { timeout: 15000 })).toBeDefined();
    expect(container.querySelector('iframe')).toBeNull();
    expect(container.innerHTML.toLowerCase()).not.toContain('tradingview');
  }, 60000);
});
