// R1 · v2-watchlist-cotizaciones-autenticas (WLQ-01…05) en Mis listas. Dos dobles: (a) el cliente real de API con fetch
// doble, para comprobar que la vista consume getSpotQuote/verifySpotPayload de R2 sin otra validación; (b) un cliente con
// respuestas diferidas para controlar el orden de llegada, la cola y los cambios de contexto. Ningún proveedor real.
import React from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act, cleanup, fireEvent, render, screen, within } from '@testing-library/react';

vi.mock('../../components/TradingViewChart', () => ({ TradingViewChart: ({ symbol }: { symbol: string }) => <div data-testid="tv-chart">{symbol}</div> }));

type Call = { args: unknown[]; resolve: (v: unknown) => void; reject: (e: unknown) => void };
const h = vi.hoisted(() => {
  const listeners = new Set<() => void>();
  const store = {
    state: { selectedSymbol: 'AAPL', datastore: 'POSTGRES_SUPABASE' } as Record<string, string>,
    calls: [] as Array<{ args: unknown[]; resolve: (v: unknown) => void; reject: (e: unknown) => void }>,
    real: null as unknown,
    set(patch: Record<string, string>) { store.state = { ...store.state, ...patch }; listeners.forEach((l) => l()); },
    subscribe(l: () => void) { listeners.add(l); return () => listeners.delete(l); },
  };
  return { store };
});
vi.mock('../../context/AppContext', async () => {
  const React = await import('react');
  const deferred = { getSpotQuote: (...args: unknown[]) => new Promise((resolve, reject) => h.store.calls.push({ args, resolve, reject })) };
  return {
    useApp: () => {
      const s = React.useSyncExternalStore(h.store.subscribe, () => h.store.state);
      return { ...s, api: h.store.real ?? deferred, setSelectedSymbol: (v: string) => h.store.set({ selectedSymbol: v }) };
    },
  };
});

import { WatchlistView, MAX_CONCURRENT_QUOTES } from '../../screens/WatchlistView';
import { ApiClient } from '../../services/api';
import { WATCHLIST_STORAGE_KEY } from '../../screens/watchlistStorage';

const OBS = '2026-11-20T15:00:00.000Z';
const ok = (sym: string, price: number, extra: Record<string, unknown> = {}) => ({ success: true, data: { symbol: sym, spotPriceUSD: price, bidUSD: null, askUSD: null, source: 'ALPACA_LIVE_FEED', provider: 'ALPACA', timestamp: OBS, observedAt: OBS, ...extra } });
const save = (list: unknown) => localStorage.setItem(WATCHLIST_STORAGE_KEY, JSON.stringify(list));
const settle = async (i: number, value: unknown) => { await act(async () => { h.store.calls[i]!.resolve(value); await Promise.resolve(); await Promise.resolve(); }); };
const symbolsCalled = () => h.store.calls.map((c) => c.args[0]);
const priceOf = (s: string) => screen.getByTestId(`watchlist-price-${s}`).textContent;
const card = (s: string) => screen.getByTestId(`watchlist-card-${s}`);
const view = (props: Partial<React.ComponentProps<typeof WatchlistView>> = {}) =>
  render(<WatchlistView onNavigateToChain={props.onNavigateToChain ?? vi.fn()} onNavigateToAnalysis={props.onNavigateToAnalysis ?? vi.fn()} />);

beforeEach(() => {
  localStorage.clear();
  h.store.state = { selectedSymbol: 'AAPL', datastore: 'POSTGRES_SUPABASE' };
  h.store.calls.length = 0;
  h.store.real = null;
});
afterEach(() => { cleanup(); vi.useRealTimers(); vi.unstubAllGlobals(); vi.restoreAllMocks(); });

