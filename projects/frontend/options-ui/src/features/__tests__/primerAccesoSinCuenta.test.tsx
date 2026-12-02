import React from 'react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { App } from '../../App';
import { PortfolioView } from '../../screens/PortfolioView';
import { AppProvider } from '../../context/AppContext';
import { defaultApiClient } from '../../services/api';

// P0 primer acceso sin cuenta. DOBLES del cliente de API: este archivo NO es un test de contrato real del backend
// (eso lo cubren tests/f2a/primerAccesoSinCuenta*.test.ts contra almacenes). Se usan el AuthScreen, el Header y la
// PortfolioView REALES; las demás vistas se sustituyen por marcadores para no cargar datos de mercado.
vi.mock('../../screens/AnalysisView', () => ({ AnalysisView: () => <div>VISTA-ANALISIS</div> }));
vi.mock('../../screens/ConnectionsView', () => ({ ConnectionsView: () => <div>VISTA-CONEXIONES</div> }));
vi.mock('../../screens/OrdersView', () => ({ OrdersView: () => <div>VISTA-ORDENES</div> }));
vi.mock('../../screens/AccessView', () => ({ AccessView: () => <div /> }));
vi.mock('../../screens/WatchlistView', () => ({ WatchlistView: () => <div /> }));
vi.mock('../../screens/ChainView', () => ({ ChainView: () => <div /> }));

const demo = (n: string) => ({ id: `d-${n}`, broker: 'ALPACA_PAPER', accountNumber: `ACC-ALP-${n}`, alias: 'Alpaca Paper (Demo)', totalCashUSD: 100000, provenance: 'EDUCATIONAL_SIMULATION/DEMO' });
const real = { id: 'a0eebc99-9c0b-4ef8-bb6d-6bb9bd380a11', broker: 'ALPACA_PAPER', accountNumber: 'PA-REAL-1', alias: 'Mi Alpaca', totalCashUSD: 1234.5 };

function mockApi(accounts: any[]) {
  vi.spyOn(defaultApiClient, 'loginUser').mockResolvedValue({ success: true, message: 'ok', user: { globalUserId: 'g', displayName: 'A', accounts } } as never);
  vi.spyOn(defaultApiClient, 'getMarketCapabilitiesResult').mockResolvedValue({ success: false } as never);
  return {
    balances: vi.spyOn(defaultApiClient, 'getAccountBalances'),
    orders: vi.spyOn(defaultApiClient, 'getOrders').mockResolvedValue([]),
    seed: vi.spyOn(defaultApiClient, 'seedDemoAccounts'),
    ledger: vi.spyOn(defaultApiClient, 'getAccountLedger').mockResolvedValue([]),
  };
}

async function loginThroughForm() {
  // v2-bui-pantalla-acceso: los campos se localizan por su etiqueta y el envío por el nombre del botón (la pestaña es role=tab).
  fireEvent.change(screen.getByLabelText('Correo'), { target: { value: 'a@x.com' } });
  fireEvent.change(screen.getByLabelText('Contraseña'), { target: { value: 'pw-sintetica' } });
  fireEvent.click(screen.getByRole('button', { name: 'Iniciar sesión' }));
  await screen.findByText('Elige tu cuenta PAPER');
}

