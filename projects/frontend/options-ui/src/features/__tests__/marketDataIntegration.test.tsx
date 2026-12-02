import React from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { fireEvent, render, screen, waitFor } from '@testing-library/react';

vi.mock('lightweight-charts', async () => (await import('./mockLightweightCharts')).lightweightChartsMock);

import { AppProvider } from '../../context/AppContext';
import { ApiClient } from '../../services/api';
import type { ChainCoverage, ChainStrikeRow, OptionQuote } from '../../types';
import { OpportunityScreenerMode1 } from '../screener/OpportunityScreenerMode1';
import { AssetDetailMode2 } from '../screener/AssetDetailMode2';
import { chainStateOf, loadMarketBundle, preliminaryExpirationRange } from '../screener/marketLoader';
import { pickCandidate, runStagedScan } from '../screener/scanEngine';
import { DEFAULT_FILTERS, MAX_SYMBOLS_PER_BLOCK, type BundleChainCoverage, type MarketBundle, type Opportunity } from '../screener/screenerTypes';
import { WATCHLIST_STORAGE_KEY } from '../screener/watchlistStore';
import { CORE_IDS } from '../confluence/confluenceTypes';
import { LocalCoreEvaluationProvider, type CoreEvaluationRequest, type ICoreEvaluationProvider } from '../confluence/coreProvider';
import { bundleFixture, dto, syntheticCandles } from './helpers';

// Fase 6C.2, frente D2–D5: frontera de carga y presentación (MDS-08, MDS-10, MDS-11; contratos C-1 a C-5).
// DOBLES: API y reloj simulados; ninguna solicitud real.

const START = '2026-11-13T20:00:00.000Z'; // viernes 13, 15:00 en Nueva York → R = 2026-11-13
const END = '2026-11-13T20:00:04.000Z';
const TRADE = '2026-11-13T19:59:58.000Z';

const quote = (strike: number, optionType: 'CALL' | 'PUT', over: Partial<OptionQuote> = {}): OptionQuote => ({
  symbol: `AAPL261218${optionType === 'PUT' ? 'P' : 'C'}${String(strike * 1000).padStart(8, '0')}`, underlying: 'AAPL', strike, expiration: '2026-12-18', optionType,
  bid: 1.4, ask: 1.6, mid: 1.5, iv: 0.3, delta: optionType === 'PUT' ? -0.25 : 0.25, openInterest: null, volume: null, quoteObservedAt: '2026-11-13T19:59:00Z', ...over,
});
const row = (strike: number): ChainStrikeRow => ({ strike, call: quote(strike, 'CALL'), put: quote(strike, 'PUT') });
const COVERAGE: ChainCoverage = { status: 'COMPLETE', pagesFetched: 1, maxPages: 2, pageSize: 1000, contractsReceived: 4, withoutQuote: 0, withoutGreeks: 0, unpaired: 0 };
const spotData = (over: Record<string, unknown> = {}) => ({
  symbol: 'AAPL', spotPriceUSD: 224.23, bidUSD: 224.2, askUSD: 224.3, source: 'ALPACA_LIVE_FEED', timestamp: TRADE, provider: 'ALPACA',
  priceBasis: 'LAST_TRADE' as const, feed: 'iex', observedAt: TRADE, tradeObservedAt: TRADE, quoteObservedAt: '2026-11-13T19:59:59.000Z', capturedAt: '2026-11-13T20:00:01.000Z', ...over,
});

function fakeApi(over: { spot?: unknown; chain?: unknown; candles?: unknown } = {}) {
  const getCandles = vi.fn(async () => (over.candles ?? { success: true, bars: syntheticCandles(), source: 'ALPACA', asOf: START }) as never);
  const getSpotQuote = vi.fn(async (..._args: unknown[]) => (over.spot ?? { success: true, data: spotData() }) as never);
  const getChainData = vi.fn(async (..._args: unknown[]) => (over.chain ?? { success: true, rows: [row(200), row(210)], source: 'ALPACA_LIVE_FEED', unpaired: [], coverage: COVERAGE, provider: 'ALPACA' }) as never);
  return { getCandles, getSpotQuote, getChainData };
}
/** Reloj que devuelve los instantes dados, en orden, y cuenta sus lecturas. */
function clockOf(...instants: string[]) {
  let n = 0;
  const clock = () => instants[Math.min(n++, instants.length - 1)]!;
  return { clock, reads: () => n };
}