// ---------------------------------------------------------------- (a) cliente real
describe('Cliente real con fetch doble (WLQ-02, WLQ-03)', () => {
  const routes: Record<string, { status: number; body: unknown }> = {};
  let urls: string[] = [];
  beforeEach(() => {
    urls = [];
    for (const k of Object.keys(routes)) delete routes[k];
    vi.stubGlobal('fetch', vi.fn(async (url: string) => {
      urls.push(String(url));
      const sym = decodeURIComponent(String(url).split('/market/quotes/')[1]!.split('?')[0]!);
      const r = routes[sym] ?? { status: 503, body: { status: 'error', error: { message: 'sin ruta' } } };
      return new Response(JSON.stringify(r.body), { status: r.status });
    }));
    h.store.real = new ApiClient();
  });
  const good = (sym: string, over: Record<string, unknown> = {}) => ({ status: 'success', data: { symbol: sym, spotPriceCents: 22423, source: 'ALPACA_LIVE_FEED', provider: 'ALPACA', timestamp: OBS, observedAt: OBS, priceBasis: 'LAST_TRADE', feed: 'iex', ...over } });

  it('éxito, rechazo local, fallo clasificado y error sin clasificar: cada tarjeta con su causa y sin proveedor explícito', async () => {
    save([{ symbol: 'AAPL' }, { symbol: 'MSFT' }, { symbol: 'NVDA' }, { symbol: 'TSLA' }, { symbol: 'AMD' }]);
    routes.AAPL = { status: 200, body: good('AAPL') };
    routes.MSFT = { status: 200, body: good('MSFT', { spotPriceCents: 0 }) }; // cero ≠ precio
    routes.NVDA = { status: 502, body: { status: 'error', error: { message: 'Proveedor caído', reasonCode: 'PROVIDER_UNAVAILABLE', provider: 'ALPACA' } } };
    routes.TSLA = { status: 200, body: good('AMD') }; // otro símbolo
    routes.AMD = { status: 500, body: 'no json' };
    view();
    await vi.waitFor(() => expect(urls).toHaveLength(5));
    await vi.waitFor(() => expect(priceOf('AMD')).toBe('No disponible'));
    expect(urls.every((u) => !/provider=/.test(u))).toBe(true);
    expect(priceOf('AAPL')).toBe('$224.23');
    expect(within(card('AAPL')).getByText(/ALPACA_LIVE_FEED · proveedor ALPACA · observado 2026-11-20T15:00:00.000Z.*base LAST_TRADE · feed iex/)).toBeTruthy();
    expect(priceOf('MSFT')).toBe('No disponible');
    expect(screen.getByTestId('watchlist-cause-MSFT').textContent).toMatch(/Cotización no verificable: el precio recibido falta o no es un número positivo/);
    expect(priceOf('NVDA')).toBe('No disponible');
    expect(screen.getByTestId('watchlist-cause-NVDA').textContent).toBe('Proveedor caído · Motivo del servidor: PROVIDER_UNAVAILABLE (ALPACA)');
    expect(screen.getByTestId('watchlist-cause-TSLA').textContent).toMatch(/la respuesta es de AMD, no de TSLA/);
    expect(screen.getByTestId('watchlist-cause-AMD').textContent).toMatch(/^Error de consulta: /);
  });

  it('metadatos opcionales ausentes: «no informado», sin derivarlos', async () => {
    save([{ symbol: 'AAPL' }]);
    routes.AAPL = { status: 200, body: { status: 'success', data: { symbol: 'AAPL', spotPriceCents: 10000, source: 'TRADIER_API', timestamp: OBS } } };
    view();
    await vi.waitFor(() => expect(priceOf('AAPL')).toBe('$100.00'));
    expect(within(card('AAPL')).getByText(/TRADIER_API · proveedor no informado · observado 2026-11-20T15:00:00.000Z.* · base no informada · feed no informado/)).toBeTruthy();
  });

  it.each([
    ['fuente de demostración', { source: 'DEMO_SEED' }, /demostración/],
    ['sin fecha de observación', { timestamp: undefined, observedAt: undefined }, /fecha de observación/],
    ['sin fuente', { source: undefined }, /no declara su fuente/],
  ])('%s: rechazo local de la validación compartida', async (_n, over, cause) => {
    save([{ symbol: 'AAPL' }]);
    routes.AAPL = { status: 200, body: good('AAPL', over) };
    view();
    await vi.waitFor(() => expect(priceOf('AAPL')).toBe('No disponible'));
    expect(screen.getByTestId('watchlist-cause-AAPL').textContent).toMatch(cause);
  });
});

