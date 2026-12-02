import React from 'react';
import { afterEach, describe, it, expect, vi } from 'vitest';
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react';

// SIXSEVEN_RESCUE_C02_ACCOUNT_SELECTION_V1 — sin red: el cliente de API es un doble explícito.
const read = vi.fn(async (_id: string, symbol: string) => ({
  evidence: { snapshotId: 's', accountId: 'a', symbol, currency: 'USD', origin: 'CONNECTED_ACCOUNT', cashBasis: 'BROKER', willingToOwn: null },
  portfolio: {}, commitments: { status: 'COMPLETE' }, source: 'ALPACA_PAPER_BROKER_RESPONSE', limitations: [], observedAt: 'x', authorization: 'ANALYSIS_ONLY_NOT_ORDER_PREFLIGHT',
}));
const state = { broker: 'WEBULL_PAPER', sessionAccountId: null as string | null, accounts: [
  { id: 'webull-1', broker: 'WEBULL_PAPER', accountNumber: 'WB123456' },
  { id: 'alpaca-1', broker: 'ALPACA_PAPER', accountNumber: 'PA987654' },
  { id: 'ibkr-1', broker: 'IBKR_GATEWAY', accountNumber: 'DU111111' },
] as Array<{ id: string; broker: string; accountNumber: string }> };
vi.mock('../../context/AppContext', () => ({
  useApp: () => ({
    api: { getAccountAnalysisEvidence: read }, datastore: 'POSTGRES_SUPABASE', broker: state.broker, sessionAccountId: state.sessionAccountId,
    userProfile: { globalUserId: 'u', brokerAccounts: state.accounts },
  }),
}));
import type { CoreStrategy } from '@sixseven/contracts';
import { useAccountAnalysisInputs } from '../screener/accountAnalysisInputs';

let hook: ReturnType<typeof useAccountAnalysisInputs>;
function Probe({ strategy = 'CASH_SECURED_PUT', symbol = 'MSFT', ...props }: { showAccountSelector?: boolean; strategy?: CoreStrategy; symbol?: string }) {
  hook = useAccountAnalysisInputs({ now: () => '2026-11-20T00:00:00.000Z', ...props });
  return <>{hook.renderControls(strategy)}{hook.renderOwnStatus({ strategy, symbol })}</>;
}
/** El selector de cuenta vive en la edición desplegable (RSC-UI-01). */
const openEditor = () => fireEvent.click(screen.getByRole('button', { name: 'Editar' }));
afterEach(() => { cleanup(); read.mockClear(); state.broker = 'WEBULL_PAPER'; state.sessionAccountId = null; });

