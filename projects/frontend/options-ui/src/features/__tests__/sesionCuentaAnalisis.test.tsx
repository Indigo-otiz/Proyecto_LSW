// v2-integridad-estrategia-propia-cartera · rev. 4 · tarea 5.2 — AppContext registra la cuenta de la sesión.
// DOBLES: el cliente de API es un simulado; ninguna red, base ni broker reales.
import React from 'react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { AppProvider, useApp } from '../../context/AppContext';
import { defaultApiClient } from '../../services/api';

function Probe({ broker }: { broker?: 'ALPACA_PAPER' | 'WEBULL_PAPER' }) {
  const app = useApp();
  return (
    <div>
      <button onClick={() => { void app.login('a@x.com', 'pw', 'POSTGRES_SUPABASE', broker); }}>entrar</button>
      <button onClick={() => app.logout()}>salir</button>
      <span data-testid="auth">{String(app.isAuthenticated)}</span>
      <span data-testid="session-account">{String(app.sessionAccountId)}</span>
      <span data-testid="broker">{app.broker}</span>
    </div>
  );
}
const alpacaA = { id: 'alpaca-a', broker: 'ALPACA_PAPER', accountNumber: 'PA-A', alias: 'A' };
const alpacaB = { id: 'alpaca-b', broker: 'ALPACA_PAPER', accountNumber: 'PA-B', alias: 'B' };
const webull = { id: 'webull-1', broker: 'WEBULL_PAPER', accountNumber: 'WB-1', alias: 'W' };
function mockApi(accounts: unknown[]) {
  vi.spyOn(defaultApiClient, 'loginUser').mockResolvedValue({ success: true, message: 'ok', user: { globalUserId: 'g', displayName: 'A', accounts } } as never);
  vi.spyOn(defaultApiClient, 'getAccountBalances').mockResolvedValue({ totalCashUSD: 0, reservedCollateralUSD: 0, freeBuyingPowerUSD: 0, currency: 'USD', updatedAt: 'x' } as never);
  vi.spyOn(defaultApiClient, 'getOrders').mockResolvedValue([]);
}
afterEach(() => vi.restoreAllMocks());

describe('[RSC-ACC-01] cuenta de la sesión en AppContext', () => {
  it('sin sesión no hay cuenta identificada', () => {
    render(<AppProvider><Probe /></AppProvider>);
    expect(screen.getByTestId('session-account').textContent).toBe('null');
  });
  it('entrar con el broker elegido registra esa cuenta concreta; salir la olvida', async () => {
    mockApi([alpacaA, webull]);
    render(<AppProvider><Probe broker="WEBULL_PAPER" /></AppProvider>);
    fireEvent.click(screen.getByText('entrar'));
    await waitFor(() => expect(screen.getByTestId('auth').textContent).toBe('true'));
    expect(screen.getByTestId('session-account').textContent).toBe('webull-1');
    expect(screen.getByTestId('broker').textContent).toBe('WEBULL_PAPER');
    fireEvent.click(screen.getByText('salir'));
    expect(screen.getByTestId('session-account').textContent).toBe('null');
  });
  it('con varias cuentas del mismo broker registra la primera que el login eligió, no una posterior', async () => {
    mockApi([alpacaA, alpacaB]);
    render(<AppProvider><Probe broker="ALPACA_PAPER" /></AppProvider>);
    fireEvent.click(screen.getByText('entrar'));
    await waitFor(() => expect(screen.getByTestId('auth').textContent).toBe('true'));
    expect(screen.getByTestId('session-account').textContent).toBe('alpaca-a');
  });
});