// ---------------------------------------------------------------- (b) cliente diferido
describe('Sin cifras ficticias ni persistencia de mercado (WLQ-01, WLQ-03)', () => {
  it('lista de partida: «Consultando…», variación no disponible y nada escrito al montar', () => {
    const spy = vi.spyOn(Storage.prototype, 'setItem');
    view();
    expect(priceOf('AAPL')).toBe('Consultando…');
    expect(document.body.textContent).not.toMatch(/224\.23|\+1\.42%|1\.42%|Vol\b|H:|L:/);
    expect(within(card('AAPL')).getByText('Variación diaria: no disponible')).toBeTruthy();
    expect(spy).not.toHaveBeenCalled();
    expect(localStorage.getItem(WATCHLIST_STORAGE_KEY)).toBeNull();
  });

  it('lista legada: cifras antiguas no se muestran y se avisa; el original no se reescribe al montar', () => {
    const raw = JSON.stringify([{ symbol: 'PLTR', name: 'Palantir', category: 'CUSTOM', baseSpot: 123.45, changePercent: 9.87 }]);
    localStorage.setItem(WATCHLIST_STORAGE_KEY, raw);
    view();
    expect(document.body.textContent).not.toMatch(/123\.45|9\.87/);
    expect(screen.getByTestId('watchlist-legacy-note')).toBeTruthy();
    expect(localStorage.getItem(WATCHLIST_STORAGE_KEY)).toBe(raw);
    expect(symbolsCalled()).toEqual(['PLTR']);
  });

  it('lista no recuperable: aviso, entradas recuperables visibles, altas/bajas bloqueadas y bytes intactos', () => {
    const raw = '[{"symbol":"AAPL","category":"TECH"},{"symbol":"$$$"}]';
    localStorage.setItem(WATCHLIST_STORAGE_KEY, raw);
    view();
    expect(screen.getByTestId('watchlist-storage-warning').textContent).toMatch(/no se pudieron leer/);
    expect(card('AAPL')).toBeTruthy();
    expect((screen.getByLabelText('Añadir ticker') as HTMLInputElement).disabled).toBe(true);
    expect((screen.getByLabelText('Eliminar AAPL de la watchlist') as HTMLButtonElement).disabled).toBe(true);
    expect(localStorage.getItem(WATCHLIST_STORAGE_KEY)).toBe(raw);
  });

  it('precio verificable con antigüedad original y sin variación fabricada', async () => {
    save([{ symbol: 'AAPL', category: 'TECH' }]);
    view();
    await settle(0, ok('AAPL', 0.5));
    expect(priceOf('AAPL')).toBe('$0.50');
    expect(within(card('AAPL')).getByText(/observado 2026-11-20T15:00:00.000Z \(hace \d+ d\)/)).toBeTruthy();
    expect(within(card('AAPL')).getByText('Variación diaria: no disponible')).toBeTruthy();
  });

  it('el símbolo del gráfico no aporta precio: TradingView es independiente', async () => {
    save([{ symbol: 'AAPL' }]);
    view();
    expect(screen.getByTestId('tv-chart').textContent).toBe('AAPL');
    expect(screen.getByText(/El gráfico es de TradingView, con su propia fuente/)).toBeTruthy();
    await settle(0, { success: false, error: 'Proveedor caído', reasonCode: 'PROVIDER_UNAVAILABLE' });
    expect(priceOf('AAPL')).toBe('No disponible');
  });
});