describe('[RSC-ACC-01] cuenta de análisis: la de la sesión, sin cambiar de broker (Modos 1 y 2)', () => {
  it('con Webull activo no se lee ninguna cuenta de otro broker: saldo y acciones quedan no disponibles y se dice por qué', async () => {
    render(<Probe />);
    let out: Awaited<ReturnType<typeof hook.load>> | undefined;
    await act(async () => { out = await hook.load('MSFT'); });
    // [EPC-UI-02] Sin lector no hay lectura ni cifras del broker; solo la causa (y la declaración, si existiera).
    expect(out?.read).toBeNull();
    expect(out?.evidence).toMatchObject({ availableCash: null, availableShares: null, averageCostPerShare: null, willingToOwn: null });
    expect(String(out?.evidence.unavailableReason)).toMatch(/no tiene lector de cartera/);
    expect(read).not.toHaveBeenCalled(); // no se consulta Alpaca en nombre de Webull
    expect(hook.activeAccountId).toBe('webull-1');
    expect(hook.analysisAccountId).toBeUndefined();
    expect(hook.portfolioReader).toEqual({ status: 'NO_READER', label: 'WEBULL_PAPER …3456' });
    expect(screen.getByTestId('account-read-status').textContent).toMatch(/WEBULL_PAPER …3456.*no tiene lector de cartera.*no se consultan los de otro broker/s);
    expect(screen.getByTestId('assumptions-summary').textContent).not.toMatch(/Datos de cartera|ALPACA|WEBULL/);
  });
  it('sin selector de cuenta cuando la sesión tiene una sola cuenta de su broker', () => {
    state.broker = 'ALPACA_PAPER';
    render(<Probe />);
    openEditor();
    expect(screen.queryByLabelText('Cuenta para el análisis')).toBeNull();
    expect(screen.getByLabelText('Contratos de análisis')).toBeDefined(); // los supuestos siguen editables
  });
  it('con Alpaca activo se lee esa cuenta, sin avisos', async () => {
    state.broker = 'ALPACA_PAPER';
    render(<Probe />);
    await act(async () => { await hook.load('AAPL'); });
    expect(read).toHaveBeenCalledWith('alpaca-1', 'AAPL');
    expect(hook.portfolioReader).toEqual({ status: 'OK', label: 'ALPACA_PAPER …7654' });
    expect(screen.queryByRole('note')).toBeNull();
  });
  it('varias cuentas del broker y la sesión identifica una: se lee esa, sin elegir por la persona', async () => {
    state.broker = 'ALPACA_PAPER';
    state.sessionAccountId = 'alpaca-1';
    state.accounts.push({ id: 'alpaca-2', broker: 'ALPACA_PAPER', accountNumber: 'PA555555' });
    try {
      render(<Probe />);
      await act(async () => { await hook.load('MSFT'); });
      expect(read).toHaveBeenCalledWith('alpaca-1', 'MSFT');
      expect(screen.queryByTestId('account-ambiguous')).toBeNull();
    } finally { state.accounts.pop(); }
  });
  it('varias cuentas del broker y la sesión no identifica cuál: no se lee ninguna, se explica, y se puede elegir', async () => {
    state.broker = 'ALPACA_PAPER';
    state.accounts.push({ id: 'alpaca-2', broker: 'ALPACA_PAPER', accountNumber: 'PA555555' });
    try {
      render(<Probe />);
      let out: Awaited<ReturnType<typeof hook.load>> | undefined;
      await act(async () => { out = await hook.load('MSFT'); });
      expect(read).not.toHaveBeenCalled(); // no se elige una arbitrariamente
      expect(out?.evidence).toMatchObject({ availableCash: null, availableShares: null });
      expect(hook.portfolioReader.status).toBe('AMBIGUOUS');
      expect(screen.getByTestId('account-ambiguous').textContent).toMatch(/no identifica cuál de las 2 cuentas ALPACA_PAPER.*no se lee ninguna/);
      openEditor();
      const select = screen.getByLabelText('Cuenta para el análisis') as HTMLSelectElement;
      expect(Array.from(select.options).map((o) => o.value)).toEqual(['', 'alpaca-1', 'alpaca-2']); // solo cuentas del broker de la sesión
      fireEvent.change(select, { target: { value: 'alpaca-2' } });
      await act(async () => { await hook.load('MSFT'); });
      expect(read).toHaveBeenLastCalledWith('alpaca-2', 'MSFT');
      expect(screen.queryByTestId('account-ambiguous')).toBeNull();
    } finally { state.accounts.pop(); }
  });
  it('el Modo 3 no muestra el selector ni el aviso', () => {
    render(<Probe showAccountSelector={false} />);
    openEditor();
    expect(screen.queryByLabelText('Cuenta para el análisis')).toBeNull();
    expect(screen.getByTestId('assumptions-summary').textContent).not.toContain('Datos de cartera:');
    expect(screen.queryByRole('note')).toBeNull();
  });
});

describe('[RSC-DECL-01] activación por alcance de símbolos', () => {
  it('[EP-10] rev. 5: el análisis nunca registra la aceptación CSP; willingToOwn queda null en todos los símbolos', async () => {
    state.broker = 'ALPACA_PAPER'; // cuenta de la sesión con lector de cartera
    render(<Probe />);
    expect(screen.queryByRole('button', { name: /Activar Estrategia propia/ })).toBeNull();
    const outcomes: Array<Awaited<ReturnType<typeof hook.load>>> = [];
    for (const s of ['MSFT', 'AAPL', 'NVDA']) await act(async () => { outcomes.push(await hook.load(s)); });
    for (const o of outcomes) expect(o.evidence.willingToOwn).toBeNull();
    expect(read).toHaveBeenCalledTimes(3); // la cuenta se lee igual: las demás reglas se evalúan
  });
  it('[D1-05] rev. 7: la tendencia CC no se declara para ningún activo; el hook no aporta observaciones manuales', () => {
    render(<Probe strategy="COVERED_CALL" />);
    expect(screen.queryByLabelText('Tendencia CC manual')).toBeNull();
    expect(hook.observations('MSFT')).toBeUndefined();
    expect(hook.observations('AAPL')).toBeUndefined();
  });
});
