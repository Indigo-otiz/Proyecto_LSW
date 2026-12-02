import React from 'react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { render, screen, waitFor, fireEvent } from '@testing-library/react';
import { AppProvider, useApp } from '../../context/AppContext';
import { defaultApiClient } from '../../services/api';

// DOBLES: el cliente de API es un simulado; ninguna red, base ni broker reales (L0–L1).
function Probe({ broker, store }: { broker?: any; store?: any }) {
  const app = useApp();
  const [result, setResult] = React.useState('');
  return (
    <div>
      <button onClick={async () => { const r = await app.login('a@x.com', 'pw', store ?? 'POSTGRES_SUPABASE', broker); setResult(JSON.stringify(r)); }}>entrar</button>
      <span data-testid="auth">{String(app.isAuthenticated)}</span>
      <span data-testid="result">{result}</span>
      <span data-testid="accounts">{JSON.stringify((app.userProfile?.brokerAccounts ?? []).map((a: any) => a.accountNumber))}</span>
      <span data-testid="broker">{app.broker}</span>
    </div>
  );
}

function mockApi(accountsByStore: Record<string, any[]>) {
  vi.spyOn(defaultApiClient, 'loginUser').mockImplementation(async (_e: string, _p: string, store: any) => ({ success: true, message: 'ok', user: { globalUserId: 'g', displayName: 'A', accounts: accountsByStore[store] ?? [] } }));
  vi.spyOn(defaultApiClient, 'getAccountBalances').mockResolvedValue({ totalCashUSD: 0, reservedCollateralUSD: 0, freeBuyingPowerUSD: 0, currency: 'USD', updatedAt: 'x' } as any);
  vi.spyOn(defaultApiClient, 'getOrders').mockResolvedValue([]);
  return {
    seed: vi.spyOn(defaultApiClient, 'seedDemoAccounts').mockResolvedValue({ success: true, message: 'x' } as any),
    creds: vi.spyOn(defaultApiClient, 'setActiveCredentials'),
  };
}
const go = async () => { fireEvent.click(screen.getByText('entrar')); await waitFor(() => expect(screen.getByTestId('result').textContent).not.toBe('')); };
const webull = { id: 'b0eebc99-9c0b-4ef8-bb6d-6bb9bd380a22', broker: 'WEBULL_PAPER', accountNumber: 'WB-REAL', alias: 'W', totalCashUSD: 100 };
const alpaca = { id: 'd0eebc99-9c0b-4ef8-bb6d-6bb9bd380a44', broker: 'ALPACA_PAPER', accountNumber: 'PA-REAL', alias: 'A', totalCashUSD: 500, credentials: { apiKey: 'K', secretKey: 'S' } };

describe('C-LOGIN-CUENTA-FICTICIA: el inicio de sesión no fabrica ni sustituye cuentas', () => {
  afterEach(() => vi.restoreAllMocks());

  it('PostgreSQL vacío: entra SIN cuenta, sin cuenta fabricada, sin credenciales y sin cargar demo', async () => {
    const { seed, creds } = mockApi({});
    render(<AppProvider><Probe /></AppProvider>);
    await go();
    expect(JSON.parse(screen.getByTestId('result').textContent!)).toMatchObject({ success: true });
    expect(screen.getByTestId('auth').textContent).toBe('true');
    expect(screen.getByTestId('accounts').textContent).toBe('[]');
    expect(creds).not.toHaveBeenCalled();
    expect(seed).not.toHaveBeenCalled(); // la demo solo se carga por acción explícita
  });

  it('MongoDB vacío aunque PostgreSQL tenga cuentas: no usa las del otro almacén', async () => {
    mockApi({ POSTGRES_SUPABASE: [alpaca] });
    render(<AppProvider><Probe store="MONGODB" broker="ALPACA_PAPER" /></AppProvider>);
    await go();
    expect(defaultApiClient.loginUser).toHaveBeenCalledWith('a@x.com', 'pw', 'MONGODB', 'ALPACA_PAPER');
    expect(screen.getByTestId('accounts').textContent).toBe('[]'); // ninguna cuenta del otro almacén
  });

  it('cuentas solo de otro broker: no se sustituye ninguna y no se autentica en una cuenta ajena al broker elegido', async () => {
    const { creds } = mockApi({ POSTGRES_SUPABASE: [webull] });
    render(<AppProvider><Probe broker="ALPACA_PAPER" /></AppProvider>);
    await go();
    expect(JSON.parse(screen.getByTestId('result').textContent!)).toMatchObject({ success: false });
    expect(screen.getByTestId('auth').textContent).toBe('false');
    expect(creds).not.toHaveBeenCalled();
  });

  it('con la cuenta del broker elegido entra con ESA cuenta y sus credenciales', async () => {
    const { creds } = mockApi({ POSTGRES_SUPABASE: [webull, alpaca] });
    render(<AppProvider><Probe broker="ALPACA_PAPER" /></AppProvider>);
    await go();
    expect(screen.getByTestId('auth').textContent).toBe('true');
    expect(screen.getByTestId('broker').textContent).toBe('ALPACA_PAPER');
    expect(creds).toHaveBeenCalledWith('K', 'S');
  });

  it('varias cuentas y ninguna elección explícita: no se toma la primera', async () => {
    mockApi({ POSTGRES_SUPABASE: [webull, alpaca] });
    render(<AppProvider><Probe /></AppProvider>);
    await go();
    expect(JSON.parse(screen.getByTestId('result').textContent!)).toMatchObject({ success: false });
    expect(screen.getByTestId('auth').textContent).toBe('false');
  });
});