describe('Cola, deduplicación y contexto (WLQ-02, WLQ-04)', () => {
  it(`como máximo ${MAX_CONCURRENT_QUOTES} solicitudes simultáneas; las siguientes esperan; sin polling`, async () => {
    view(); // 8 símbolos de partida
    expect(h.store.calls).toHaveLength(2);
    expect(h.store.calls.every((c) => c.args.length === 1)).toBe(true); // sin proveedor explícito
    await settle(0, ok('SPY', 500));
    expect(h.store.calls).toHaveLength(3);
    for (let i = 1; i < 8; i++) await settle(i, ok(String(h.store.calls[i]!.args[0]), 10 + i));
    expect(h.store.calls).toHaveLength(8);
    vi.useFakeTimers();
    await act(async () => { vi.advanceTimersByTime(10 * 60_000); });
    expect(h.store.calls).toHaveLength(8);
  });

  it('respuestas invertidas: cada precio queda en su símbolo', async () => {
    save([{ symbol: 'AAPL' }, { symbol: 'MSFT' }]);
    view();
    await settle(1, ok('MSFT', 400));
    await settle(0, ok('AAPL', 200));
    expect(priceOf('AAPL')).toBe('$200.00');
    expect(priceOf('MSFT')).toBe('$400.00');
  });

  it('«Actualizar» no duplica símbolos en vuelo; repintar no consulta', async () => {
    save([{ symbol: 'AAPL' }]);
    const r = view();
    fireEvent.click(screen.getByRole('button', { name: 'Actualizar cotizaciones' }));
    fireEvent.click(screen.getByRole('button', { name: 'Actualizar cotizaciones' }));
    expect(symbolsCalled()).toEqual(['AAPL']);
    r.rerender(<WatchlistView onNavigateToChain={vi.fn()} onNavigateToAnalysis={vi.fn()} />);
    fireEvent.click(screen.getByRole('button', { name: 'Todos' }));
    expect(symbolsCalled()).toEqual(['AAPL']);
    await settle(0, ok('AAPL', 200));
    fireEvent.click(screen.getByRole('button', { name: 'Actualizar cotizaciones' }));
    expect(symbolsCalled()).toEqual(['AAPL', 'AAPL']);
  });

  it('baja durante la consulta: la respuesta tardía se descarta y la alta guarda solo preferencias', async () => {
    save([{ symbol: 'AAPL', category: 'TECH' }, { symbol: 'MSFT', category: 'TECH' }]);
    view();
    fireEvent.click(screen.getByLabelText('Eliminar MSFT de la watchlist'));
    await settle(1, ok('MSFT', 400));
    expect(screen.queryByTestId('watchlist-card-MSFT')).toBeNull();
    fireEvent.change(screen.getByLabelText('Añadir ticker'), { target: { value: 'pltr' } });
    fireEvent.submit(screen.getByLabelText('Añadir ticker').closest('form')!);
    expect(symbolsCalled()).toEqual(['AAPL', 'MSFT', 'PLTR']);
    const saved = JSON.parse(localStorage.getItem(WATCHLIST_STORAGE_KEY)!);
    expect(saved).toEqual([{ symbol: 'PLTR', name: 'PLTR', category: 'CUSTOM' }, { symbol: 'AAPL', name: 'AAPL', category: 'TECH' }]);
    await settle(2, ok('PLTR', 25));
    expect(localStorage.getItem(WATCHLIST_STORAGE_KEY)).not.toMatch(/25|price|spot|source/i);
  });

  it('alta en símbolo ya en la lista no duplica; símbolo inválido avisa', () => {
    save([{ symbol: 'AAPL' }]);
    view();
    fireEvent.change(screen.getByLabelText('Añadir ticker'), { target: { value: 'aapl' } });
    fireEvent.submit(screen.getByLabelText('Añadir ticker').closest('form')!);
    expect(screen.getAllByTestId(/^watchlist-card-/)).toHaveLength(1);
    fireEvent.change(screen.getByLabelText('Añadir ticker'), { target: { value: '$$' } });
    fireEvent.submit(screen.getByLabelText('Añadir ticker').closest('form')!);
    expect(screen.getByRole('alert').textContent).toMatch(/símbolo válido/);
    expect(symbolsCalled()).toEqual(['AAPL']);
  });

  it('error de cuota al guardar: aviso visible y la lista sigue en la sesión', () => {
    save([{ symbol: 'AAPL' }]);
    view();
    vi.spyOn(Storage.prototype, 'setItem').mockImplementation(() => { throw new DOMException('QuotaExceededError', 'QuotaExceededError'); });
    fireEvent.change(screen.getByLabelText('Añadir ticker'), { target: { value: 'PLTR' } });
    fireEvent.submit(screen.getByLabelText('Añadir ticker').closest('form')!);
    expect(card('PLTR')).toBeTruthy();
    expect(screen.getByText(/No se pudo guardar la lista: QuotaExceededError/)).toBeTruthy();
  });

  it('cambio de almacén: precios anteriores invalidados, respuestas del almacén anterior descartadas y nueva consulta', async () => {
    save([{ symbol: 'AAPL' }]);
    view();
    await settle(0, ok('AAPL', 200));
    expect(priceOf('AAPL')).toBe('$200.00');
    fireEvent.click(screen.getByRole('button', { name: 'Actualizar cotizaciones' }));
    act(() => h.store.set({ datastore: 'LOCAL_SQLITE' }));
    expect(priceOf('AAPL')).toBe('Consultando…');
    await settle(1, ok('AAPL', 999)); // del almacén anterior
    expect(priceOf('AAPL')).toBe('Consultando…');
    expect(symbolsCalled()).toEqual(['AAPL', 'AAPL', 'AAPL']);
    await settle(2, ok('AAPL', 210));
    expect(priceOf('AAPL')).toBe('$210.00');
  });

  it('desmontaje: respuestas tardías no actualizan nada ni abren nuevas consultas', async () => {
    const err = vi.spyOn(console, 'error');
    const r = view();
    r.unmount();
    await settle(0, ok('SPY', 500));
    await settle(1, ok('QQQ', 400));
    expect(h.store.calls).toHaveLength(2);
    expect(err).not.toHaveBeenCalled();
  });

  it('error rechazado por la promesa: «No disponible» con error de consulta', async () => {
    save([{ symbol: 'AAPL' }]);
    view();
    await act(async () => { h.store.calls[0]!.reject(new Error('Failed to fetch')); await Promise.resolve(); await Promise.resolve(); });
    expect(screen.getByTestId('watchlist-cause-AAPL').textContent).toBe('Error de consulta: Failed to fetch');
  });
});