describe('marketLoader — rango preliminar de vencimientos (C-5) y proveedor por capacidad (C-4)', () => {
  it('conserva la última sesión de 303 velas y los diagnósticos de antigüedad', async () => {
    const run = async (endExclusive: string) => {
      const bars = syntheticCandles(303, endExclusive);
      const api = {
        ...fakeApi(),
        getCandles: async (_sym: string, _tf?: string, options?: { limit?: number }) => ({
          success: true, bars: bars.slice(0, options?.limit), source: 'ALPACA' as const, asOf: END,
        }),
      };
      const bundle = await loadMarketBundle(api, 'AAPL', clockOf(START, END).clock);
      expect(bundle.candles?.bars.at(-1)?.timestamp).toBe(bars.at(-1)!.timestamp);
      return new LocalCoreEvaluationProvider().evaluate({
        symbol: 'AAPL', strategy: 'CASH_SECURED_PUT', asOf: END, evaluatedAt: END,
        candles: bundle.candles, spot: bundle.spot, option: null, only: ['TECNICO', 'INDICADORES'],
      });
    };
    const recent = await run('2026-11-13T05:00:00.000Z');
    const stale = await run('2026-10-30T05:00:00.000Z');
    expect(recent.find(r => r.coreId === 'INDICADORES')?.confidence).toBeGreaterThan(0);
    expect(stale.find(r => r.coreId === 'INDICADORES')?.confidence).toBe(0);
    expect(stale.find(r => r.coreId === 'TECNICO')?.status).toBe('UNAVAILABLE');
    expect(JSON.stringify(recent.find(r => r.coreId === 'TECNICO')?.evidence)).toContain('2026-11-13T05:00');
  });

  it('pide de R+29 a R+46 desde la fecha de Nueva York al iniciar la carga, sin proveedor fijo', async () => {
    expect(preliminaryExpirationRange(START)).toEqual({ reference: '2026-11-13', from: '2026-12-12', to: '2026-12-29' });
    // 03:30 UTC del día 14 todavía es el día 13 en Nueva York.
    expect(preliminaryExpirationRange('2026-11-14T03:30:00.000Z').reference).toBe('2026-11-13');
    const api = fakeApi();
    const bundle = await loadMarketBundle(api, ' aapl ', clockOf(START, END).clock);
    expect(api.getSpotQuote.mock.calls[0]).toEqual(['AAPL']); // sin proveedor: lo resuelve el catálogo
    expect(api.getChainData.mock.calls[0]).toEqual(['AAPL', 224.23, undefined, undefined, { from: '2026-12-12', to: '2026-12-29' }]);
    expect(bundle.chainCoverage).toMatchObject({ status: 'COMPLETE', provider: 'ALPACA', expirationFrom: '2026-12-12', expirationTo: '2026-12-29', contractsReceived: 4 });
    expect(bundle.chainUnavailable).toBeNull();
  });

  it('carga que cruza la medianoche de Nueva York: la ventana exacta sigue dentro del rango pedido', async () => {
    // Empieza a las 23:59 del día 13 y termina a las 00:01 del día 14 (hora de Nueva York).
    const api = fakeApi({
      spot: { success: true, data: spotData({ observedAt: '2026-11-14T04:58:00.000Z', tradeObservedAt: '2026-11-14T04:58:00.000Z', quoteObservedAt: null, capturedAt: '2026-11-14T04:59:30.000Z' }) },
      chain: { success: true, rows: [{ strike: 210, call: quote(210, 'CALL', { expiration: '2026-12-29' }), put: quote(210, 'PUT', { expiration: '2026-12-29' }) }], source: 'ALPACA_LIVE_FEED', unpaired: [], coverage: COVERAGE, provider: 'ALPACA' },
    });
    const bundle = await loadMarketBundle(api, 'AAPL', clockOf('2026-11-14T04:59:00.000Z', '2026-11-14T05:01:00.000Z').clock);
    expect(api.getChainData.mock.calls[0]![4]).toEqual({ from: '2026-12-12', to: '2026-12-29' });
    expect(bundle.chainCoverage?.status).toBe('COMPLETE'); // un día de diferencia está cubierto
    // 2026-12-29 está a 45 DTE del corte (día 14): el filtro exacto de pickCandidate lo acepta.
    expect(pickCandidate(bundle.chain, 'CASH_SECURED_PUT', 224.23, bundle.fetchedAt)?.dte).toBe(45);
  });

  it('exceso de más de un día: INCOMPLETE RANGE_EXCEEDED como condición del bundle, sin segunda consulta ni código de proveedor', async () => {
    const api = fakeApi();
    const bundle = await loadMarketBundle(api, 'AAPL', clockOf(START, '2026-11-15T20:00:00.000Z').clock);
    expect(api.getChainData).toHaveBeenCalledTimes(1);
    expect(bundle.chainCoverage).toMatchObject({ status: 'INCOMPLETE', reason: 'RANGE_EXCEEDED' });
    expect(bundle.chainUnavailable).toBeNull(); // no es un fallo del proveedor
    expect(bundle.errors.join(' ')).toContain('cobertura temporal');
    expect(chainStateOf(bundle)).toMatchObject({ state: 'INCOMPLETE', provisional: true });
  });
});

