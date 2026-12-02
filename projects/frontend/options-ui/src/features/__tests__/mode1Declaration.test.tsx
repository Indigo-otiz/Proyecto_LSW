import React from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { fireEvent, render, screen, waitFor, cleanup } from '@testing-library/react';

vi.mock('lightweight-charts', async () => (await import('./mockLightweightCharts')).lightweightChartsMock);

// SIXSEVEN_RESCATE_MODE1_DECLARATION_V1 — sin red: cuenta, mercado y feeds son dobles explícitos.
const readEvidence = vi.fn(async (_id: string, symbol: string) => ({
  evidence: { snapshotId: 's', accountId: 'a', symbol, currency: 'USD', origin: 'CONNECTED_ACCOUNT', cashBasis: 'BROKER',
    availableCash: { value: 72500, source: 'MIN_ALPACA_PAPER_CASH_AND_OPTIONS_BUYING_POWER', observedAt: '2026-11-10T20:59:30.000Z' },
    availableShares: { value: 0, source: 'ALPACA_PAPER_QTY_AVAILABLE', observedAt: '2026-11-10T20:59:30.000Z' },
    averageCostPerShare: { value: null, source: 'ALPACA_PAPER_AVG_ENTRY_PRICE', observedAt: '2026-11-10T20:59:30.000Z' },
    willingToOwn: null },
  portfolio: {}, commitments: { status: 'COMPLETE' }, source: 'ALPACA_PAPER_BROKER_RESPONSE', limitations: [], observedAt: '2026-11-10T20:59:30.000Z',
  authorization: 'ANALYSIS_ONLY_NOT_ORDER_PREFLIGHT',
}));
vi.mock('../../context/AppContext', () => ({
  useApp: () => ({
    api: { getAccountAnalysisEvidence: readEvidence, getCoreFeeds: async () => null }, datastore: 'POSTGRES_SUPABASE', broker: 'ALPACA_PAPER',
    userProfile: { globalUserId: 'u', brokerAccounts: [{ id: 'alpaca-1', broker: 'ALPACA_PAPER', accountNumber: 'PA987654' }] },
  }),
}));

import { OpportunityScreenerMode1 } from '../screener/OpportunityScreenerMode1';
import { LocalCoreEvaluationProvider, type CoreEvaluationRequest } from '../confluence/coreProvider';
import { CORE_IDS } from '../confluence/confluenceTypes';
import { bundleFixture } from './helpers';

const spy = () => {
  const real = new LocalCoreEvaluationProvider();
  const evaluate = vi.fn((request: CoreEvaluationRequest) => real.evaluate(request));
  return { id: real.id, evaluate };
};
const lastC02 = async (provider: ReturnType<typeof spy>) => {
  const calls = provider.evaluate.mock.calls.filter(([r]) => !r.only || r.only.includes('ESTRATEGIA_PROPIA'));
  const index = provider.evaluate.mock.calls.indexOf(calls.at(-1)!);
  const results = await provider.evaluate.mock.results[index]!.value as Array<{ coreId: string; status: string; limitations: string[]; evidence: { metric: string; observedValue: unknown; thresholdValue: unknown }[] }>;
  return { request: calls.at(-1)![0], result: results.find(r => r.coreId === 'ESTRATEGIA_PROPIA')! };
};
async function mount() {
  const provider = spy();
  render(<OpportunityScreenerMode1 loadMarket={async (s: string) => bundleFixture(s)} provider={provider} now={() => '2026-11-10T21:00:00.000Z'} />);
  fireEvent.change(screen.getByLabelText('Nombre de watchlist'), { target: { value: 'W' } });
  fireEvent.change(screen.getByLabelText('Símbolos de watchlist'), { target: { value: 'AAPL' } });
  fireEvent.click(screen.getByText('Guardar watchlist'));
  fireEvent.change(screen.getByLabelText('Confluencia mínima'), { target: { value: '0' } });
  return provider;
}
/** «Estrategia propia» es opcional: su casilla de la lista de cores la incluye directamente (rev. 5). */
const ownBox = () => screen.getByLabelText('Incluir Estrategia propia') as HTMLInputElement;
const includeOwn = () => fireEvent.click(ownBox());
const ownAsked = (provider: ReturnType<typeof spy>) => provider.evaluate.mock.calls.some(([r]) => !r.only || r.only.includes('ESTRATEGIA_PROPIA'));
const scan = async () => {
  fireEvent.click(screen.getByText('Iniciar escaneo'));
  await waitFor(() => expect(screen.getByTestId('scan-status').textContent).toContain('COMPLETE'), { timeout: 15000 });
};

