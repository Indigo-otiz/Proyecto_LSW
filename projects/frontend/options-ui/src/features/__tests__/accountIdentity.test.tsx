import React from 'react';
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { render, screen, fireEvent, waitFor } from '@testing-library/react';

vi.mock('lightweight-charts', async () => (await import('./mockLightweightCharts')).lightweightChartsMock);

import { AppProvider } from '../../context/AppContext';
import { ApiClient } from '../../services/api';
import { OrderPreviewModal } from '../screener/OrderPreviewModal';
import { StrategyRecommenderMode3 } from '../screener/StrategyRecommenderMode3';

const DEMO_ID = 'a0eebc99-9c0b-4ef8-bb6d-6bb9bd380a11';
const summary = (accountId: unknown) => ({
  success: true,
  data: { accountId, broker: 'ALPACA', accountNumber: 'X', totalCashCents: 5_000_000, reservedCollateralCents: 0, availableFreeCashCents: 5_000_000 },
});

/** Synthetic broker-boundary fixture, never a claim of a real account or broker response. */
const analysisSummary = (accountId: unknown, symbol = 'AAPL', cashBasis = 'BROKER') => ({
  status: 'success',
  data: {
    evidence: {
      snapshotId: 'SYNTHETIC_READ', accountId, symbol, currency: 'USD', origin: 'CONNECTED_ACCOUNT', cashBasis,
      availableShares: { value: 0, source: 'TEST_BROKER_FIXTURE', observedAt: '2026-11-10T21:00:00.000Z' },
      averageCostPerShare: { value: null, source: 'TEST_BROKER_FIXTURE', observedAt: '2026-11-10T21:00:00.000Z' },
      availableCash: { value: 50000, source: 'TEST_BROKER_FIXTURE', observedAt: '2026-11-10T21:00:00.000Z' },
      willingToOwn: null,
    },
    portfolio: { ownedShares: 0, committedShares: 0, averageCostPerShare: null, freeCash: 50000 },
    limitations: ['Saldo consultado al broker en fixture sintético, solo lectura.'],
    source: 'TEST_BROKER_FIXTURE', observedAt: '2026-11-10T21:00:00.000Z',
  },
});

/** Emula el backend real: una cuenta desconocida recibe 200 con los datos de la cuenta de demostración (C-1). */
function stubBackend(opts: { known?: string[]; omitId?: boolean; foreignId?: string; status?: number } = {}) {
  const known = opts.known ?? [];
  vi.stubGlobal('fetch', vi.fn(async (url: string) => {
    const u = String(url);
    const m = u.match(/\/accounts\/([^/]+)\/cash/);
    if (m) {
      const requested = decodeURIComponent(m[1]!);
      if (opts.status) return new Response(JSON.stringify({ success: false, error: { message: 'boom' } }), { status: opts.status });
      if (opts.omitId) return new Response(JSON.stringify(summary(undefined)), { status: 200 });
      if (opts.foreignId) return new Response(JSON.stringify(summary(opts.foreignId)), { status: 200 });
      return new Response(JSON.stringify(summary(known.includes(requested) ? requested : DEMO_ID)), { status: 200 });
    }
    if (u.includes('/portfolio/positions/')) return new Response(JSON.stringify({ success: true, data: [] }), { status: 200 });
    return new Response('{}', { status: 503 });
  }));
}
beforeEach(() => localStorage.clear());
afterEach(() => vi.unstubAllGlobals());

describe('C-1 · getAccountCashStrict exige la identidad exacta de la cuenta', () => {
  const api = new ApiClient();

  it('cuenta válida: devuelve el saldo del libro', async () => {
    stubBackend({ known: ['acc-1'] });
    const r = await api.getAccountCashStrict('acc-1');
    expect(r).toEqual({ available: true, totalCashUSD: 50_000, reservedCollateralUSD: 0, freeCashUSD: 50_000, cashSource: 'DEFAULT' }); // sin procedencia informada: DEFAULT, nunca BROKER
  });

  it('cuenta inexistente: el 200 con la cuenta de demostración se rechaza', async () => {
    stubBackend();
    const r = await api.getAccountCashStrict('cuenta-inexistente-999');
    expect(r.available).toBe(false);
    expect((r as { reason: string }).reason).toContain('otra cuenta');
  });

  it('respuesta sin identificador: no disponible', async () => {
    stubBackend({ omitId: true });
    const r = await api.getAccountCashStrict('acc-1');
    expect(r.available).toBe(false);
    expect((r as { reason: string }).reason).toContain('no identifica');
  });

  it('respuesta de otra cuenta (o con identificador inválido): no disponible', async () => {
    stubBackend({ foreignId: 'acc-2' });
    expect((await api.getAccountCashStrict('acc-1')).available).toBe(false);
    stubBackend({ foreignId: 'ACC-1' }); // comparación exacta, sensible a mayúsculas
    expect((await api.getAccountCashStrict('acc-1')).available).toBe(false);
    vi.stubGlobal('fetch', vi.fn(async () => new Response(JSON.stringify(summary(42)), { status: 200 })));
    expect((await api.getAccountCashStrict('acc-1')).available).toBe(false);
  });

  it('error HTTP: no disponible con el motivo del endpoint', async () => {
    stubBackend({ status: 500 });
    const r = await api.getAccountCashStrict('acc-1');
    expect(r).toEqual({ available: false, reason: 'boom' });
  });
});