describe('marketLoader — spot y corte de la carga (C-1)', () => {
  it('entrega el tipo extendido con los instantes originales, sin recortar', async () => {
    const bundle = await loadMarketBundle(fakeApi(), 'AAPL', clockOf(START, END).clock);
    expect(bundle.spot).toEqual({
      price: 224.23, source: 'ALPACA_LIVE_FEED', observedAt: TRADE, priceBasis: 'LAST_TRADE', feed: 'iex',
      tradeObservedAt: TRADE, quoteObservedAt: '2026-11-13T19:59:59.000Z', capturedAt: '2026-11-13T20:00:01.000Z',
    });
    expect(bundle.fetchedAt).toBe(END); // relojes alineados: el corte es el reloj del cliente
  });

  it('servidor adelantado: el corte es capturedAt y el spot queda coherente, sin tocar sus fechas', async () => {
    const ahead = '2026-11-13T20:05:00.000Z', observed = '2026-11-13T20:04:58.000Z';
    const api = fakeApi({ spot: { success: true, data: spotData({ observedAt: observed, tradeObservedAt: observed, capturedAt: ahead }) } });
    const bundle = await loadMarketBundle(api, 'AAPL', clockOf(START, END).clock);
    expect(bundle.fetchedAt).toBe(ahead);
    expect(bundle.spot).toMatchObject({ observedAt: observed, capturedAt: ahead });
    expect(Date.parse(bundle.spot!.observedAt)).toBeLessThanOrEqual(Date.parse(bundle.fetchedAt));
  });

  it('cliente adelantado: el corte es el reloj del cliente y nada se rejuvenece', async () => {
    const bundle = await loadMarketBundle(fakeApi(), 'AAPL', clockOf('2026-11-13T20:10:00.000Z', '2026-11-13T20:10:04.000Z').clock);
    expect(bundle.fetchedAt).toBe('2026-11-13T20:10:04.000Z');
    expect(bundle.spot).toMatchObject({ observedAt: TRADE, capturedAt: '2026-11-13T20:00:01.000Z' });
  });

  it('observación posterior a su captura: incoherente; no hay spot, no entra en el máximo y no se adelanta el corte', async () => {
    const api = fakeApi({ spot: { success: true, data: spotData({ observedAt: '2026-11-13T20:30:00.000Z', capturedAt: '2026-11-13T20:20:00.000Z' }) } });
    const bundle = await loadMarketBundle(api, 'AAPL', clockOf(START, END).clock);
    expect(bundle.spot).toBeNull();
    expect(bundle.fetchedAt).toBe(END);
    expect(bundle.errors.join(' ')).toContain('incoherente');
    expect(bundle.errors.join(' ')).toContain('2026-11-13T20:30:00.000Z'); // la fecha se informa tal cual
    expect(api.getChainData).not.toHaveBeenCalled();
    expect(chainStateOf(bundle)).toMatchObject({ state: 'UNAVAILABLE' });
  });

  it('spot sin capturedAt válido o sin procedencia: no disponible; el corte es el reloj del cliente', async () => {
    for (const over of [{ capturedAt: undefined }, { capturedAt: 'ayer' }, { priceBasis: undefined }, { observedAt: undefined }, { feed: undefined }]) {
      const bundle = await loadMarketBundle(fakeApi({ spot: { success: true, data: spotData(over) } }), 'AAPL', clockOf(START, END).clock);
      expect(bundle.spot, JSON.stringify(over)).toBeNull();
      expect(bundle.fetchedAt).toBe(END);
    }
  });

  it('el corte se fija una sola vez: el reloj se lee al iniciar y al terminar, y fetchedAt no cambia después', async () => {
    const c = clockOf(START, END, '2026-11-13T21:00:00.000Z');
    const bundle = await loadMarketBundle(fakeApi(), 'AAPL', c.clock);
    expect(c.reads()).toBe(2);
    expect(bundle.fetchedAt).toBe(END);
  });
});

describe('marketLoader — cadena: contratos sin pareja, fecha de la cotización y motivos', () => {
  it('añade los contratos sin pata opuesta con el mismo filtro de IV y Delta, y transporta quoteObservedAt', async () => {
    const api = fakeApi({ chain: {
      success: true, rows: [row(200)], source: 'ALPACA_LIVE_FEED', provider: 'ALPACA',
      unpaired: [quote(195, 'PUT', { quoteObservedAt: null }), quote(190, 'PUT', { delta: null })],
      coverage: { ...COVERAGE, contractsReceived: 4, unpaired: 2, withoutGreeks: 1 },
    } });
    const bundle = await loadMarketBundle(api, 'AAPL', clockOf(START, END).clock);
    expect(bundle.chain.map((r) => `${r.optionType}${r.strike}`)).toEqual(['CALL200', 'PUT200', 'PUT195']);
    expect(bundle.chain.find((r) => r.strike === 200 && r.optionType === 'PUT')!.quoteObservedAt).toBe('2026-11-13T19:59:00Z');
    expect(bundle.chain.find((r) => r.strike === 195)!.quoteObservedAt).toBeNull(); // ausente sigue ausente
    expect(bundle.errors.join(' ')).toContain('1 contratos sin IV/delta');
    // El contrato sin pareja puede ser candidato con sus valores publicados.
    expect(pickCandidate(bundle.chain.filter((r) => r.strike === 195), 'CASH_SECURED_PUT', 224.23, bundle.fetchedAt)?.row.strike).toBe(195);
  });

  it('cadena vacía con cobertura COMPLETE es un resultado válido, distinto de «no disponible»', async () => {
    const api = fakeApi({ chain: { success: true, rows: [], source: 'ALPACA_LIVE_FEED', unpaired: [], coverage: { ...COVERAGE, contractsReceived: 0 }, provider: 'ALPACA' } });
    const bundle = await loadMarketBundle(api, 'AAPL', clockOf(START, END).clock);
    expect(bundle.chain).toEqual([]);
    expect(chainStateOf(bundle)).toMatchObject({ state: 'COMPLETE', provisional: false });
  });

  it('cadena no disponible: conserva el motivo, el proveedor y el instante de reanudación', async () => {
    const retryAt = '2026-11-13T23:00:00.000Z';
    const api = fakeApi({ chain: { success: false, rows: [], source: '', error: 'ALPACA está bloqueado por cuota', reasonCode: 'PROVIDER_QUOTA_EXHAUSTED', provider: 'ALPACA', retryAt } });
    const bundle = await loadMarketBundle(api, 'AAPL', clockOf(START, END).clock);
    expect(bundle.chainCoverage).toBeNull();
    expect(bundle.chainUnavailable).toEqual({ reasonCode: 'PROVIDER_QUOTA_EXHAUSTED', provider: 'ALPACA', retryAt, message: 'ALPACA está bloqueado por cuota' });
    expect(bundle.errors.join(' ')).toContain(`PROVIDER_QUOTA_EXHAUSTED, se reanuda ${retryAt}`);
    expect(chainStateOf(bundle)).toMatchObject({ state: 'UNAVAILABLE', retryAt });
  });

  it('una respuesta sin cobertura declarada no se presume completa', async () => {
    const api = fakeApi({ chain: { success: true, rows: [row(200)], source: 'X' } });
    const bundle = await loadMarketBundle(api, 'AAPL', clockOf(START, END).clock);
    expect(bundle.chainCoverage).toMatchObject({ status: 'UNKNOWN', reason: 'NOT_DECLARED' });
  });
});