beforeEach(() => { localStorage.clear(); vi.stubGlobal('fetch', vi.fn(async () => new Response('{}', { status: 503 }))); readEvidence.mockClear(); });
afterEach(() => { cleanup(); vi.unstubAllGlobals(); });

const NOW = '2026-11-10T21:00:00.000Z';

describe('Modo 1: Estrategia propia sin activación (rev. 5)', () => {
  it('[M1UX-05] sin símbolos manuales, alcance ni acción de activación: evalúa cada oportunidad y EP-10 queda pendiente', async () => {
    await mount();
    expect(screen.queryByLabelText('Símbolo de la declaración manual')).toBeNull();
    expect(screen.queryByLabelText('Aceptar asignación del símbolo declarado')).toBeNull();
    expect(screen.queryByLabelText('Incluir AAPL en Estrategia propia')).toBeNull();
    expect(screen.queryByTestId('own-scope-count')).toBeNull();
    expect(screen.queryByRole('button', { name: /Activar Estrategia propia/ })).toBeNull();
    expect(screen.getByTestId('own-auto-scope').textContent).toContain('Evalúa cada oportunidad con su símbolo y su contrato');
    expect(screen.getByTestId('own-ep10-pending').textContent).toContain('es una condición de la orden');
    expect(screen.getByTestId('own-analysis-only').textContent).toContain('no crea ni envía órdenes');
  });
  it('sin incluirla: Estrategia propia no participa y no se lee la cuenta', async () => {
    const provider = await mount();
    expect(ownBox().checked).toBe(true); // rev. 9: inicia seleccionada; aquí la persona la desmarca
    includeOwn();
    expect(ownBox().checked).toBe(false);
    expect(screen.getByTestId('own-strategy-off').textContent).toBe('Estrategia propia no participará en esta búsqueda.');
    await scan();
    expect(ownAsked(provider)).toBe(false);
    expect(readEvidence).not.toHaveBeenCalled();
  });
  it('incluirla con su casilla tras buscar la marca sin evaluar (como cualquier core); al repetir se lee la cuenta, se evalúan las reglas y EP-10 queda pendiente', async () => {
    const provider = await mount();
    includeOwn(); // desmarcada por la persona
    await scan();
    expect(ownAsked(provider)).toBe(false);
    includeOwn(); // la vuelve a marcar tras buscar
    expect(ownBox().checked).toBe(true);
    expect(screen.getByTestId('selection-changed').textContent).toContain('Sin evaluar todavía: Estrategia propia');
    expect(screen.getByTestId('cores-enabled-count').textContent).toContain(`${CORE_IDS.length} de ${CORE_IDS.length} habilitados`);
    await scan();
    const { request, result } = await lastC02(provider);
    expect(readEvidence).toHaveBeenCalledWith('alpaca-1', 'AAPL');
    expect(request.accountEvidence?.availableCash?.value).toBe(72500);
    expect(request.accountEvidence?.willingToOwn).toBeNull(); // nunca una aceptación USER_INPUT inventada
    // [EP-10]/[EP-11] rev. 6: la aceptación ausente ya no domina; consta como condición de la orden.
    expect(result.evidence.some((e) => e.metric === 'EP-12.issue.account.value.willingToOwn')).toBe(false);
    expect(result.evidence.find((e) => e.metric === 'EP-10.willingToOwn')).toMatchObject({ observedValue: 'NOT_PROVIDED', thresholdValue: 'ORDER_CONFIRMATION' });
    expect(result.limitations.join(' ')).toContain('La aceptación de asignación CSP no forma parte de este análisis');
  });
  it('cambiar de estrategia conserva la inclusión: no hay activación que revocar', async () => {
    await mount();
    expect(ownBox().checked).toBe(true);
    fireEvent.change(screen.getByLabelText('Estrategia'), { target: { value: 'COVERED_CALL' } });
    expect(ownBox().checked).toBe(true);
    expect(screen.getByTestId('own-cc-trend-auto').textContent).toContain('Tendencia CC automática'); // [D1-05] rev. 7
    fireEvent.change(screen.getByLabelText('Estrategia'), { target: { value: 'CASH_SECURED_PUT' } });
    expect(ownBox().checked).toBe(true);
  });
});

