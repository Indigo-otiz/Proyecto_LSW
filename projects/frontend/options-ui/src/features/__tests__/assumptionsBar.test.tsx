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
  { id: 'webull-1', broker: 'WEBULL_PAPER', accountNumber: 'WB123456' },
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
  return <>{hook.renderControls(strategy)}{hook.renderOwnStatus({ strategy, symbol: 'MSFT' })}</>;
}
const editButton = () => screen.getByRole('button', { name: 'Editar' });
const summary = () => screen.getByTestId('assumptions-summary').textContent!;
afterEach(() => { cleanup(); read.mockClear(); clock = 0; state.broker = 'ALPACA_PAPER'; });

describe('RSC-UI-01 · resumen cerrado', () => {
  it('muestra contrato y comisión como supuesto, sin repetir la cuenta de la sesión, con la edición cerrada', () => {
    render(<Probe strategy="CASH_SECURED_PUT" />);
    expect(summary()).toContain('1 contrato');
    expect(summary()).toContain('Comisión simulada PAPER: $0.00 (supuesto)');
    expect(summary()).not.toMatch(/Datos de cartera|ALPACA/); // la cuenta se toma de la sesión
    expect(document.body.textContent).not.toContain('PA987654'); // nunca el número completo
    expect(editButton().getAttribute('aria-expanded')).toBe('false');
    expect(screen.queryByLabelText('Comisiones estimadas de análisis')).toBeNull();
  });
  it('sin cuenta con lector no se inventa una cuenta: los datos de cartera quedan no disponibles', async () => {
    const saved = state.accounts.splice(0);
    try {
      render(<Probe strategy="CASH_SECURED_PUT" />);
      expect(hook.portfolioReader.status).toBe('NO_ACCOUNT');
      let out: Awaited<ReturnType<typeof hook.load>> | undefined;
      await act(async () => { out = await hook.load('MSFT'); });
      // [EPC-UI-02] Sin cuenta con lector no hay lectura ni cifras: solo la causa, sin inventar una cuenta.
      expect(out?.read).toBeNull();
      expect(out?.evidence).toMatchObject({ availableCash: null, availableShares: null, averageCostPerShare: null });
      expect(String(out?.evidence.unavailableReason)).toContain('Sin cuenta de análisis');
      expect(screen.getByTestId('account-read-status').textContent).toContain('Sin cuenta de análisis');
    } finally { state.accounts.push(...saved); }
  });
});

describe('W3 · la comisión es un supuesto y la plataforma no lee cargos reales', () => {
  it('el texto de ayuda dice lo que sí se implementó y no promete mostrar cargos del broker', () => {
    render(<Probe strategy="CASH_SECURED_PUT" />);
    const text = screen.getByTestId('assumptions-details').textContent!;
    expect(text).toContain('Comisión simulada PAPER: $0.00');
    expect(text).toContain('supuesto de la simulación');
    expect(text).toContain('No equivale a una comisión real verificada');
    expect(text).toContain('no consulta los cargos efectivos del broker');
    expect(text).not.toMatch(/se muestran tal cual|cargos reales, se muestran/);
  });
});

describe('RSC-UI-01 · edición accesible', () => {
  it('«Editar» abre en el sitio con foco en contratos; Escape cierra, devuelve el foco y conserva lo editado; sin campo de comisión', () => {
    render(<Probe strategy="CASH_SECURED_PUT" />);
    fireEvent.click(editButton());
    expect(editButton().getAttribute('aria-expanded')).toBe('true');
    const contracts = screen.getByLabelText('Contratos de análisis') as HTMLInputElement;
    expect(document.activeElement).toBe(contracts);
    expect(screen.queryByLabelText('Comisiones estimadas de análisis')).toBeNull(); // rev. 7: comisión simulada fija
    expect(screen.getByRole('group', { name: 'Editar supuestos del análisis' }).id).toBe(editButton().getAttribute('aria-controls'));
    fireEvent.change(contracts, { target: { value: '3' } });
    fireEvent.keyDown(screen.getByLabelText('Contratos de análisis'), { key: 'Escape' });
    expect(screen.queryByLabelText('Contratos de análisis')).toBeNull();
    expect(document.activeElement).toBe(editButton());
    expect(summary()).toContain('3 contratos');
    expect(summary()).toContain('Comisión simulada PAPER: $0.00 (supuesto)');
    expect(hook.assumptions).toEqual({ totalFees: 0, contractQuantity: 3 });
  });
  it('el control «Cerrar edición» cierra sin simular guardado ni cancelación', () => {
    render(<Probe strategy="CASH_SECURED_PUT" />);
    fireEvent.click(editButton());
    fireEvent.change(screen.getByLabelText('Contratos de análisis'), { target: { value: '2' } });
    expect(screen.queryByRole('button', { name: /Guardar|Cancelar/ })).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: 'Cerrar edición' }));
    expect(document.activeElement).toBe(editButton());
    expect(hook.assumptions.contractQuantity).toBe(2);
    expect(hook.assumptions.totalFees).toBe(0);
  });
  it('escribir no remonta el campo ni pierde el foco', () => {
    render(<Probe strategy="CASH_SECURED_PUT" />);
    fireEvent.click(editButton());
    const contracts = screen.getByLabelText('Contratos de análisis');
    for (const v of ['1', '12', '2']) fireEvent.change(contracts, { target: { value: v } });
    expect(screen.getByLabelText('Contratos de análisis')).toBe(contracts);
    expect(document.activeElement).toBe(contracts);
  });
  it('abrir y cerrar no cambia la identidad analítica ni lee la cuenta', () => {
    render(<Probe strategy="CASH_SECURED_PUT" />);
    const before = { identity: hook.identity, load: hook.load, observations: hook.observations, assumptions: hook.assumptions };
    fireEvent.click(editButton());
    fireEvent.keyDown(screen.getByLabelText('Contratos de análisis'), { key: 'Escape' });
    fireEvent.click(editButton());
    fireEvent.click(screen.getByRole('button', { name: 'Cerrar edición' }));
    fireEvent.click(screen.getByText('De dónde salen estos datos'));
    expect(hook.identity).toBe(before.identity);
    expect(hook.load).toBe(before.load);
    expect(hook.observations).toBe(before.observations);
    expect(hook.assumptions).toBe(before.assumptions);
    expect(read).not.toHaveBeenCalled();
  });
});

