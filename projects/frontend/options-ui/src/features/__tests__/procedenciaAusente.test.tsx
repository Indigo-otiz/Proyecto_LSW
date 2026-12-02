// PRUEBAS NEGATIVAS de procedencia: cuando el backend NO informa fuente ni corte, la UI no inventa proveedor ni fecha; las velas FALLBACK,
// desconocidas o en caché se tratan igual en TODOS los consumidores de la gráfica (modos y simulador). Respuestas simuladas (dobles),
// no una respuesta real de proveedor.
import React from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';

vi.mock('lightweight-charts', async () => (await import('./mockLightweightCharts')).lightweightChartsMock);

import { AppProvider } from '../../context/AppContext';
import { defaultApiClient } from '../../services/api';
import { LightweightCandleChart } from '../charts/LightweightCandleChart';
import { SimulatorChart } from '../charts/SimulatorChart';
import { LocalCoreEvaluationProvider } from '../confluence/coreProvider';
import { AssetDetailMode2 } from '../screener/AssetDetailMode2';
import { loadMarketBundle } from '../screener/marketLoader';
import { baseRequest } from './helpers';
import { chartSpies } from './mockLightweightCharts';
import { feedsFor, mount, now, spyProvider } from './matrizFixtures';
import { syntheticCandles } from './helpers';

const LOCAL_CLOCK = '2026-11-10T21:05:00.000Z'; // fecha LOCAL de carga: distinta de cualquier fecha que informe el backend
const bars = syntheticCandles(12, '2026-11-10T05:00:00.000Z', 100);
const spotData = { symbol: 'AAA', spotPriceUSD: 100, bidUSD: 99.9, askUSD: 100.1, source: 'PROVEEDOR_SPOT_X', timestamp: '2026-11-10T20:58:30.000Z', provider: 'PROVEEDOR_SPOT_X',
  priceBasis: 'LAST_TRADE' as const, feed: 'iex', observedAt: '2026-11-10T20:58:30.000Z', tradeObservedAt: '2026-11-10T20:58:30.000Z', quoteObservedAt: null, capturedAt: '2026-11-10T20:59:00.000Z' };

/** API doble: velas con la respuesta indicada (con o sin source/asOf), spot válido y cadena no disponible. */
const apiWith = (candles: { source?: string; asOf?: string }) => ({
  getCandles: vi.fn(async () => ({ success: true, bars, ...candles })),
  getSpotQuote: vi.fn(async () => ({ success: true, data: spotData })),
  getChainData: vi.fn(async () => ({ success: false, error: 'cadena de prueba no disponible' })),
}) as never;

beforeEach(() => {
  localStorage.clear();
  chartSpies.setData.mockClear();
  vi.stubGlobal('fetch', vi.fn(async () => new Response('{}', { status: 503 })));
  vi.spyOn(defaultApiClient, 'getCoreFeeds').mockImplementation(async (symbol: string, _e?: string, _s?: number, contract?: string) => feedsFor(symbol, contract));
});
afterEach(() => { cleanup(); vi.restoreAllMocks(); vi.unstubAllGlobals(); });

describe('marketLoader · la ausencia de procedencia se propaga', () => {
  it('respuesta sin source ni asOf: el bundle NO trae proveedor ni corte de velas y la fecha local de carga queda aparte', async () => {
    const b = await loadMarketBundle(apiWith({}), 'AAA', () => LOCAL_CLOCK);
    expect(b.candles).not.toBeNull();
    expect('source' in b.candles!).toBe(false);
    expect('asOf' in b.candles!).toBe(false);
    expect(b.fetchedAt).not.toBe(undefined); // el corte local de carga sigue existiendo, separado de la procedencia de las velas
  });
  it('respuesta con source y asOf: se conservan exactamente', async () => {
    const b = await loadMarketBundle(apiWith({ source: 'CACHE', asOf: '2026-11-10T20:00:00.000Z' }), 'AAA', () => LOCAL_CLOCK);
    expect(b.candles).toMatchObject({ source: 'CACHE', asOf: '2026-11-10T20:00:00.000Z' });
  });
  it('FALLBACK sigue marcado en el bundle y con su aviso', async () => {
    const b = await loadMarketBundle(apiWith({ source: 'FALLBACK' }), 'AAA', () => LOCAL_CLOCK);
    expect(b.candles?.source).toBe('FALLBACK');
    expect(b.errors.join(' ')).toContain('FALLBACK');
  });
});

describe('Modo 2 · respuesta sin procedencia de velas', () => {
  it('la gráfica dice «no informada» y no muestra ALPACA ni la fecha local de carga como corte de la serie', async () => {
    const provider = spyProvider();
    mount(<AssetDetailMode2 initialSymbol="AAA" provider={provider} now={() => LOCAL_CLOCK} loadMarket={(s) => loadMarketBundle(apiWith({}), s, () => LOCAL_CLOCK)} />);
    await waitFor(() => expect(screen.getByTestId('core-grid')).toBeDefined(), { timeout: 30000 });
    const text = screen.getByTestId('chart-source').textContent ?? '';
    expect(text).toContain('Fuente de velas: no informada por el backend');
    expect(text).toContain('corte de la serie no informado');
    expect(text).not.toContain('ALPACA');
    expect(text).not.toContain(LOCAL_CLOCK);
  }, 60000);
});