describe('api — proveedor opcional, rango y campos aditivos (MDS-04)', () => {
  let calls: { url: string; headers: Record<string, string> }[] = [];
  const respond = (body: unknown, status = 200) => {
    calls = [];
    vi.stubGlobal('fetch', vi.fn(async (url: string, init?: RequestInit) => {
      calls.push({ url: String(url), headers: (init?.headers ?? {}) as Record<string, string> });
      return new Response(JSON.stringify(body), { status });
    }));
  };
  afterEach(() => vi.unstubAllGlobals());

  it('sin proveedor no se envía provider ni X-Market-Provider; con proveedor explícito se conservan', async () => {
    respond({ status: 'success', provider: 'YAHOO_FINANCE', data: { symbol: 'AAPL', spotPriceCents: 22423, bidCents: null, askCents: null, source: 'YAHOO_FINANCE_LIVE', timestamp: TRADE, priceBasis: 'LAST_TRADE', feed: 'YAHOO_FINANCE', observedAt: TRADE, tradeObservedAt: TRADE, quoteObservedAt: null, capturedAt: END } });
    const api = new ApiClient();
    const q = await api.getSpotQuote('AAPL');
    expect(calls[0]!.url).not.toContain('provider=');
    expect(calls[0]!.headers['X-Market-Provider']).toBeUndefined();
    expect(q.data).toMatchObject({ provider: 'YAHOO_FINANCE', priceBasis: 'LAST_TRADE', feed: 'YAHOO_FINANCE', observedAt: TRADE, quoteObservedAt: null, capturedAt: END, bidUSD: null });
    await api.getSpotQuote('AAPL', 'ALPACA');
    expect(calls[1]!.url).toContain('provider=ALPACA');
    expect(calls[1]!.headers['X-Market-Provider']).toBe('ALPACA');
  });

  it('cadena por rango: envía expirationFrom/expirationTo sin proveedor y lee coverage, unpaired y provider', async () => {
    const wire = (strike: number, type: 'CALL' | 'PUT', extra: Record<string, unknown> = {}) => ({ symbol: `X${type}${strike}`, underlying: 'AAPL', strikeCents: strike * 100, expirationDate: '2026-12-18', optionType: type, bidCents: 140, askCents: 160, midCents: 150, impliedVolatility: 0.3, delta: -0.25, quoteObservedAt: null, ...extra });
    respond({ status: 'success', source: 'ALPACA_LIVE_FEED', provider: 'ALPACA', data: [{ strikeCents: 20000, call: wire(200, 'CALL'), put: wire(200, 'PUT', { quoteObservedAt: '2026-11-13T19:59:00Z' }) }], unpaired: [wire(195, 'PUT')], coverage: { ...COVERAGE, status: 'INCOMPLETE', reason: 'PAGE_LIMIT_REACHED' } });
    const api = new ApiClient();
    const res = await api.getChainData('AAPL', 224.23, undefined, undefined, { from: '2026-12-12', to: '2026-12-29' });
    expect(calls[0]!.url).toContain('expirationFrom=2026-12-12&expirationTo=2026-12-29');
    expect(calls[0]!.url).not.toContain('provider=');
    expect(calls[0]!.url).not.toContain('expiration=');
    expect(calls[0]!.headers['X-Market-Provider']).toBeUndefined();
    expect(res).toMatchObject({ success: true, provider: 'ALPACA', coverage: { status: 'INCOMPLETE', reason: 'PAGE_LIMIT_REACHED' } });
    expect(res.rows[0]!.put.quoteObservedAt).toBe('2026-11-13T19:59:00Z');
    expect(res.rows[0]!.call.quoteObservedAt).toBeNull();
    expect(res.unpaired).toMatchObject([{ strike: 195, optionType: 'PUT' }]);
  });

  it('cadena vacía por rango con cobertura es éxito; un fallo conserva reasonCode, provider y retryAt', async () => {
    respond({ status: 'success', source: 'ALPACA_LIVE_FEED', provider: 'ALPACA', data: [], unpaired: [], coverage: COVERAGE });
    const api = new ApiClient();
    expect(await api.getChainData('AAPL', 224.23, undefined, undefined, { from: '2026-12-12', to: '2026-12-29' })).toMatchObject({ success: true, rows: [], coverage: { status: 'COMPLETE' } });
    // R2 (CHAIN-I02, design decisión 2): también sin rango, un 200 con lista vacía es un éxito vacío, distinto de un
    // fallo; la vista lo presenta como «sin contratos» con su cobertura, no como error del proveedor.
    expect(await api.getChainData('AAPL', 224.23, 'ALPACA', '2026-12-18')).toMatchObject({ success: true, rows: [], coverage: { status: 'COMPLETE' } });
    respond({ status: 'error', error: { message: 'bloqueado', reasonCode: 'PROVIDER_QUOTA_EXHAUSTED', provider: 'ALPACA', retryAt: END } }, 500);
    expect(await api.getChainData('AAPL', 224.23, undefined, undefined, { from: '2026-12-12', to: '2026-12-29' })).toMatchObject({ success: false, reasonCode: 'PROVIDER_QUOTA_EXHAUSTED', provider: 'ALPACA', retryAt: END });
    expect(await api.getSpotQuote('AAPL')).toMatchObject({ success: false, reasonCode: 'PROVIDER_QUOTA_EXHAUSTED', retryAt: END });
    respond({ status: 'UNAVAILABLE', error: 'PROVIDER_NOT_CONFIGURED', reasonCode: 'PROVIDER_NOT_CONFIGURED', provider: null, message: 'La capacidad BARS no tiene proveedor activo configurado.' }, 503);
    expect(await api.getCandles('AAPL')).toMatchObject({ success: false, reasonCode: 'PROVIDER_NOT_CONFIGURED' });
  });
});

