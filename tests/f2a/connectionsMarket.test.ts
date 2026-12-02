// @vitest-environment jsdom
import React, { createElement as h } from 'react';
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { AppProvider, useApp } from '../../projects/frontend/options-ui/src/context/AppContext.js';
import { ConnectionsView } from '../../projects/frontend/options-ui/src/screens/ConnectionsView.js';
import { defaultApiClient } from '../../projects/frontend/options-ui/src/services/api.js';

const accounts = [
  { id: 'test-alpaca', broker: 'ALPACA_PAPER', accountNumber: 'SYNTHETIC-A', alias: 'Test Alpaca', environment: 'PAPER', totalCashUSD: 100, credentials: { apiKey: 'PRIVATE_TEST_A', secretKey: 'PRIVATE_TEST_SECRET_A' } },
  { id: 'test-webull', broker: 'WEBULL_PAPER', accountNumber: 'SYNTHETIC-W', alias: 'Test Webull', environment: 'PAPER', totalCashUSD: 200, credentials: { apiKey: 'PRIVATE_TEST_W', secretKey: 'PRIVATE_TEST_SECRET_W' } },
];
const reply = (data: unknown) => new Response(JSON.stringify({ status: 'success', data }), { status: 200 });
let mode: 'data' | 'empty' | 'capabilities' | 'providers' | 'network' | 'save';
let holdPostgres: boolean;
let pending: Array<() => void>;
let calls: Array<{ url: string; headers: Record<string, string>; method?: string; body?: unknown }>;

function SessionControls() {
  const app = useApp();
  return h('div', null,
    h('button', { onClick: () => { void app.login('test@example.invalid', 'synthetic-password', 'MONGODB', 'ALPACA_PAPER'); } }, 'Test login Mongo'),
    h('button', { onClick: () => app.setBroker('WEBULL_PAPER') }, 'Test switch Webull'),
    h('span', { 'data-testid': 'market-context' }, `${app.datastore}|${app.broker}|${app.quoteProvider}|${app.chainProvider}`),
  );
}
function mount(authenticated = false) {
  return render(h(AppProvider, { initialAuthenticated: authenticated }, h(React.Fragment, null, h(SessionControls), h(ConnectionsView))));
}

beforeEach(() => {
  localStorage.clear();
  sessionStorage.clear();
  defaultApiClient.setDatastore('POSTGRES_SUPABASE');
  defaultApiClient.setBroker('ALPACA_PAPER');
  defaultApiClient.setActiveCredentials('', '');
  defaultApiClient.setAccessToken('');
  mode = 'data'; holdPostgres = false; pending = []; calls = [];
  vi.stubGlobal('fetch', vi.fn(async (input: string, init?: RequestInit) => {
    const url = String(input), headers = (init?.headers ?? {}) as Record<string, string>;
    calls.push({ url, headers: { ...headers }, ...(init?.method ? { method: init.method } : {}), ...(init?.body ? { body: JSON.parse(String(init.body)) } : {}) });
    if (url.includes('/market/')) {
      if (mode === 'network') throw new Error('Synthetic network failure');
      if (url.endsWith('/capabilities/active')) return mode === 'save'
        ? new Response(JSON.stringify({ error: { message: 'Synthetic save rejected' } }), { status: 503 })
        : reply({ success: true });
      if (url.includes('/market/providers/') && url.endsWith('/credentials')) {
        return reply({ success: true, message: 'Credenciales guardadas en BD' });
      }
      const capability = url.endsWith('/capabilities');
      if (mode === (capability ? 'capabilities' : 'providers')) return new Response(JSON.stringify({ error: { message: 'Synthetic store unavailable' } }), { status: 503 });
      const mongo = headers['X-Datastore-Mode'] === 'MONGODB';
      const code = mongo ? 'YAHOO_FINANCE' : 'ALPACA';
      const data = mode === 'empty' ? [] : capability ? [
        { capability: 'QUOTE', categoryName: 'Test quote', activeProviderCode: code, supportedProviders: [{ code: 'ALPACA', displayName: 'Test Alpaca feed' }, { code: 'YAHOO_FINANCE', displayName: 'Test Yahoo feed' }] },
        { capability: 'OPTION_CHAIN', categoryName: 'Test chain', activeProviderCode: 'ALPACA', supportedProviders: [{ code: 'ALPACA', displayName: 'Test chain feed' }] },
      ] : [{ code, displayName: mongo ? 'Proveedor Mongo test' : 'Proveedor Postgres test', enabled: true, capabilities: ['QUOTE'], adapterKey: 'test-only' }];
      if (holdPostgres && !mongo) await new Promise<void>((resolve) => pending.push(resolve));
      return reply(data);
    }
    if (url.endsWith('/auth/login')) return reply({ user: { globalUserId: 'test-user', displayName: 'Test user', accounts } });
    if (url.includes('/accounts/') && url.endsWith('/cash')) return reply({ totalCashCents: 10000, reservedCollateralCents: 0, availableFreeCashCents: 10000 });
    if (url.includes('/orders')) return reply([]);
    throw new Error(`Unexpected test request: ${url}`);
  }));
});
afterEach(() => { cleanup(); vi.unstubAllGlobals(); vi.restoreAllMocks(); });