describe('RSC-UI-01 · paso contextual CSP / CC (rev. 7: sin datos manuales)', () => {
  it('CSP: la aceptación es una condición de la orden, no del análisis; CC: tendencia automática, sin selector', () => {
    const view = render(<Probe strategy="CASH_SECURED_PUT" />);
    expect(screen.getByTestId('own-ep10-pending').textContent).toContain('es una condición de la orden');
    expect(screen.queryByRole('button', { name: /Activar Estrategia propia/ })).toBeNull();
    expect(screen.queryByLabelText('Tendencia CC manual')).toBeNull();
    expect(screen.queryByLabelText('Aceptar asignación del símbolo declarado')).toBeNull();
    expect(screen.getByTestId('own-auto-scope').textContent).toContain('Evalúa MSFT con el contrato seleccionado');
    view.rerender(<Probe strategy="COVERED_CALL" />);
    expect(screen.queryByLabelText('Tendencia CC manual')).toBeNull();
    expect(screen.queryByTestId('own-ep10-pending')).toBeNull();
    expect(screen.getByTestId('own-cc-trend-auto').textContent).toContain('Tendencia CC automática');
  });
  it('el análisis nunca aporta willingToOwn ni una tendencia CC declarada', async () => {
    const view = render(<Probe strategy="CASH_SECURED_PUT" />);
    let first: Awaited<ReturnType<typeof hook.load>> | undefined;
    await act(async () => { first = await hook.load('MSFT'); });
    expect(first!.evidence.willingToOwn).toBeNull();
    view.rerender(<Probe strategy="COVERED_CALL" />);
    expect(hook.observations('MSFT')).toBeUndefined();
    expect(hook.observations('AAPL')).toBeUndefined();
  });
  it('lo que hace Estrategia propia queda visible con la edición cerrada', () => {
    render(<Probe strategy="COVERED_CALL" />);
    expect(screen.getByTestId('own-cc-trend-auto').textContent).toMatch(/velas diarias verificadas/);
    expect(editButton().getAttribute('aria-expanded')).toBe('false');
  });
});

describe('RSC-UI-01 · avisos y lectura de cuenta', () => {
  it('con Webull activo no hay redirección a Alpaca: el lector se declara no disponible', () => {
    state.broker = 'WEBULL_PAPER';
    render(<Probe strategy="CASH_SECURED_PUT" />);
    expect(editButton().getAttribute('aria-expanded')).toBe('false');
    expect(screen.queryByRole('note')).toBeNull();
    expect(hook.portfolioReader).toEqual({ status: 'NO_READER', label: 'WEBULL_PAPER …3456' });
  });
  it('tras cambiar de cuenta, la lectura anterior se identifica como no vigente', async () => {
    state.accounts.push({ id: 'alpaca-2', broker: 'ALPACA_PAPER', accountNumber: 'PA555555' });
    try {
      render(<Probe strategy="CASH_SECURED_PUT" />);
      fireEvent.click(editButton());
      fireEvent.change(screen.getByLabelText('Cuenta para el análisis'), { target: { value: 'alpaca-2' } });
      await act(async () => { await hook.load('MSFT'); });
      expect(read).toHaveBeenLastCalledWith('alpaca-2', 'MSFT');
      expect(screen.getByTestId('account-read-status').textContent).toMatch(/^Lectura de cuenta: ALPACA_PAPER_BROKER_RESPONSE/);
      fireEvent.change(screen.getByLabelText('Cuenta para el análisis'), { target: { value: 'alpaca-1' } });
      expect(screen.getByTestId('account-read-status').textContent).toMatch(/^Mensaje anterior de otra cuenta, no vigente/);
      await act(async () => { await hook.load('MSFT'); });
      expect(screen.getByTestId('account-read-status').textContent).toMatch(/^Lectura de cuenta: /);
    } finally { state.accounts.pop(); }
  });
});