// ---------------- Interfaz

const wrap = (ui: React.ReactElement) => render(<AppProvider>{ui}</AppProvider>);
const fakeProvider: ICoreEvaluationProvider = {
  id: 'FAKE',
  evaluate: async (req) => (req.only ?? CORE_IDS).map((id) => dto(id, 'PASS', 0.8, { symbol: req.symbol, strategy: req.strategy, asOf: req.asOf, evaluatedAt: req.evaluatedAt })),
};
const coverage = (status: BundleChainCoverage['status'], reason?: BundleChainCoverage['reason']): BundleChainCoverage => ({
  status, ...(reason ? { reason } : {}), provider: 'ALPACA', expirationFrom: '2026-12-09', expirationTo: '2026-12-26', contractsReceived: 3, withoutQuote: 0, withoutGreeks: 0, unpaired: 0,
});

async function scanWith(loadMarket: (s: string) => Promise<MarketBundle>, symbols: string) {
  const view = wrap(<OpportunityScreenerMode1 loadMarket={loadMarket} provider={fakeProvider} />);
  fireEvent.change(screen.getByLabelText('Nombre de watchlist'), { target: { value: 'W' } });
  fireEvent.change(screen.getByLabelText('Símbolos de watchlist'), { target: { value: symbols } });
  fireEvent.click(screen.getByText('Guardar watchlist'));
  fireEvent.change(screen.getByLabelText('Confluencia mínima'), { target: { value: '0' } });
  fireEvent.change(screen.getByLabelText('Mostrar'), { target: { value: '10' } });
  // Para probar la cobertura y omisión de contratos (MDS-08, MDS-10), se desactivan los cores de subyacente puro
  fireEvent.click(screen.getByLabelText('Incluir Soportes y resistencias'));
  fireEvent.click(screen.getByLabelText('Incluir Indicadores técnicos'));
  fireEvent.click(screen.getByLabelText('Incluir Fundamental'));
  fireEvent.click(screen.getByLabelText('Incluir Noticias y earnings'));
  fireEvent.click(screen.getByLabelText('Incluir Inteligencia Artificial (Gemini)'));
  fireEvent.click(screen.getByText('Iniciar escaneo'));
  await waitFor(() => expect(screen.getByTestId('scan-status').textContent).toContain('COMPLETE'), { timeout: 15000 });
  return view;
}
const rowOrder = () => [...document.querySelectorAll('[data-testid^="row-"]')].map((e) => e.getAttribute('data-testid'));

beforeEach(() => {
  // Los fixtures de este archivo están fechados el 2026-11-10: sin reloj fijo caducan por la política de frescura de 4 días.
  vi.useFakeTimers({ toFake: ['Date'] }); vi.setSystemTime(new Date('2026-11-10T21:00:00.000Z'));
  localStorage.clear();
  vi.stubGlobal('fetch', vi.fn(async () => new Response('{}', { status: 503 })));
});
afterEach(() => { vi.useRealTimers(); vi.unstubAllGlobals(); vi.restoreAllMocks(); });

