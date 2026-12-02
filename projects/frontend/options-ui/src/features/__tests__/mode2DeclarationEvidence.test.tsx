// Rev. 5: Modo 2 evalúa Estrategia propia con la cuenta de la sesión sin activación previa. El análisis nunca aporta la
// aceptación CSP (willingToOwn null ⇒ EP-10 pendiente), ni siquiera si llega una declaración CSP antigua; sin cuenta con
// lector, la causa es la cuenta. Sin red: cuenta, mercado y feeds son dobles.
import React from 'react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { cleanup, render, screen, waitFor } from '@testing-library/react';

vi.mock('lightweight-charts', async () => (await import('./mockLightweightCharts')).lightweightChartsMock);

const h = vi.hoisted(() => ({ broker: 'ALPACA_PAPER', accounts: [{ id: 'alpaca-1', broker: 'ALPACA_PAPER', accountNumber: 'PA987654' }] as Array<{ id: string; broker: string; accountNumber: string }> }));
const readEvidence = vi.fn(async (_id: string, symbol: string) => ({
  evidence: { snapshotId: 's', accountId: 'a', symbol, currency: 'USD', origin: 'CONNECTED_ACCOUNT', cashBasis: 'BROKER',
    availableCash: { value: 72500, source: 'MIN_ALPACA_PAPER_CASH_AND_OPTIONS_BUYING_POWER', observedAt: '2026-11-10T20:59:30.000Z' },
    availableShares: { value: 0, source: 'ALPACA_PAPER_QTY_AVAILABLE', observedAt: '2026-11-10T20:59:30.000Z' },
    averageCostPerShare: { value: null, source: 'ALPACA_PAPER_AVG_ENTRY_PRICE', observedAt: '2026-11-10T20:59:30.000Z' }, willingToOwn: null },
  portfolio: {}, commitments: { status: 'COMPLETE' }, source: 'ALPACA_PAPER_BROKER_RESPONSE', limitations: [], observedAt: '2026-11-10T20:59:30.000Z',
  authorization: 'ANALYSIS_ONLY_NOT_ORDER_PREFLIGHT',
}));
vi.mock('../../context/AppContext', () => ({
  useApp: () => ({
    api: { getAccountAnalysisEvidence: readEvidence, getCoreFeeds: async () => null }, datastore: 'POSTGRES_SUPABASE', broker: h.broker,
    userProfile: { globalUserId: 'u', brokerAccounts: h.accounts },
  }),
}));

import { AssetDetailMode2 } from '../screener/AssetDetailMode2';
import { LocalCoreEvaluationProvider, type CoreEvaluationRequest } from '../confluence/coreProvider';
import { CORE_IDS } from '../confluence/confluenceTypes';
import { bundleFixture } from './helpers';

// Activación CSP de AAPL de la sesión: su propietario es la persona, la cuenta de la sesión y el almacén.
const spy = () => { const real = new LocalCoreEvaluationProvider(); return { id: real.id, evaluate: vi.fn((r: CoreEvaluationRequest) => real.evaluate(r)) }; };
const loadMarket = async (s: string) => { const b = bundleFixture(s); return { ...b, chain: b.chain.map((row) => ({ ...row, quoteObservedAt: '2026-11-10T20:59:00.000Z' })) }; };
afterEach(() => { cleanup(); readEvidence.mockClear(); h.broker = 'ALPACA_PAPER'; });

describe('Estrategia propia en Modo 2 sin activación (rev. 5)', () => {
  // Primero el caso sin lector: así ninguna evaluación pendiente de otra prueba puede atribuirse a él.
  it('sin cuenta con lector (Webull activa): la causa es la cuenta, no la declaración', async () => {
    h.broker = 'WEBULL_PAPER';
    h.accounts = [{ id: 'webull-1', broker: 'WEBULL_PAPER', accountNumber: 'WB123456' }];
    try {
      const provider = spy();
      render(<AssetDetailMode2 initialSymbol="AAPL" initialEnabled={CORE_IDS} loadMarket={loadMarket} provider={provider} now={() => '2026-11-10T21:00:00.000Z'} />);
      await waitFor(() => expect(screen.getByTestId('core-grid')).toBeDefined(), { timeout: 15000 });
      expect(readEvidence).not.toHaveBeenCalled();
      expect(screen.getByTestId('own-ep10-pending').textContent).toContain('es una condición de la orden');
      expect(screen.getByTestId('ev-ESTRATEGIA_PROPIA-EP-12.issue.account').querySelector('[data-ev="value"]')!.textContent).toBe('No proporcionado');
      expect(screen.getByTestId('mode2-own-strategy-reader').textContent).toContain('no tiene lector de cartera');
    } finally { h.accounts = [{ id: 'alpaca-1', broker: 'ALPACA_PAPER', accountNumber: 'PA987654' }]; }
  }, 30000);

  it('con cuenta Alpaca: la cuenta se lee para el activo evaluado, las demás reglas se evalúan y EP-10 queda pendiente', async () => {
    const provider = spy();
    render(<AssetDetailMode2 initialSymbol="AAPL" initialEnabled={CORE_IDS} loadMarket={loadMarket} provider={provider} now={() => '2026-11-10T21:00:00.000Z'} />);
    await waitFor(() => expect(provider.evaluate).toHaveBeenCalled(), { timeout: 15000 });
    const req = provider.evaluate.mock.calls.map(([r]) => r).find((r) => !r.only || r.only.includes('ESTRATEGIA_PROPIA'))!;
    expect(readEvidence).toHaveBeenCalledWith('alpaca-1', 'AAPL');
    // Una declaración CSP recibida (rev. 4) NO se convierte en aceptación: no se inventa USER_INPUT.
    expect(req.accountEvidence?.willingToOwn).toBeNull();
    expect(req.accountEvidence?.availableCash).toMatchObject({ value: 72500 });
    await waitFor(() => expect(screen.getByTestId('core-grid')).toBeDefined(), { timeout: 15000 });
    // la caja del broker se evalúa (no hay issue de cuenta); solo la disposición queda pendiente
    expect(screen.queryByTestId('ev-ESTRATEGIA_PROPIA-EP-12.issue.account')).toBeNull();
    expect(screen.getByTestId('own-ep10-pending')).toBeDefined();
  }, 30000);
});