describe('Cuota del proveedor: retryAt (WLQ-04)', () => {
  it.each([
    ['con proveedor identificado', 'ALPACA', /cuota de ALPACA/],
    ['sin proveedor identificado', undefined, /proveedor \(no identificado en la respuesta\)/],
  ])('%s: ninguna consulta antes del límite; luego no reintenta sola', async (_n, provider, text) => {
    vi.useFakeTimers({ shouldAdvanceTime: false, toFake: ['setTimeout', 'clearTimeout', 'Date'] });
    vi.setSystemTime(new Date('2026-11-24T12:00:00.000Z'));
    save([{ symbol: 'AAPL' }, { symbol: 'MSFT' }, { symbol: 'NVDA' }]);
    view();
    const retryAt = '2026-11-24T12:05:00.000Z';
    await settle(0, { success: false, error: 'Límite de solicitudes', reasonCode: 'RATE_LIMITED', retryAt, ...(provider ? { provider } : {}) });
    expect(screen.getByTestId('watchlist-quota-pause').textContent).toMatch(text);
    expect(priceOf('NVDA')).toBe('En pausa'); // la que esperaba en cola no se pidió
    await settle(1, ok('MSFT', 400)); // la que ya estaba en vuelo sí se acepta
    expect(priceOf('MSFT')).toBe('$400.00');
    expect(symbolsCalled()).toEqual(['AAPL', 'MSFT']);
    const refresh = screen.getByRole('button', { name: 'Actualizar cotizaciones' }) as HTMLButtonElement;
    expect(refresh.disabled).toBe(true);
    fireEvent.change(screen.getByLabelText('Añadir ticker'), { target: { value: 'PLTR' } });
    fireEvent.submit(screen.getByLabelText('Añadir ticker').closest('form')!);
    expect(priceOf('PLTR')).toBe('En pausa');
    await act(async () => { vi.advanceTimersByTime(4 * 60_000); });
    expect(symbolsCalled()).toEqual(['AAPL', 'MSFT']);
    await act(async () => { vi.advanceTimersByTime(61_000); });
    expect(screen.queryByTestId('watchlist-quota-pause')).toBeNull();
    expect(refresh.disabled).toBe(false);
    expect(symbolsCalled()).toEqual(['AAPL', 'MSFT']); // sin reintento automático
    await act(async () => { vi.advanceTimersByTime(30 * 60_000); });
    expect(symbolsCalled()).toEqual(['AAPL', 'MSFT']);
    fireEvent.click(refresh);
    expect(symbolsCalled()).toEqual(['AAPL', 'MSFT', 'PLTR', 'AAPL']);
  });

  it('retryAt pasado o inválido no pausa', async () => {
    save([{ symbol: 'AAPL' }]);
    view();
    await settle(0, { success: false, error: 'x', reasonCode: 'RATE_LIMITED', retryAt: 'no-es-fecha' });
    expect(screen.queryByTestId('watchlist-quota-pause')).toBeNull();
  });
});

describe('Continuidad (WLQ-05)', () => {
  it('filtros, selección, Opciones y Simular conservan destino y símbolo, sin transferir precio', async () => {
    const onChain = vi.fn(); const onAnalysis = vi.fn();
    view({ onNavigateToChain: onChain, onNavigateToAnalysis: onAnalysis });
    fireEvent.click(screen.getByRole('button', { name: 'Semiconductores' }));
    expect(screen.getAllByTestId(/^watchlist-card-/).map((c) => c.dataset.testid)).toEqual(['watchlist-card-NVDA', 'watchlist-card-AMD']);
    fireEvent.click(card('NVDA'));
    expect(screen.getByTestId('tv-chart').textContent).toBe('NVDA');
    expect(h.store.state.selectedSymbol).toBe('NVDA');
    fireEvent.click(within(card('AMD')).getByRole('button', { name: 'Opciones' }));
    expect(onChain).toHaveBeenCalledWith('AMD');
    expect(h.store.state.selectedSymbol).toBe('AMD');
    fireEvent.click(within(card('NVDA')).getByRole('button', { name: 'Simular' }));
    expect(onAnalysis).toHaveBeenCalledWith('NVDA');
    expect(onChain.mock.calls[0]).toHaveLength(1);
    expect(onAnalysis.mock.calls[0]).toHaveLength(1);
    fireEvent.click(screen.getByRole('button', { name: 'Todos' }));
    expect(screen.getAllByTestId(/^watchlist-card-/)).toHaveLength(8);
  });
});