describe('Modo 1 — cobertura parcial y estados distinguibles (MDS-08, MDS-10)', () => {
  const STATES: Record<string, Partial<MarketBundle>> = {
    AAA: { chainCoverage: coverage('COMPLETE') },
    BBB: { chainCoverage: coverage('INCOMPLETE', 'PAGE_LIMIT_REACHED') },
    CCC: { chainCoverage: coverage('UNKNOWN') },
    DDD: { chain: [], chainSource: null, chainCoverage: null, chainUnavailable: { reasonCode: 'PROVIDER_REJECTED', provider: 'ALPACA', retryAt: null, message: 'Error Alpaca (403)' }, errors: ['Cadena de opciones no disponible (PROVIDER_REJECTED): Error Alpaca (403)'] },
    EEE: { chain: [], chainCoverage: coverage('INCOMPLETE', 'PAGE_LIMIT_REACHED') },
  };
  const withCoverage = async (s: string) => bundleFixture(s, STATES[s] ?? {});

  it('marca los candidatos provisionales, cuenta los cuatro estados por separado y no describe el escaneo como exhaustivo', async () => {
    await scanWith(withCoverage, 'AAA BBB CCC DDD EEE');
    expect(screen.getByTestId('chain-coverage').textContent).toContain('1 completas · 2 incompletas · 1 de cobertura desconocida · 1 no disponibles');
    expect(screen.getByTestId('coverage-BBB').textContent).toContain('provisional · cadena incompleta');
    expect(screen.getByTestId('coverage-BBB').getAttribute('title')).toContain('máximo de páginas');
    expect(screen.getByTestId('coverage-CCC').textContent).toContain('provisional · cobertura desconocida');
    expect(screen.queryByTestId('coverage-AAA')).toBeNull();
    const summary = screen.getByTestId('provisional-summary').textContent!;
    expect(summary).toContain('2 resultados provisionales');
    expect(summary).toContain('no es una búsqueda exhaustiva');
    // Sin candidato sobre cadena parcial: se indica que fue parcial, no que no existe contrato elegible.
    expect(screen.getByTestId('skipped-EEE').textContent).toContain('cadena incompleta (la búsqueda no fue exhaustiva)');
    // No disponible: con su motivo, distinto de una cadena vacía.
    expect(screen.getByTestId('skipped-DDD').textContent).toContain('cadena no disponible: PROVIDER_REJECTED');
  }, 30000);

  it('la cobertura no altera el orden del ranking ni la confluencia', async () => {
    const first = await scanWith(withCoverage, 'AAA BBB CCC');
    const order = rowOrder();
    const confluence = ['AAA', 'BBB', 'CCC'].map((s) => screen.getByTestId(`confluence-${s}`).textContent);
    first.unmount();
    localStorage.clear();
    await scanWith(async (s) => bundleFixture(s), 'AAA BBB CCC'); // mismos datos, sin cobertura declarada
    expect(rowOrder()).toEqual(order);
    expect(['AAA', 'BBB', 'CCC'].map((s) => screen.getByTestId(`confluence-${s}`).textContent)).toEqual(confluence);
    expect(order).toHaveLength(3);
  }, 30000);

  it('un escaneo sin oportunidades es válido: termina COMPLETE y cada símbolo tiene su motivo', async () => {
    await scanWith(async (s) => bundleFixture(s, { chain: [], chainCoverage: coverage('COMPLETE') }), 'AAA BBB CCC');
    expect(screen.getByTestId('empty-table')).toBeDefined();
    // Con «Estrategia propia» seleccionada por defecto (rev. 9) se exige la banda 30–45 DTE: el motivo nombra esa banda.
    for (const s of ['AAA', 'BBB', 'CCC']) expect(screen.getByTestId(`skipped-${s}`).textContent).toContain('Sin contrato en 30–45 DTE con |Delta| 0.20–0.35 en la cadena real');
    expect(screen.queryByTestId('provisional-summary')).toBeNull();
  }, 30000);
});

describe('Modo 1 — límite operativo de 12 símbolos por bloque (MDS-11)', () => {
  const TWENTY = Array.from({ length: 20 }, (_, i) => `S${String.fromCharCode(65 + i)}`); // SA … ST
  const stored = () => JSON.parse(localStorage.getItem(WATCHLIST_STORAGE_KEY)!)[0].symbols as string[];

  it('watchlist de 20: escanea 12, lista 8 pendientes, no empieza sola y continúa por acción del usuario', async () => {
    const loaded: string[] = [];
    await scanWith(async (s) => { loaded.push(s); return bundleFixture(s, { chainCoverage: coverage('COMPLETE') }); }, TWENTY.join(' '));
    expect(MAX_SYMBOLS_PER_BLOCK).toBe(12);
    expect(loaded).toEqual(TWENTY.slice(0, 12)); // en el orden de la watchlist
    expect(screen.getByTestId('scan-counters').textContent).toContain('Activos escaneados 12/12');
    const pending = screen.getByTestId('pending-symbols').textContent!;
    for (const s of TWENTY.slice(12)) expect(pending).toContain(s);
    expect(pending).toContain('límite operativo de 12 símbolos por bloque');
    expect(pending).toContain('no garantiza evitar límites de tasa');
    expect(stored()).toEqual(TWENTY); // la watchlist almacenada no cambia
    // El bloque siguiente no comienza solo.
    await new Promise((r) => setTimeout(r, 50));
    expect(loaded).toHaveLength(12);

    fireEvent.click(screen.getByText('Escanear siguiente bloque (8)'));
    await waitFor(() => expect(loaded).toHaveLength(20), { timeout: 15000 });
    await waitFor(() => expect(screen.getByTestId('scan-status').textContent).toContain('COMPLETE'), { timeout: 15000 });
    expect(loaded.slice(12)).toEqual(TWENTY.slice(12));
    expect(screen.queryByTestId('pending-symbols')).toBeNull();
    expect(screen.getByTestId('chain-coverage').textContent).toContain('20 completas'); // ningún símbolo sin estado
    expect(stored()).toEqual(TWENTY);
  }, 60000);

  it('watchlist de 12 o menos: se procesan todos y no hay pendientes', async () => {
    const loaded: string[] = [];
    await scanWith(async (s) => { loaded.push(s); return bundleFixture(s); }, TWENTY.slice(0, 12).join(' '));
    expect(loaded).toHaveLength(12);
    expect(screen.queryByTestId('pending-symbols')).toBeNull();
  }, 60000);

  it('continuación con un proveedor bloqueado por cuota: se muestra el instante de reanudación', async () => {
    const retryAt = '2026-11-13T23:00:00.000Z';
    const blocked = (s: string) => bundleFixture(s, {
      spot: null, chain: [], chainSource: null, chainCoverage: null,
      chainUnavailable: { reasonCode: 'SPOT_UNAVAILABLE', provider: null, retryAt, message: 'La cadena no se consultó porque no hay cotización spot' },
      errors: [`Cotización spot no disponible (PROVIDER_QUOTA_EXHAUSTED, se reanuda ${retryAt}): ALPACA está bloqueado por cuota`],
    });
    const second = TWENTY.slice(12);
    await scanWith(async (s) => (second.includes(s) ? blocked(s) : bundleFixture(s, { chainCoverage: coverage('COMPLETE') })), TWENTY.join(' '));
    expect(screen.queryByTestId('quota-notice')).toBeNull();
    fireEvent.click(screen.getByText('Escanear siguiente bloque (8)'));
    await waitFor(() => expect(screen.getByTestId('quota-notice').textContent).toContain(retryAt), { timeout: 15000 });
    await waitFor(() => expect(screen.getByTestId('scan-status').textContent).toContain('COMPLETE'), { timeout: 15000 });
    expect(screen.getByTestId(`skipped-${second[0]}`).textContent).toContain('PROVIDER_QUOTA_EXHAUSTED');
    expect(screen.getByTestId('chain-coverage').textContent).toContain('12 completas · 8 no disponibles');
  }, 60000);
});