describe('Modo 1: barra de supuestos (RSC-UI-01)', () => {
  it('abrir y cerrar la edición no invalida el escaneo, no evalúa cores ni lee la cuenta', async () => {
    const provider = await mount();
    await scan();
    const evaluations = provider.evaluate.mock.calls.length;
    const reads = readEvidence.mock.calls.length;
    const edit = screen.getByRole('button', { name: 'Editar' });
    fireEvent.click(edit);
    fireEvent.keyDown(screen.getByLabelText('Contratos de análisis'), { key: 'Escape' });
    fireEvent.click(screen.getByText('De dónde salen estos datos'));
    expect(screen.getByTestId('scan-status').textContent).toContain('COMPLETE');
    expect(provider.evaluate.mock.calls.length).toBe(evaluations);
    expect(readEvidence.mock.calls.length).toBe(reads);
  });
  it('permite alternar entre los universos predefinidos (Líquido, Defensivo y Tech)', async () => {
    await mount();
    const select = screen.getByLabelText('Universo') as HTMLSelectElement;
    expect(select.value).toBe('W'); // W fue seleccionada en mount()

    fireEvent.change(select, { target: { value: '__DIVIDEND__' } });
    expect(select.value).toBe('__DIVIDEND__');

    fireEvent.change(select, { target: { value: '__TECH__' } });
    expect(select.value).toBe('__TECH__');

    fireEvent.change(select, { target: { value: '__LIQUID__' } });
    expect(select.value).toBe('__LIQUID__');
  });
});

describe('Modo 1: Estrategia propia opcional en Covered Call', () => {
  it('CC: sin tendencia en Modo 1 la observación no se infiere; EP-10 pendiente y CC no registra aceptación CSP', async () => {
    const provider = await mount();
    fireEvent.change(screen.getByLabelText('Estrategia'), { target: { value: 'COVERED_CALL' } });
    expect(ownBox().checked).toBe(true);
    expect(screen.queryByLabelText('Tendencia CC manual')).toBeNull(); // [D1-05] automática
    expect(screen.getByTestId('own-strategy-panel').textContent).toContain('acciones libres y costo promedio');
    await scan();
    expect(ownAsked(provider)).toBe(true);
    const req = provider.evaluate.mock.calls.map(([r]) => r).filter((r) => !r.only || r.only.includes('ESTRATEGIA_PROPIA')).at(-1)!;
    expect(req.strategyObservations).toBeUndefined(); // [D1-05] sin tendencia declarada
    expect(req.accountEvidence?.willingToOwn ?? null).toBeNull();
  });

  it('[RSC-DECL-01] Quitarla tras buscar: el core deja de participar y el ranking se recalcula sin ella', async () => {
    const provider = await mount();
    await scan();
    fireEvent.click(ownBox());
    expect(ownBox().checked).toBe(false);
    expect(screen.getByTestId('cores-enabled-count').textContent).toContain(`${CORE_IDS.length - 1} de ${CORE_IDS.length} habilitados`);
    expect(screen.getByTestId('selection-changed')).toBeDefined();
    provider.evaluate.mockClear();
    await scan();
    expect(ownAsked(provider)).toBe(false);
  });
});

describe('Modo 1 → Modo 2: «Analizar» entrega la selección (en memoria, sin almacenamiento)', () => {
  it('CSP: selección con Estrategia propia y ninguna aceptación registrada', async () => {
    const onSelect = vi.fn();
    const setItem = vi.spyOn(Storage.prototype, 'setItem');
    const provider = spy();
    render(<OpportunityScreenerMode1 loadMarket={async (s: string) => bundleFixture(s)} provider={provider} onSelectOpportunity={onSelect as never} now={() => NOW} />);
    fireEvent.change(screen.getByLabelText('Nombre de watchlist'), { target: { value: 'W' } });
    fireEvent.change(screen.getByLabelText('Símbolos de watchlist'), { target: { value: 'AAPL' } });
    fireEvent.click(screen.getByText('Guardar watchlist'));
    fireEvent.change(screen.getByLabelText('Confluencia mínima'), { target: { value: '0' } });
    await scan();
    fireEvent.click(screen.getByRole('button', { name: 'Analizar AAPL en Modo 2' }));
    const [opportunity, selection, declaration] = onSelect.mock.calls[0]!;
    expect(opportunity.symbol).toBe('AAPL');
    expect(selection.enabled).toContain('ESTRATEGIA_PROPIA');
    expect(declaration).toBeUndefined();
    expect(setItem.mock.calls.some(([k, v]) => /willingToOwn|USER_INPUT|acceptedAt/.test(String(k) + String(v)))).toBe(false);
  });
});