describe('C-1 · el Modo 3 no recomienda con el saldo de otra cuenta', () => {
  const mount = (id: string) =>
    render(
      <AppProvider>
        <StrategyRecommenderMode3 accountsOverride={[{ id, alias: 'Paper', broker: 'ALPACA_PAPER' }]} />
      </AppProvider>,
    );

  it('cuenta inexistente -> PORTFOLIO_UNAVAILABLE, sin CSP viable y sin previsualización', async () => {
    stubBackend();
    mount('cuenta-inexistente-999');
    fireEvent.change(screen.getByLabelText(/Strike CSP/i), { target: { value: '150' } });
    fireEvent.click(screen.getByText('Evaluar cartera'));
    await waitFor(() => expect(screen.getByTestId('snapshot-reasons')).toBeDefined());
    expect(screen.getByTestId('snapshot-reasons').textContent).toContain('otra cuenta');
    expect(screen.getAllByText('PORTFOLIO_UNAVAILABLE').length).toBeGreaterThan(0);
    expect(screen.queryByText(/Cash-Secured Put viable/)).toBeNull();
    expect(screen.queryByText('Libro de efectivo de la plataforma')).toBeNull();
    const preview = screen.queryByText('Ver parámetros (solo lectura)') as HTMLButtonElement | null;
    if (preview) expect(preview.disabled).toBe(true);
  });

  it('cuenta existente: se usa el libro y se rotula como libro de la plataforma, no como saldo del broker', async () => {
    stubBackend({ known: ['acc-1'] });
    mount('acc-1');
    fireEvent.click(screen.getByText('Evaluar cartera'));
    await waitFor(() => expect(screen.getByText('Libro de efectivo de la plataforma')).toBeDefined());
    expect(screen.getByTestId('connected-note').textContent).toContain('no es un saldo verificado del broker');
  });
});