describe('Modo 2 — cobertura en el detalle del activo (MDS-10)', () => {
  it('con cobertura parcial el contrato evaluado se identifica como provisional, con estado y motivo', async () => {
    wrap(<AssetDetailMode2 initialSymbol="AAA" provider={fakeProvider} loadMarket={async (s) => bundleFixture(s, { chainCoverage: coverage('INCOMPLETE', 'PAGE_LIMIT_REACHED') })} />);
    await waitFor(() => expect(screen.getByTestId('chain-coverage')).toBeDefined(), { timeout: 15000 });
    const text = screen.getByTestId('chain-coverage').textContent!;
    expect(text).toContain('cadena incompleta');
    expect(text).toContain('máximo de páginas');
    expect(text).toContain('El contrato evaluado es provisional');
  }, 30000);

  it('con cobertura completa no se marca como provisional; sin cadena se muestra el motivo', async () => {
    const complete = wrap(<AssetDetailMode2 initialSymbol="AAA" provider={fakeProvider} loadMarket={async (s) => bundleFixture(s, { chainCoverage: coverage('COMPLETE') })} />);
    await waitFor(() => expect(screen.getByTestId('chain-coverage')).toBeDefined(), { timeout: 15000 });
    expect(screen.getByTestId('chain-coverage').textContent).toContain('cadena completa');
    expect(screen.getByTestId('chain-coverage').textContent).not.toContain('provisional');
    complete.unmount();
    wrap(<AssetDetailMode2 initialSymbol="AAA" provider={fakeProvider} loadMarket={async (s) => bundleFixture(s, { chain: [], chainCoverage: null, chainUnavailable: { reasonCode: 'RATE_LIMITED', provider: 'ALPACA', retryAt: '2026-11-13T23:00:00.000Z', message: 'límite de tasa' } })} />);
    await waitFor(() => expect(screen.getByTestId('chain-coverage')).toBeDefined(), { timeout: 15000 });
    expect(screen.getByTestId('chain-coverage').textContent).toContain('cadena no disponible (RATE_LIMITED, se reanuda 2026-11-13T23:00:00.000Z');
  }, 30000);
});

// ---------------- Integración (tarea 8.1): del cargador a los siete cores