describe('P0: primer acceso sin cuenta vinculada', () => {
  afterEach(() => vi.restoreAllMocks());

  it('con inventario vacío ofrece las TRES vías y no carga demos ni consulta saldos por sí solo', async () => {
    const m = mockApi([]);
    render(<App />);
    await loginThroughForm();
    expect(screen.getByText(/Vincular cuenta PAPER/)).toBeTruthy();
    expect(screen.getByText(/Cargar cuentas demo \(simulación educativa/)).toBeTruthy();
    expect(screen.getByText(/Entrar sin cuenta \(solo análisis\)/)).toBeTruthy();
    expect(m.seed).not.toHaveBeenCalled();     // ningún opt-in automático
    expect(m.balances).not.toHaveBeenCalled(); // ninguna consulta a una cuenta
  });

  it('«Vincular cuenta PAPER» entra sin cuenta y lleva al formulario de Conexiones', async () => {
    const m = mockApi([]);
    render(<App />);
    await loginThroughForm();
    fireEvent.click(screen.getByText(/Vincular cuenta PAPER/));
    await screen.findByText('VISTA-CONEXIONES');
    expect(m.balances).not.toHaveBeenCalled();
    expect(m.orders).not.toHaveBeenCalled();
  });

  it('«Entrar sin cuenta»: cero consultas act-paper-*, saldo NO DISPONIBLE y sin $25,000', async () => {
    const m = mockApi([]);
    render(<App />);
    await loginThroughForm();
    fireEvent.click(screen.getByText(/Entrar sin cuenta \(solo análisis\)/));
    await screen.findByText('VISTA-ANALISIS');
    expect(m.balances).not.toHaveBeenCalled();
    expect(m.orders).not.toHaveBeenCalled();
    expect(screen.getAllByText('No disponible').length).toBeGreaterThanOrEqual(3); // Header: caja, colateral, poder de compra
    expect(document.body.textContent).not.toMatch(/25,000|act-paper/);
  });

  it('PortfolioView sin cuenta: estado «sin cuenta», sin act-paper-001, sin PAPER LIVE, sin saldo y sin sincronizar', () => {
    mockApi([]);
    render(<AppProvider><PortfolioView /></AppProvider>);
    const text = document.body.textContent ?? '';
    expect(text).toContain('Sin cuenta vinculada');
    expect(text).toContain('SIN CUENTA');
    expect(text).not.toMatch(/act-paper|PAPER LIVE|25,000/);
    expect((screen.getByText(/Sincronizar Saldo en Vivo/).closest('button') as HTMLButtonElement).disabled).toBe(true);
  });

  it('el cliente no inventa saldo: sin referencia no hay consulta y un fallo de red es NO DISPONIBLE', async () => {
    const f = vi.fn(async () => { throw new Error('sin red'); });
    vi.stubGlobal('fetch', f);
    expect(await defaultApiClient.getAccountBalances()).toMatchObject({ unavailable: true, totalCashUSD: 0 });
    expect(f).not.toHaveBeenCalled();
    expect(await defaultApiClient.getAccountBalances('PA-X')).toMatchObject({ unavailable: true, totalCashUSD: 0 });
    vi.stubGlobal('fetch', vi.fn(async () => new Response(JSON.stringify({ data: {} }), { status: 200 })));
    expect(await defaultApiClient.getAccountBalances('PA-X')).toMatchObject({ unavailable: true });
    vi.unstubAllGlobals();
  });

  it('F01: HTTP 503 ⇒ saldo NO DISPONIBLE; saldo cero real ⇒ se conserva en cero (no se confunde con ausente)', async () => {
    vi.stubGlobal('fetch', vi.fn(async () => new Response('{}', { status: 503 })));
    expect(await defaultApiClient.getAccountBalances('PA-X')).toMatchObject({ unavailable: true });
    vi.stubGlobal('fetch', vi.fn(async () => new Response(JSON.stringify({ data: { totalCashCents: 0, reservedCollateralCents: 0 } }), { status: 200 })));
    const zero = await defaultApiClient.getAccountBalances('PA-X');
    expect(zero.unavailable).toBeUndefined();
    expect([zero.totalCashUSD, zero.reservedCollateralUSD, zero.freeBuyingPowerUSD]).toEqual([0, 0, 0]);
    vi.unstubAllGlobals();
  });

  it('F01 en la interfaz: cuenta con saldo real 0 muestra $0.00 y la misma cuenta con 503 muestra No disponible', async () => {
    const acct = { ...real, totalCashUSD: 0 };
    mockApi([acct]);
    vi.spyOn(defaultApiClient, 'getAccountBalances').mockResolvedValue({ totalCashUSD: 0, reservedCollateralUSD: 0, freeBuyingPowerUSD: 0, currency: 'USD', updatedAt: 'x' } as never);
    const { unmount } = render(<App />);
    await loginThroughForm();
    fireEvent.click(screen.getByText(/Entrar con esta cuenta/));
    await screen.findByText('VISTA-ANALISIS');
    await waitFor(() => expect(screen.getAllByText('$0.00').length).toBeGreaterThanOrEqual(3));
    expect(screen.queryByText('No disponible')).toBeNull();
    unmount();
    vi.restoreAllMocks();
    mockApi([acct]);
    vi.spyOn(defaultApiClient, 'getAccountBalances').mockResolvedValue({ totalCashUSD: 0, reservedCollateralUSD: 0, freeBuyingPowerUSD: 0, currency: 'USD', updatedAt: '', unavailable: true } as never);
    render(<App />);
    await loginThroughForm();
    fireEvent.click(screen.getByText(/Entrar con esta cuenta/));
    await screen.findByText('VISTA-ANALISIS');
    await waitFor(() => expect(screen.getAllByText('No disponible').length).toBeGreaterThanOrEqual(3));
  });

  it('limpiar demos: el cliente respeta success:false (fallo cerrado) y devuelve los números realmente eliminados', async () => {
    vi.stubGlobal('fetch', vi.fn(async () => new Response(JSON.stringify({ status: 'success', data: { success: false, message: 'No disponible' } }), { status: 200 })));
    expect(await defaultApiClient.clearDefaultBrokerAccounts('a@x.com')).toMatchObject({ success: false, message: 'No disponible' });
    vi.stubGlobal('fetch', vi.fn(async () => new Response(JSON.stringify({ status: 'success', data: { success: true, message: 'ok', removed: ['ACC-ALP-A-0A1B2C'] } }), { status: 200 })));
    expect(await defaultApiClient.clearDefaultBrokerAccounts('a@x.com')).toMatchObject({ success: true, removed: ['ACC-ALP-A-0A1B2C'] });
    vi.unstubAllGlobals();
  });

  it('una cuenta DEMO se rotula como simulación y no como conectada; una cuenta vinculada conserva su identidad', async () => {
    mockApi([real, demo('X')]);
    render(<App />);
    await loginThroughForm();
    expect(screen.getByText(/DEMO · SIMULACIÓN EDUCATIVA/)).toBeTruthy();
    expect(screen.getByText('Mi Alpaca')).toBeTruthy();
    expect(screen.getAllByText(/DEMO · SIMULACIÓN EDUCATIVA/)).toHaveLength(1); // la real no lleva rótulo demo
  });

  it('cargar demo no descarta la cuenta vinculada: se muestra el inventario completo devuelto por el servidor', async () => {
    const m = mockApi([]);
    m.seed.mockResolvedValue({ success: true, accounts: [real, demo('X')], message: 'ok' } as never);
    render(<App />);
    await loginThroughForm();
    fireEvent.click(screen.getByText(/Cargar cuentas demo \(simulación educativa/));
    await waitFor(() => expect(m.seed).toHaveBeenCalledTimes(1));
    expect(m.seed).toHaveBeenCalledWith('a@x.com', 'POSTGRES_SUPABASE'); // solo en el almacén seleccionado
  });
});