describe('LightweightCandleChart · regla única de procedencia', () => {
  const draw = (source: string | undefined, asOf?: string) => render(<LightweightCandleChart candles={bars} timeframe="1Day" source={source} asOf={asOf} />);
  const sent = () => chartSpies.setData.mock.calls.at(-1)![0] as unknown[];

  it('no informada: se dibuja, pero se declara que la fuente y el corte no fueron informados', () => {
    draw(undefined);
    expect(sent()).toHaveLength(12);
    expect(screen.getByTestId('chart-source').textContent).toBe('Fuente de velas: no informada por el backend · corte de la serie no informado');
  });
  it('CACHE: se dibuja con el corte informado y se declara copia, no lectura en vivo', () => {
    draw('CACHE', '2026-11-10T20:00:00.000Z');
    expect(sent()).toHaveLength(12);
    expect(screen.getByTestId('chart-source').textContent).toBe('Fuente de velas: CACHE · corte de la serie 2026-11-10T20:00:00.000Z · copia en caché, no una lectura en vivo');
  });
  it.each(['FALLBACK', 'MOCK', 'fallback', ''])('fuente %j: no se dibuja y se avisa', (source) => {
    draw(source);
    expect(sent()).toHaveLength(0);
    expect(screen.getByTestId('chart-fallback').getAttribute('role')).toBe('alert');
    expect(screen.queryByTestId('chart-coverage')).toBeNull();
  });
  it('FALLBACK y fuente desconocida usan mensajes distintos', () => {
    const a = draw('FALLBACK'); const fb = screen.getByTestId('chart-fallback').textContent; a.unmount();
    draw('MOCK');
    expect(fb).toContain('Serie de respaldo (FALLBACK)');
    expect(screen.getByTestId('chart-fallback').textContent).toContain('Fuente de velas no reconocida (MOCK)');
  });
});

describe('SimulatorChart · aplica la misma regla (consumidor que antes la evadía)', () => {
  const respond = (body: Record<string, unknown>) => vi.stubGlobal('fetch', vi.fn(async (url: string) =>
    String(url).includes('/market-data/candles') ? new Response(JSON.stringify({ bars, ...body }), { status: 200 }) : new Response('{}', { status: 503 })));
  const open = () => render(<AppProvider><SimulatorChart symbol="SPY" /></AppProvider>);

  it('FALLBACK: no dibuja velas y avisa', async () => {
    respond({ source: 'FALLBACK' });
    open();
    expect((await screen.findByTestId('chart-fallback', {}, { timeout: 5000 })).textContent).toContain('no son datos de mercado reales');
    await waitFor(() => expect(chartSpies.setData).toHaveBeenLastCalledWith([]));
  });
  it('CACHE: dibuja y declara copia en caché con su corte', async () => {
    respond({ source: 'CACHE', asOf: '2026-11-10T20:00:00.000Z' });
    open();
    const text = (await screen.findByTestId('chart-source', {}, { timeout: 5000 })).textContent ?? '';
    expect(text).toContain('Fuente de velas: CACHE');
    expect(text).toContain('copia en caché');
    expect(text).toContain('corte de la serie 2026-11-10T20:00:00.000Z');
    await waitFor(() => expect((chartSpies.setData.mock.calls.at(-1)![0] as unknown[]).length).toBe(12));
  });
  it('sin source ni asOf: dibuja, declara «no informada» y no atribuye ALPACA', async () => {
    respond({});
    open();
    const text = (await screen.findByTestId('chart-source', {}, { timeout: 5000 })).textContent ?? '';
    expect(text).toContain('no informada por el backend');
    expect(text).not.toContain('ALPACA');
  });
});

describe('Núcleos · una serie sin fuente no se usa para inferir cierres', () => {
  const run = async (mutate: (c: NonNullable<ReturnType<typeof baseRequest>['candles']>) => unknown) => {
    const req = baseRequest({ only: ['TECNICO'] });
    const [r] = await new LocalCoreEvaluationProvider().evaluate({ ...req, candles: mutate(req.candles!) as never });
    return r!;
  };
  it('con source ALPACA el núcleo evalúa; sin source (y sin perfil de cierre) NO queda PASS/FAIL', async () => {
    const control = await run((c) => ({ ...c }));
    expect(['PASS', 'FAIL']).toContain(control.status);
    const { source: _s, ...noSource } = baseRequest().candles!;
    const sinFuente = await run(() => noSource);
    expect(['UNAVAILABLE', 'DEGRADED']).toContain(sinFuente.status);
  });
});