describe('DCC-06/08 — Conexiones y sesión reales con HTTP simulado', () => {
  it('muestra carga y luego los datos observados', async () => {
    holdPostgres = true;
    mount();
    expect(screen.getByRole('status').textContent).toContain('Cargando configuración');
    await act(async () => { pending.forEach((resolve) => resolve()); });
    expect(await screen.findByText('Proveedor Postgres test')).toBeDefined();
    expect(screen.queryByRole('status')).toBeNull();
  });

  it('distingue una respuesta vacía de un error de conexión', async () => {
    mode = 'empty';
    mount();
    expect(await screen.findByText('No hay proveedores ni capacidades configurados en esta base.')).toBeDefined();
    expect(screen.queryByRole('alert')).toBeNull();
  });

  it.each(['capabilities', 'providers', 'network'] as const)('muestra error de %s sin presentar la lectura como éxito vacío', async (failure) => {
    mode = failure;
    mount();
    expect((await screen.findByRole('alert')).textContent).toContain('No se pudo cargar la configuración');
    expect(screen.queryByText('No hay proveedores ni capacidades configurados en esta base.')).toBeNull();
  });

  it('la sonda solo acredita configuración, sin HTTP/latencia de brokers fabricados', async () => {
    mount();
    await screen.findByText('Proveedor Postgres test');
    fireEvent.click(screen.getByRole('button', { name: 'Verificar configuración de mercado' }));
    const log = await screen.findByText(/No se verificaron conectividad ni credenciales de brokers externos/);
    expect(log.textContent).toContain('Consulta de configuración completada.');
    expect(log.textContent).not.toMatch(/HTTP\s*200|\d+\s*ms/);
    expect(calls.every((call) => call.url.includes('/market/'))).toBe(true);
  });

  it.each([true, false])('la selección de proveedor solo se aplica tras confirmación del almacén (éxito=%s)', async (success) => {
    mount();
    await screen.findByText('Proveedor Postgres test');
    if (!success) mode = 'save';
    const quote = screen.getAllByRole('combobox')[0] as HTMLSelectElement;
    fireEvent.change(quote, { target: { value: 'YAHOO_FINANCE' } });
    await screen.findByText(success ? /QUOTE actualizado/ : /Synthetic save rejected/);
    expect(quote.value).toBe(success ? 'YAHOO_FINANCE' : 'ALPACA');
    expect(screen.getByTestId('market-context').textContent).toBe(`POSTGRES_SUPABASE|ALPACA_PAPER|${success ? 'YAHOO_FINANCE' : 'ALPACA'}|ALPACA`);
    expect(calls.find((call) => call.url.endsWith('/capabilities/active'))).toMatchObject({
      method: 'POST', headers: { 'X-Datastore-Mode': 'POSTGRES_SUPABASE' }, body: { capability: 'QUOTE', providerCode: 'YAHOO_FINANCE' },
    });
  });

  it('cambia almacén y cuenta sin reasignar la fuente general ni enviar claves privadas al mercado', async () => {
    mount();
    await screen.findByText('Proveedor Postgres test');
    fireEvent.click(screen.getByRole('button', { name: 'Test login Mongo' }));
    await waitFor(() => expect(screen.getByTestId('market-context').textContent).toBe('MONGODB|ALPACA_PAPER|YAHOO_FINANCE|ALPACA'));
    expect(await screen.findByText('Proveedor Mongo test')).toBeDefined();
    expect(screen.queryByText('Proveedor Postgres test')).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: 'Test switch Webull' }));
    await waitFor(() => expect(screen.getByTestId('market-context').textContent).toBe('MONGODB|WEBULL_PAPER|YAHOO_FINANCE|ALPACA'));
    // Control positivo: las claves sí llegaron a una ruta individual, nunca a configuración general.
    expect(calls.some((call) => call.url.includes('/accounts/') && JSON.stringify(call.headers).includes('PRIVATE_TEST_W'))).toBe(true);
    const market = calls.filter((call) => call.url.includes('/market/'));
    expect(market.some((call) => call.headers['X-Datastore-Mode'] === 'MONGODB')).toBe(true);
    expect(market.every((call) => !call.method || call.method === 'GET')).toBe(true);
    expect(JSON.stringify(market)).not.toMatch(/PRIVATE_TEST|X-Broker-Target|Authorization/);
  });

  it('una respuesta tardía del almacén anterior no sobrescribe la sesión vigente', async () => {
    holdPostgres = true;
    mount(true);
    fireEvent.click(screen.getByRole('button', { name: 'Test login Mongo' }));
    await screen.findByText('Proveedor Mongo test');
    await waitFor(() => expect(screen.getByTestId('market-context').textContent).toBe('MONGODB|ALPACA_PAPER|YAHOO_FINANCE|ALPACA'));
    await act(async () => { pending.forEach((resolve) => resolve()); });
    expect(screen.getByText('Proveedor Mongo test')).toBeDefined();
    expect(screen.queryByText('Proveedor Postgres test')).toBeNull();
    expect(screen.getByTestId('market-context').textContent).toBe('MONGODB|ALPACA_PAPER|YAHOO_FINANCE|ALPACA');
  });

  it('permite abrir el formulario de credenciales de un proveedor y enviarlas al backend sin mostrarlas en texto plano tras guardar', async () => {
    mount();
    await screen.findByText('Proveedor Postgres test');
    const configBtn = screen.getByRole('button', { name: /Configurar/i });
    fireEvent.click(configBtn);

    expect(await screen.findByText(/Configurar Credenciales en BD/i)).toBeDefined();

    // Llenar campos de clave
    const passwordInputs = screen.getAllByPlaceholderText('••••••••••••••••');
    expect(passwordInputs.length).toBeGreaterThan(0);
    fireEvent.change(passwordInputs[0], { target: { value: 'SECRET_API_KEY_123' } });

    // Guardar
    fireEvent.click(screen.getByRole('button', { name: 'Guardar en Base Activa' }));

    // Esperar mensaje de éxito con reporte de validación en vivo y persistencia
    expect(await screen.findByText(/validadas en vivo y guardadas en la base de datos activa/i)).toBeDefined();

    // Verificación de seguridad: la clave no aparece en el DOM en texto plano
    expect(screen.queryByText('SECRET_API_KEY_123')).toBeNull();

    // Se envió la llamada a la ruta correspondiente
    expect(calls.some((c) => c.url.includes('/market/providers/') && c.url.endsWith('/credentials') && c.method === 'POST')).toBe(true);
  });
});
