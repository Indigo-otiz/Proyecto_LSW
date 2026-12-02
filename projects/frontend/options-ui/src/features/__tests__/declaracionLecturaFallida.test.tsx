// v2-integridad-estrategia-propia-cartera · [EPC-UI-01], [EPC-UI-02]. Hook compartido por los Modos 1 y 2 con una lectura
// de cartera que falla: la causa es específica y (rev. 5) el análisis nunca aporta una aceptación CSP; la tendencia CC
// recibida conserva su fecha original.
// Sin red: el cliente de API es un doble explícito.
import React from 'react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { act, cleanup, render, screen } from '@testing-library/react';
import type { AccountAnalysisResult } from '../../services/api';

const state: { reply: AccountAnalysisResult } = { reply: { ok: false, kind: 'SESSION_MISSING_OR_EXPIRED', status: 401 } };
const readClassified = vi.fn(async (): Promise<AccountAnalysisResult> => state.reply);
vi.mock('../../context/AppContext', () => ({
  useApp: () => ({
    api: { readAccountAnalysisEvidence: readClassified }, datastore: 'POSTGRES_SUPABASE', broker: 'ALPACA_PAPER',
    userProfile: { globalUserId: 'u', brokerAccounts: [{ id: 'alpaca-1', broker: 'ALPACA_PAPER', accountNumber: 'PA987654' }] },
  }),
}));
import { useAccountAnalysisInputs } from '../screener/accountAnalysisInputs';

const NOW = '2026-11-20T00:00:00.000Z';
let hook: ReturnType<typeof useAccountAnalysisInputs>;
function Probe() {
  hook = useAccountAnalysisInputs({ now: () => NOW });
  return <>{hook.renderControls('CASH_SECURED_PUT')}{hook.renderOwnStatus({ strategy: 'CASH_SECURED_PUT', symbol: 'MSFT' })}</>;
}
afterEach(() => { cleanup(); readClassified.mockClear(); state.reply = { ok: false, kind: 'SESSION_MISSING_OR_EXPIRED', status: 401 }; });

describe('lectura de cartera fallida (rev. 5)', () => {
  it('7. lectura fallida ante un 401: sin cifras, con la causa; sin aceptación CSP ni tendencia declarada (rev. 7)', async () => {
    render(<Probe />);
    let out: Awaited<ReturnType<typeof hook.load>> | undefined;
    await act(async () => { out = await hook.load('AAPL'); });
    expect(readClassified).toHaveBeenCalledWith('alpaca-1', 'AAPL');
    expect(out?.read).toBeNull();
    expect(out?.evidence.willingToOwn).toBeNull();
    expect(hook.observations('AAPL')).toBeUndefined(); // [D1-05] la tendencia CC la calcula el proveedor con las velas
    expect(out?.evidence).toMatchObject({ availableCash: null, availableShares: null, averageCostPerShare: null });
    expect(out?.evidence.unavailableReason).toContain('La sesión falta o venció');
    expect(screen.getByTestId('account-read-status').textContent).toContain('Lectura de cartera no disponible: La sesión falta o venció');
  });

  it('8/9. 400 del servidor sin firma: causa específica, sin aceptación inventada ni secretos', async () => {
    state.reply = { ok: false, kind: 'SERVER_WITHOUT_SESSION_SIGNING', status: 400 };
    render(<Probe />);
    let out: Awaited<ReturnType<typeof hook.load>> | undefined;
    await act(async () => { out = await hook.load('MSFT'); });
    expect(out?.evidence.willingToOwn).toBeNull();
    expect(out?.evidence.unavailableReason).toContain('SESSION_SIGNING_KEY');
    expect(screen.getByTestId('account-read-status').textContent).not.toMatch(/Bearer|token=|secret/i);
  });

  it('el hook no admite declaraciones recibidas: ninguna aceptación ni tendencia viaja entre modos (rev. 7)', async () => {
    render(<Probe />);
    let out: Awaited<ReturnType<typeof hook.load>> | undefined;
    await act(async () => { out = await hook.load('AAPL'); });
    expect(out?.evidence.willingToOwn).toBeNull();
    expect('activation' in hook).toBe(false);
    expect('declarationSnapshot' in hook).toBe(false);
  });

  it('14. lectura válida con campos vacíos: causa por campo con la limitación legible (AAE-04)', async () => {
    state.reply = { ok: true, data: {
      evidence: { snapshotId: 's', accountId: 'alpaca-1', symbol: 'AAPL', currency: 'USD', origin: 'CONNECTED_ACCOUNT', cashBasis: 'BROKER',
        availableCash: { value: null, source: 'MIN_ALPACA_PAPER_CASH_AND_OPTIONS_BUYING_POWER', observedAt: NOW },
        availableShares: { value: null, source: 'ALPACA_PAPER_QTY_AVAILABLE', observedAt: NOW },
        averageCostPerShare: { value: null, source: 'ALPACA_PAPER_AVG_ENTRY_PRICE', observedAt: NOW }, willingToOwn: null },
      portfolio: { ownedShares: 300, committedShares: null, averageCostPerShare: null, freeCash: null },
      limitations: ['OPEN_ORDER_COMMITMENTS_NOT_NORMALIZED'], source: 'ALPACA_PAPER_BROKER_RESPONSE', observedAt: NOW } };
    render(<Probe />);
    let out: Awaited<ReturnType<typeof hook.load>> | undefined;
    await act(async () => { out = await hook.load('AAPL'); });
    expect(out?.read).not.toBeNull();
    expect(out?.evidence.availableShares?.value).toBeNull(); // 300 en propiedad nunca sustituyen a las libres
    expect(out?.evidence.unavailableReason).toContain('hay órdenes abiertas en la cuenta');
    expect(screen.getByTestId('account-read-status').textContent).toContain('Sin valor del broker para availableCash, availableShares, averageCostPerShare');
  });
});
