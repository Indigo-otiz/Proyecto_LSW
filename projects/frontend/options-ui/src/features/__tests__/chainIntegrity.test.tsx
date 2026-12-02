// R2 · v2-cadena-integridad-cotizacion (CHAIN-I01…I04, FMQ-04) en la vista Cadena. El cliente de API es un doble con
// respuestas diferidas: se controla el orden de llegada para probar respuestas tardías y cambios de contexto.
import React from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act, cleanup, fireEvent, render, screen, within } from '@testing-library/react';
import type { ChainStrikeRow, OptionQuote } from '../../types';

vi.mock('../../components/TradingViewChart', () => ({ TradingViewChart: () => <div data-testid="tv-chart" /> }));

type Pending<T> = { args: unknown[]; resolve: (v: T) => void };
const h = vi.hoisted(() => {
  const listeners = new Set<() => void>();
  const store = {
    state: { selectedSymbol: 'AAPL', chainProvider: 'ALPACA', datastore: 'POSTGRES_SUPABASE' } as Record<string, string>,
    spot: [] as Array<{ args: unknown[]; resolve: (v: unknown) => void }>,
    chain: [] as Array<{ args: unknown[]; resolve: (v: unknown) => void }>,
    set(patch: Record<string, string>) { store.state = { ...store.state, ...patch }; listeners.forEach((l) => l()); },
    subscribe(l: () => void) { listeners.add(l); return () => listeners.delete(l); },
  };
  return { store };
});
vi.mock('../../context/AppContext', async () => {
  const React = await import('react');
  const api = {
    getSpotQuote: (...args: unknown[]) => new Promise((resolve) => h.store.spot.push({ args, resolve })),
    getChainData: (...args: unknown[]) => new Promise((resolve) => h.store.chain.push({ args, resolve })),
  };
  return {
    useApp: () => {
      const s = React.useSyncExternalStore(h.store.subscribe, () => h.store.state);
      return { ...s, api, setSelectedSymbol: (v: string) => h.store.set({ selectedSymbol: v }), setChainProvider: (v: string) => h.store.set({ chainProvider: v }) };
    },
  };
});

import { ChainView } from '../../screens/ChainView';

const quote = (sym: string, strike: number, type: 'CALL' | 'PUT', expiration = '2026-12-18'): OptionQuote => ({
  symbol: `${sym}261218${type[0]}${strike}`, underlying: sym, strike, expiration, optionType: type, bid: 1.4, ask: 1.6, mid: 1.5, iv: 0.3, delta: type === 'CALL' ? 0.4 : -0.3, openInterest: null, volume: null,
});
const rows = (sym: string, strikes: number[], expiration?: string): ChainStrikeRow[] => strikes.map((k) => ({ strike: k, call: quote(sym, k, 'CALL', expiration), put: quote(sym, k, 'PUT', expiration) }));
const spotOk = (sym: string, price: number) => ({ success: true, data: { symbol: sym, spotPriceUSD: price, bidUSD: null, askUSD: null, source: 'ALPACA_LIVE_FEED', provider: 'ALPACA', timestamp: '2026-11-20T15:00:00.000Z', observedAt: '2026-11-20T15:00:00.000Z', capturedAt: '2026-11-20T15:00:02.000Z' } });
const chainOk = (sym: string, strikes: number[], extra: Record<string, unknown> = {}) => ({ success: true, rows: rows(sym, strikes), source: 'ALPACA_LIVE_FEED', provider: 'ALPACA', unpaired: [], coverage: { status: 'COMPLETE', pagesFetched: 1, maxPages: 5, pageSize: 100, contractsReceived: strikes.length * 2, withoutQuote: 0, withoutGreeks: 0, unpaired: 0 }, expirations: ['2026-12-18', '2027-01-15'], expirationsSource: 'PROVIDER_PUBLISHED', ...extra });

const settle = async (list: Array<{ resolve: (v: unknown) => void }>, i: number, value: unknown) => { await act(async () => { list[i]!.resolve(value); await Promise.resolve(); }); };
const price = () => screen.getByTestId('chain-spot-price').textContent;
const evalButtons = () => screen.getAllByRole('button', { name: 'Evaluar' }) as HTMLButtonElement[];

beforeEach(() => {
  h.store.state = { selectedSymbol: 'AAPL', chainProvider: 'ALPACA', datastore: 'POSTGRES_SUPABASE' };
  h.store.spot.length = 0; h.store.chain.length = 0;
});
afterEach(() => { cleanup(); vi.restoreAllMocks(); });