describe('integración — cargador, escáner y los siete cores sobre las condiciones de cadena y las bases de spot', () => {
  const QUOTE_AT = '2026-11-13T19:59:59.000Z';
  const SPOTS = {
    LAST_TRADE: spotData(),
    QUOTE_MID: spotData({ priceBasis: 'QUOTE_MID', observedAt: QUOTE_AT, timestamp: QUOTE_AT, tradeObservedAt: '2026-11-12T20:59:00.000Z', quoteObservedAt: QUOTE_AT }),
  };
  const chainOk = (coverage?: ChainCoverage) => ({ success: true, rows: [row(200), row(210)], source: 'ALPACA_LIVE_FEED', unpaired: [], provider: 'ALPACA', ...(coverage ? { coverage } : {}) });
  const CHAINS = {
    COMPLETE: chainOk(COVERAGE),
    INCOMPLETE: chainOk({ ...COVERAGE, status: 'INCOMPLETE', reason: 'PAGE_LIMIT_REACHED' }),
    UNKNOWN: chainOk({ ...COVERAGE, status: 'UNKNOWN' }),
  };
  const scan = async (bundle: MarketBundle) => {
    const calls: CoreEvaluationRequest[] = [];
    const local = new LocalCoreEvaluationProvider();
    const provider: ICoreEvaluationProvider = { id: 'REC', evaluate: async (req) => { calls.push(req); return local.evaluate(req); } };
    const out = await runStagedScan([bundle.symbol], 'CASH_SECURED_PUT', { ...DEFAULT_FILTERS, minConfluencePct: 0, minAnnualizedPct: 0 },
      { loadMarket: async () => bundle, provider, now: () => bundle.fetchedAt, yieldToUi: async () => {} }, () => {});
    return { out, calls };
  };
  /** Lo que determina el ranking: contrato elegido, confluencia, PoP y el estado y la puntuación de cada core. */
  const ranking = (o: Opportunity) => ({
    optionSymbol: o.optionSymbol, dte: o.dte, confluencePct: o.confluencePct, confluenceState: o.confluenceState, popPct: o.popPct, finalist: o.finalist,
    cores: o.results.map((r) => [r.coreId, r.status, r.score]),
  });
  /** Variante sintética: igual fecha contractual, sin metadatos auxiliares spot/cobertura. No representa el antiguo main. */
  const withoutAuxiliaryMetadata = (b: MarketBundle): MarketBundle => {
    const { chainCoverage: _c, chainUnavailable: _u, ...rest } = b;
    return { ...rest, spot: { price: b.spot!.price, source: b.spot!.source, observedAt: b.spot!.observedAt } as MarketBundle['spot'], chain: b.chain };
  };

  for (const basis of ['LAST_TRADE', 'QUOTE_MID'] as const) {
    for (const condition of ['COMPLETE', 'INCOMPLETE', 'UNKNOWN'] as const) {
      it(`spot ${basis}, cadena ${condition}: los siete cores reciben las fechas originales y el ranking no cambia`, async () => {
        const api = fakeApi({ spot: { success: true, data: SPOTS[basis] }, chain: CHAINS[condition] });
        const bundle = await loadMarketBundle(api, 'AAPL', clockOf(START, END).clock);
        expect(bundle.chainCoverage?.status).toBe(condition);
        const { out, calls } = await scan(bundle);
        expect(out.opportunities).toHaveLength(1);
        const o = out.opportunities[0]!;
        expect(new Set(o.results.map((r) => r.coreId))).toEqual(new Set(CORE_IDS));
        expect(o.spotObservedAt).toBe(SPOTS[basis].observedAt);
        // Etapa 1 sin Monte Carlo; etapa 2 solo Monte Carlo; etapa 3 síntesis IA de finalistas.
        expect(calls).toHaveLength(3);
        expect([...calls[0]!.only!].sort()).toEqual(CORE_IDS.filter((c) => c !== 'MONTE_CARLO').sort());
        expect(calls[1]!.only).toEqual(['MONTE_CARLO']);
        expect(calls[2]!.only).toEqual(['IA']);
        // La fecha original del spot llega a los siete cores en las dos etapas.
        for (const c of calls) {
          expect(c.spot?.observedAt).toBe(SPOTS[basis].observedAt);
          expect(c.asOf).toBe(bundle.fetchedAt);
        }
        // La procedencia viaja en el bundle y llega a la etapa 1. La etapa 2 reconstruye el spot desde la oportunidad
        // (precio, fuente y fecha) en `scanEngine.ts`; llevarla hasta ahí es del tramo de D1-b y no se da por cubierto.
        expect(calls[0]!.spot).toMatchObject({ priceBasis: basis, tradeObservedAt: SPOTS[basis].tradeObservedAt, quoteObservedAt: SPOTS[basis].quoteObservedAt, capturedAt: SPOTS[basis].capturedAt });
        // Igual fecha contractual explícita en ambos recorridos: solo se aíslan metadatos auxiliares.
        const main = await scan(withoutAuxiliaryMetadata(bundle));
        expect(main.out.opportunities.map(ranking)).toEqual(out.opportunities.map(ranking));
        expect(main.calls.map((c) => c.only)).toEqual(calls.map((c) => c.only));
      }, 60000);
    }

    it(`spot ${basis}, cadena no disponible: el símbolo se omite con motivo y ningún core se evalúa`, async () => {
      const api = fakeApi({ spot: { success: true, data: SPOTS[basis] }, chain: { success: false, rows: [], source: '', error: 'Error Alpaca (500)', reasonCode: 'PROVIDER_UNREACHABLE', provider: 'ALPACA' } });
      const bundle = await loadMarketBundle(api, 'AAPL', clockOf(START, END).clock);
      const { out, calls } = await scan(bundle);
      expect(out.opportunities).toEqual([]);
      expect(out.skipped).toHaveLength(1);
      expect(calls).toHaveLength(0);
      expect(chainStateOf(bundle)).toMatchObject({ state: 'UNAVAILABLE' });
      expect(bundle.errors.join(' ')).toContain('PROVIDER_UNREACHABLE');
    }, 60000);
  }

  it('la cobertura no cambia el candidato ni la confluencia entre COMPLETE, INCOMPLETE y UNKNOWN', async () => {
    const results = [];
    for (const condition of ['COMPLETE', 'INCOMPLETE', 'UNKNOWN'] as const) {
      const bundle = await loadMarketBundle(fakeApi({ chain: CHAINS[condition] }), 'AAPL', clockOf(START, END).clock);
      results.push((await scan(bundle)).out.opportunities.map(ranking));
    }
    expect(results[1]).toEqual(results[0]);
    expect(results[2]).toEqual(results[0]);
  }, 60000);
});
