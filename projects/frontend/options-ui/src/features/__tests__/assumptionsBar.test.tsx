// RSC-UI-01: barra compacta de supuestos (Modos 1 y 2). Sin red: el cliente de API es un doble explícito.
import React from 'react';
import { afterEach, describe, it, expect, vi } from 'vitest';
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react';
import type { CoreStrategy } from '@sixseven/contracts';

const read = vi.fn(async (_id: string, symbol: string) => ({
  evidence: { snapshotId: 's', accountId: 'a', symbol, currency: 'USD', origin: 'CONNECTED_ACCOUNT', cashBasis: 'BROKER', willingToOwn: null },
  portfolio: {}, commitments: { status: 'COMPLETE' }, source: 'ALPACA_PAPER_BROKER_RESPONSE', limitations: [], observedAt: '2026-11-20T15:00:00.000Z',
  authorization: 'ANALYSIS_ONLY_NOT_ORDER_PREFLIGHT',
}));
const state = { broker: 'ALPACA_PAPER', accounts: [
  { id: 'alpaca-1', broker: 'ALPACA_PAPER', accountNumber: 'PA987654' },
  { id: 'otro-1', broker: 'OTRO_BROKER', accountNumber: 'WB123456' },
] as Array<{ id: string; broker: string; accountNumber: string }> };
// Como en la aplicación (AppContext expone el singleton defaultApiClient), el cliente es la misma referencia en cada render.
const api = { getAccountAnalysisEvidence: read };
vi.mock('../../context/AppContext', () => ({
  useApp: () => ({
    api, datastore: 'POSTGRES_SUPABASE', broker: state.broker,
    userProfile: { globalUserId: 'u', brokerAccounts: state.accounts },
  }),
}));
import { useAccountAnalysisInputs } from '../screener/accountAnalysisInputs';

let clock = 0;
const now = () => `2026-11-20T10:00:0${clock++}.000Z`;
let hook: ReturnType<typeof useAccountAnalysisInputs>;
function Probe({ strategy }: { strategy: CoreStrategy }) {
  hook = useAccountAnalysisInputs({ now });
  return <>{hook.renderControls(strategy)}</>;
}
afterEach(() => { cleanup(); read.mockClear(); clock = 0; state.broker = 'ALPACA_PAPER'; });

describe('Supuestos del análisis: sin tarjeta; valores internos vigentes', () => {
  it('no se muestra ninguna tarjeta, botón Editar, campo ni desplegable, y no queda espacio vacío', () => {
    const { container } = render(<Probe strategy="CASH_SECURED_PUT" />);
    expect(container.innerHTML).toBe('');
    expect(screen.queryByText('Supuestos del análisis')).toBeNull();
    expect(screen.queryByRole('button', { name: 'Editar' })).toBeNull();
    expect(screen.queryByLabelText('Contratos de análisis')).toBeNull();
    expect(screen.queryByText('De dónde salen estos datos')).toBeNull();
  });
  it('conserva 1 contrato y comisión simulada PAPER de $0.00; la identidad no cambia al re-renderizar', () => {
    const view = render(<Probe strategy="CASH_SECURED_PUT" />);
    const before = { identity: hook.identity, load: hook.load, observations: hook.observations, assumptions: hook.assumptions };
    expect(hook.assumptions).toEqual({ totalFees: 0, contractQuantity: 1 });
    view.rerender(<Probe strategy="COVERED_CALL" />);
    expect(hook.identity).toBe(before.identity);
    expect(hook.assumptions).toBe(before.assumptions);
    expect(hook.observations('MSFT')).toBeUndefined();
    expect(read).not.toHaveBeenCalled();
  });
  it('sin cuenta con lector no se inventa una cuenta: los datos de cartera quedan no disponibles y se dice por qué', async () => {
    const saved = state.accounts.splice(0);
    try {
      render(<Probe strategy="CASH_SECURED_PUT" />);
      expect(hook.portfolioReader.status).toBe('NO_ACCOUNT');
      let out: Awaited<ReturnType<typeof hook.load>> | undefined;
      await act(async () => { out = await hook.load('MSFT'); });
      expect(out?.read).toBeNull();
      expect(out?.evidence).toMatchObject({ availableCash: null, availableShares: null, averageCostPerShare: null });
      expect(String(out?.evidence.unavailableReason)).toContain('Sin cuenta de análisis');
      expect(screen.getByTestId('account-read-status').textContent).toContain('Sin cuenta de análisis');
    } finally { state.accounts.push(...saved); }
  });
  it('el análisis nunca aporta willingToOwn ni una tendencia CC declarada', async () => {
    render(<Probe strategy="CASH_SECURED_PUT" />);
    let first: Awaited<ReturnType<typeof hook.load>> | undefined;
    await act(async () => { first = await hook.load('MSFT'); });
    expect(first!.evidence.willingToOwn).toBeNull();
  });
});

describe('Avisos de cuenta solo cuando la persona debe resolver algo', () => {
  it('con Webull activo no hay redirección a Alpaca: el lector se declara no disponible', () => {
    state.broker = 'OTRO_BROKER';
    render(<Probe strategy="CASH_SECURED_PUT" />);
    expect(screen.queryByRole('note')).toBeNull();
    expect(hook.portfolioReader).toEqual({ status: 'NO_READER', label: 'OTRO_BROKER …3456' });
  });
  it('con varias cuentas del broker se ofrece el selector; tras cambiar de cuenta, el aviso anterior no es vigente', async () => {
    state.accounts.push({ id: 'alpaca-2', broker: 'ALPACA_PAPER', accountNumber: 'PA555555' });
    try {
      render(<Probe strategy="CASH_SECURED_PUT" />);
      fireEvent.change(screen.getByLabelText('Cuenta para el análisis'), { target: { value: 'alpaca-2' } });
      read.mockResolvedValueOnce(null as never);
      await act(async () => { await hook.load('MSFT'); });
      expect(read).toHaveBeenLastCalledWith('alpaca-2', 'MSFT');
      expect(screen.getByTestId('account-read-status').textContent).toMatch(/^Evidencia analítica no disponible/);
      fireEvent.change(screen.getByLabelText('Cuenta para el análisis'), { target: { value: 'alpaca-1' } });
      expect(screen.getByTestId('account-read-status').textContent).toMatch(/^Mensaje anterior de otra cuenta, no vigente/);
    } finally { state.accounts.pop(); }
  });
});