describe('Sin datos ficticios (FMQ-01, FMQ-04)', () => {
  it('mientras carga no hay precio inicial ni variación inventada; con spot válido se muestra con procedencia', async () => {
    const onEval = vi.fn();
    render(<ChainView onSelectOptionForEvaluation={onEval} />);
    expect(price()).toBe('Consultando…');
    expect(document.body.textContent).not.toMatch(/224\.23|\+1\.42%/);
    expect(screen.getByTestId('chain-spot-change').textContent).toBe('Variación diaria: no disponible');
    expect(h.store.chain[0]!.args[1]).toBeUndefined(); // la cadena no recibe un spot inventado
    await settle(h.store.spot, 0, spotOk('AAPL', 220));
    await settle(h.store.chain, 0, chainOk('AAPL', [215, 220]));
    expect(price()).toBe('$220.00');
    expect(screen.getByTestId('chain-provenance').textContent).toMatch(/Spot:.*ALPACA_LIVE_FEED.*proveedor ALPACA.*observado 2026-11-20T15:00:00.000Z/);
    expect(screen.getByTestId('chain-provenance').textContent).toMatch(/Cadena:.*cobertura COMPLETE/);
    fireEvent.click(evalButtons()[0]!);
    expect(onEval).toHaveBeenCalledWith(expect.objectContaining({ strike: 215 }), 220);
  });
});

describe('Disponibilidad independiente (CHAIN-I02, CHAIN-I04)', () => {
  it('spot falla y la cadena llega: contratos visibles, sin ATM, acciones desactivadas con causa y sin callbacks', async () => {
    const onEval = vi.fn(); const onOrder = vi.fn();
    render(<ChainView onSelectOptionForEvaluation={onEval} onSelectOptionForOrder={onOrder} />);
    await settle(h.store.spot, 0, { success: false, error: 'Cotización no verificable: la respuesta no declara su fuente', localRejection: 'la respuesta no declara su fuente' });
    await settle(h.store.chain, 0, chainOk('AAPL', [220]));
    expect(price()).toBe('No disponible');
    expect(screen.getByTestId('chain-spot-unavailable').textContent).toMatch(/no declara su fuente/);
    expect(screen.queryByText('ATM')).toBeNull();
    for (const b of [...evalButtons(), ...screen.getAllByRole('button', { name: /Operar/ })]) {
      expect((b as HTMLButtonElement).disabled).toBe(true);
      expect(b.getAttribute('aria-describedby')).toBe('chain-actions-note');
      fireEvent.click(b);
    }
    expect(screen.getByTestId('chain-actions-blocked').textContent).toMatch(/precio spot verificable/);
    expect(onEval).not.toHaveBeenCalled();
    expect(onOrder).not.toHaveBeenCalled();
  });
  it('spot válido y cadena con cuota agotada: el spot conserva su procedencia y la cadena su causa y retryAt, sin reintento', async () => {
    render(<ChainView />);
    await settle(h.store.spot, 0, spotOk('AAPL', 220));
    await settle(h.store.chain, 0, { success: false, rows: [], source: '', error: 'ALPACA bloqueado por cuota', reasonCode: 'PROVIDER_QUOTA_EXHAUSTED', provider: 'ALPACA', retryAt: '2026-11-20T16:00:00.000Z' });
    expect(price()).toBe('$220.00');
    const alert = screen.getByRole('alert');
    expect(alert.textContent).toMatch(/ALPACA bloqueado por cuota.*PROVIDER_QUOTA_EXHAUSTED.*2026-11-20T16:00:00.000Z/s);
    expect(h.store.chain).toHaveLength(1);
  });
  it('cadena vacía es un resultado, no un fallo, y su cobertura incompleta se explica', async () => {
    render(<ChainView />);
    await settle(h.store.spot, 0, spotOk('AAPL', 220));
    await settle(h.store.chain, 0, chainOk('AAPL', [], { coverage: { status: 'INCOMPLETE', reason: 'PAGE_LIMIT_REACHED', pagesFetched: 5, maxPages: 5, pageSize: 100, contractsReceived: 0, withoutQuote: 0, withoutGreeks: 0, unpaired: 0 } }));
    expect(screen.getByTestId('chain-empty').textContent).toMatch(/no devolvió contratos.*Cobertura incompleta \(PAGE_LIMIT_REACHED\)/);
    expect(screen.queryByRole('alert')).toBeNull();
  });
  it('contratos descartados y sin pata opuesta se indican sin crear filas', async () => {
    render(<ChainView />);
    await settle(h.store.spot, 0, spotOk('AAPL', 220));
    await settle(h.store.chain, 0, chainOk('AAPL', [220], { rejectedContracts: 3, unpaired: [quote('AAPL', 225, 'PUT')] }));
    expect(screen.getByTestId('chain-partial').textContent).toMatch(/3 contratos recibidos se descartaron.*1 contratos sin pata opuesta/);
    expect(evalButtons()).toHaveLength(2);
  });
});