describe('R-1 · saldo sintético del backend (cuenta existente con saldo 0 que recibe 25 000 USD)', () => {
  // Emula el backend: accountId idéntico al solicitado, pero el libro trae un saldo por defecto en lugar de 0.
  const syntheticBackend = () =>
    vi.stubGlobal('fetch', vi.fn(async (url: string) => {
      const u = String(url);
      if (u.includes('/accounts/')) {
        return new Response(JSON.stringify({ success: true, data: { accountId: 'db-zero-1', broker: 'IBKR', accountNumber: 'DU0', totalCashCents: 2_500_000, reservedCollateralCents: 0, availableFreeCashCents: 2_500_000 } }), { status: 200 });
      }
      if (u.includes('/portfolio/positions/')) return new Response(JSON.stringify({ success: true, data: [] }), { status: 200 });
      return new Response('{}', { status: 503 });
    }));

  const evaluate = async () => {
    syntheticBackend();
    render(
      <AppProvider>
        <StrategyRecommenderMode3 accountsOverride={[{ id: 'db-zero-1', alias: 'DB cero', broker: 'IBKR_GATEWAY' }]} />
      </AppProvider>,
    );
    fireEvent.change(screen.getByLabelText('Strike CSP'), { target: { value: '150' } });
    fireEvent.change(screen.getByLabelText('Prima'), { target: { value: '2.5' } });
    fireEvent.change(screen.getByLabelText('Vencimiento'), { target: { value: '2026-12-18' } });
    fireEvent.click(screen.getByText('Evaluar cartera'));
    await waitFor(() => expect(screen.getByTestId('headline')).toBeDefined());
  };

  it('no afirma "CSP viable" ni usa indicadores verdes: es una estimación educativa del libro interno', async () => {
    await evaluate();
    const headline = screen.getByTestId('headline').textContent ?? '';
    expect(headline).toContain('Estimación educativa');
    expect(headline).toContain('NO verificado con el broker');
    expect(headline).not.toMatch(/viable|suficiente/i);
    const rec = screen.getByTestId('recommendation');
    expect(rec.textContent).toContain('ESTIMACIÓN EDUCATIVA');
    expect(rec.textContent).toContain('no verificada');
    expect(rec.querySelectorAll('[class*="ss-gain"]').length).toBe(0);
    expect(screen.getByTestId('snapshot-reasons').textContent).toContain('NO está verificado con el broker');
  });

  it('la previsualización conserva solo lectura y no declara colateral suficiente', async () => {
    await evaluate();
    fireEvent.click(screen.getByText('Ver parámetros (solo lectura)'));
    const text = screen.getByTestId('preview-sufficiency').textContent ?? '';
    expect(text).toContain('ESTIMACIÓN EDUCATIVA');
    expect(text).toContain('libro interno PAPER');
    expect(text).toContain('no valida que el broker disponga del colateral');
    expect(text).not.toMatch(/Colateral (suficiente|insuficiente)/);
  });

  it('el modal sin procedencia informada (valor por omisión) tampoco valida fondos', () => {
    const params = { strategyType: 'CASH_SECURED_PUT' as const, underlyingSymbol: 'AAPL', optionSymbol: 'AAPL261218P00150000', strikePriceUSD: 150, expirationDate: '2026-12-18', limitPriceUSD: 2.5, contractsCount: 1, estimatedCollateralUSD: 15000 };
    render(<OrderPreviewModal isOpen onClose={() => {}} params={params} freeBuyingPowerUSD={25000} />);
    expect(screen.getByTestId('preview-sufficiency').textContent).toContain('sin procedencia verificada');
    expect(screen.getByTestId('preview-sufficiency').textContent).not.toMatch(/Colateral suficiente/);
  });

  it('no hay heurística por importe: 25 000 y 31 337 se tratan igual (siempre estimación del libro)', async () => {
    vi.stubGlobal('fetch', vi.fn(async (url: string) => String(url).includes('/accounts/')
      ? new Response(JSON.stringify({ success: true, data: { accountId: 'x1', broker: 'A', accountNumber: 'X', totalCashCents: 3_133_700, reservedCollateralCents: 0, availableFreeCashCents: 3_133_700 } }), { status: 200 })
      : new Response(JSON.stringify({ success: true, data: [] }), { status: 200 })));
    render(<AppProvider><StrategyRecommenderMode3 accountsOverride={[{ id: 'x1', alias: 'X', broker: 'ALPACA_PAPER' }]} /></AppProvider>);
    fireEvent.change(screen.getByLabelText('Strike CSP'), { target: { value: '150' } });
    fireEvent.click(screen.getByText('Evaluar cartera'));
    await waitFor(() => expect(screen.getByTestId('headline')).toBeDefined());
    expect(screen.getByTestId('headline').textContent).toContain('Estimación educativa');
  });
});

describe('analysis-evidence: identidad exacta y origen financiero', () => {
  const api = new ApiClient();
  const reply = (payload: unknown) => vi.stubGlobal('fetch', vi.fn(async () =>
    new Response(JSON.stringify(payload), { status: 200 })));
  it('acepta solo la cuenta/símbolo solicitado y mantiene la fecha original', async () => {
    reply(analysisSummary('acc-1'));
    const result = await api.getAccountAnalysisEvidence('acc-1', 'AAPL');
    expect(result?.evidence.accountId).toBe('acc-1');
    expect(result?.evidence.availableCash?.observedAt).toBe('2026-11-10T21:00:00.000Z');
    expect(vi.mocked(fetch).mock.calls[0]?.[1]).toMatchObject({ cache: 'no-store' });
    for (const id of ['acc-2', 'ACC-1', undefined, 42]) {
      reply(analysisSummary(id));
      expect(await api.getAccountAnalysisEvidence('acc-1', 'AAPL')).toBeNull();
    }
    reply(analysisSummary('acc-1', 'MSFT'));
    expect(await api.getAccountAnalysisEvidence('acc-1', 'AAPL')).toBeNull();
  });
  it.each(['PLATFORM_LEDGER', 'DEFAULT', 'USER_INPUT'])('no promueve %s a BROKER aunque el envoltorio tenga la identidad correcta', async (basis) => {
    reply(analysisSummary('acc-1', 'AAPL', basis));
    expect(await api.getAccountAnalysisEvidence('acc-1', 'AAPL')).toBeNull();
  });
});