describe('Contexto aislado (CHAIN-I01)', () => {
  it('cambio rápido de símbolo con respuestas invertidas: solo el contexto vigente se presenta y se entrega', async () => {
    const onEval = vi.fn();
    render(<ChainView onSelectOptionForEvaluation={onEval} />);
    act(() => h.store.set({ selectedSymbol: 'MSFT' }));
    expect(h.store.spot.map((p) => p.args[0])).toEqual(['AAPL', 'MSFT']);
    await settle(h.store.spot, 1, spotOk('MSFT', 410));
    await settle(h.store.chain, 1, chainOk('MSFT', [410]));
    await settle(h.store.spot, 0, spotOk('AAPL', 220)); // A llega después de B
    await settle(h.store.chain, 0, chainOk('AAPL', [220]));
    expect(price()).toBe('$410.00');
    expect(screen.getAllByText('$410.00').length).toBeGreaterThan(0);
    expect(screen.queryByText('$220.00')).toBeNull();
    fireEvent.click(evalButtons()[0]!);
    expect(onEval).toHaveBeenCalledWith(expect.objectContaining({ underlying: 'MSFT' }), 410);
  });
  it.each([['proveedor', { chainProvider: 'YAHOO_FINANCE' }], ['almacén', { datastore: 'MONGODB' }]])(
    'mismo símbolo y otro %s: los datos anteriores desaparecen al instante y no se reutilizan', async (_n, patch) => {
      render(<ChainView />);
      await settle(h.store.spot, 0, spotOk('AAPL', 220));
      await settle(h.store.chain, 0, chainOk('AAPL', [220]));
      expect(price()).toBe('$220.00');
      act(() => h.store.set(patch));
      expect(price()).toBe('Consultando…');
      expect(screen.queryAllByRole('button', { name: 'Evaluar' })).toHaveLength(0);
      expect(h.store.spot).toHaveLength(2);
    });
  it('cambio de vencimiento: la tabla anterior no se reutiliza y el calendario de la misma consulta se conserva', async () => {
    render(<ChainView />);
    await settle(h.store.spot, 0, spotOk('AAPL', 220));
    await settle(h.store.chain, 0, chainOk('AAPL', [220]));
    fireEvent.change(screen.getByLabelText('Vencimiento'), { target: { value: '2027-01-15' } });
    expect(h.store.chain[1]!.args[3]).toBe('2027-01-15');
    expect(screen.queryAllByRole('button', { name: 'Evaluar' })).toHaveLength(0);
    expect(within(screen.getByLabelText('Vencimiento')).getAllByRole('option').map((o) => o.getAttribute('value'))).toEqual(['', '2026-12-18', '2027-01-15']);
  });
  it('cambiar de símbolo descarta calendario y vencimiento elegido sin consultar el nuevo símbolo con la fecha anterior', async () => {
    render(<ChainView />);
    await settle(h.store.spot, 0, spotOk('AAPL', 220));
    await settle(h.store.chain, 0, chainOk('AAPL', [220]));
    fireEvent.change(screen.getByLabelText('Vencimiento'), { target: { value: '2027-01-15' } });
    act(() => h.store.set({ selectedSymbol: 'TSLA' }));
    const tslaCalls = h.store.chain.filter((c) => c.args[0] === 'TSLA');
    expect(tslaCalls.map((c) => c.args[3])).toEqual([undefined]);
    expect(within(screen.getByLabelText('Vencimiento')).getAllByRole('option')).toHaveLength(1); // solo «Más cercano disponible»
  });
  it('un calendario educativo no se ofrece como vencimientos: solo fechas observadas en la cadena', async () => {
    render(<ChainView />);
    await settle(h.store.spot, 0, spotOk('AAPL', 220));
    await settle(h.store.chain, 0, chainOk('AAPL', [220], { expirations: ['2026-12-25', '2027-02-19'], expirationsSource: 'EDUCATIONAL_MODEL' }));
    expect(within(screen.getByLabelText('Vencimiento')).getAllByRole('option').map((o) => o.getAttribute('value'))).toEqual(['', '2026-12-18']);
  });
  it('al desmontar, las respuestas pendientes no actualizan nada ni producen errores', async () => {
    const error = vi.spyOn(console, 'error').mockImplementation(() => {});
    const view = render(<ChainView />);
    view.unmount();
    await settle(h.store.spot, 0, spotOk('AAPL', 220));
    await settle(h.store.chain, 0, chainOk('AAPL', [220]));
    expect(error).not.toHaveBeenCalled();
  });
  it('cargar y cambiar de contexto no escribe datos de mercado en almacenamiento persistente', async () => {
    const setItem = vi.spyOn(Storage.prototype, 'setItem');
    render(<ChainView />);
    await settle(h.store.spot, 0, spotOk('AAPL', 220));
    await settle(h.store.chain, 0, chainOk('AAPL', [220]));
    act(() => h.store.set({ selectedSymbol: 'MSFT' }));
    expect(setItem).not.toHaveBeenCalled();
  });
});
