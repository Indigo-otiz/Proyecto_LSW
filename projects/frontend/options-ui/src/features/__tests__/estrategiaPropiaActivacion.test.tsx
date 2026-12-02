// v2-integridad-estrategia-propia-cartera · rev. 5 — Pruebas de aceptación de Estrategia propia SIN activación: el core se
// incluye como cualquier otro, usa el símbolo y el contrato analizados y la cuenta de la sesión, y el análisis nunca aporta
// la aceptación CSP (EP-10.willingToOwn queda pendiente hasta la confirmación de la orden).
// Sin red ni cuentas reales: el cliente de API es el real (defaultApiClient) sobre un `fetch` doble que registra cada URL;
// mercado y cores son SINTÉTICOS. Estas pruebas no acreditan conectividad con ningún broker.
import React from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';

vi.mock('lightweight-charts', async () => (await import('./mockLightweightCharts')).lightweightChartsMock);

type Account = { id: string; broker: string; accountNumber: string; alias?: string };
const session = { broker: 'ALPACA_PAPER', sessionAccountId: null as string | null, accounts: [] as Account[] };
vi.mock('../../context/AppContext', async () => {
  const { defaultApiClient } = await import('../../services/api');
  return {
    useApp: () => ({
      api: defaultApiClient, datastore: 'POSTGRES_SUPABASE', broker: session.broker, sessionAccountId: session.sessionAccountId,
      userProfile: { globalUserId: 'u', brokerAccounts: session.accounts },
    }),
  };
});

import type { CoreStrategy } from '@sixseven/contracts';
import { defaultApiClient } from '../../services/api';
import { OpportunityScreenerMode1 } from '../screener/OpportunityScreenerMode1';
import { AssetDetailMode2 } from '../screener/AssetDetailMode2';
import { StrategyRecommenderMode3 } from '../screener/StrategyRecommenderMode3';
import { LocalCoreEvaluationProvider, type CoreEvaluationRequest } from '../confluence/coreProvider';
import { CORE_IDS } from '../confluence/confluenceTypes';
import { OWN_ANALYSIS_ONLY, OWN_EP10_CSP_PENDING } from '../screener/accountAnalysisInputs';
import { bundleFixture } from './helpers';

const T1 = '2026-11-10T20:30:00.000Z';
const T2 = '2026-11-10T21:00:00.000Z';
const READ_AT = '2026-11-10T20:59:30.000Z';
const ALPACA: Account = { id: 'alpaca-1', broker: 'ALPACA_PAPER', accountNumber: 'PA987654', alias: 'alpaca-1' };
const ALPACA_2: Account = { id: 'alpaca-2', broker: 'ALPACA_PAPER', accountNumber: 'PA555555', alias: 'alpaca-2' };
const WEBULL: Account = { id: 'webull-1', broker: 'WEBULL_PAPER', accountNumber: 'WB123456', alias: 'webull-1' };
const IBKR: Account = { id: 'ibkr-1', broker: 'IBKR_GATEWAY', accountNumber: 'DU111111', alias: 'ibkr-1' };
const owner = (accountId: string) => `u|${accountId}|POSTGRES_SUPABASE`;

/** Respuesta del lector de análisis (forma de `GET /auth/accounts/:id/analysis-evidence`). */
let portfolio: { cash: number | null; shares: number | null; cost: number | null; limitations: string[] };
let urls: string[] = [];
const analysisUrls = () => urls.filter((u) => u.includes('/analysis-evidence'));
const ORDER_URL = /order|intent|transmit|submit|journal|\/cash/i;

beforeEach(() => {
  session.broker = 'ALPACA_PAPER'; session.sessionAccountId = null; session.accounts = [ALPACA];
  portfolio = { cash: 72_500, shares: 0, cost: null, limitations: [] };
  urls = [];
  localStorage.clear(); sessionStorage.clear();
  vi.stubGlobal('fetch', vi.fn(async (input: string) => {
    const url = String(input);
    urls.push(url);
    if (url.includes('/analysis-evidence')) {
      const accountId = url.match(/accounts\/([^/]+)\/analysis-evidence/)![1];
      const symbol = new URL(url, 'http://x').searchParams.get('symbol')!;
      return new Response(JSON.stringify({ status: 'success', data: {
        evidence: { snapshotId: 's', accountId, symbol, currency: 'USD', origin: 'CONNECTED_ACCOUNT', cashBasis: 'BROKER',
          availableCash: { value: portfolio.cash, source: 'MIN_ALPACA_PAPER_CASH_AND_OPTIONS_BUYING_POWER', observedAt: READ_AT },
          availableShares: { value: portfolio.shares, source: 'ALPACA_PAPER_QTY_AVAILABLE', observedAt: READ_AT },
          averageCostPerShare: { value: portfolio.cost, source: 'ALPACA_PAPER_AVG_ENTRY_PRICE', observedAt: READ_AT }, willingToOwn: null },
        portfolio: {}, limitations: portfolio.limitations, source: 'ALPACA_PAPER_BROKER_RESPONSE', observedAt: READ_AT,
        authorization: 'ANALYSIS_ONLY_NOT_ORDER_PREFLIGHT' } }), { status: 200 });
    }
    return new Response('{}', { status: 503 });
  }));
});
afterEach(() => { cleanup(); vi.unstubAllGlobals(); vi.restoreAllMocks(); });

const spy = () => {
  const real = new LocalCoreEvaluationProvider();
  return { id: real.id, evaluate: vi.fn((r: CoreEvaluationRequest) => real.evaluate(r)) };
};
type Spy = ReturnType<typeof spy>;
/** Última evaluación que incluyó ESTRATEGIA_PROPIA (opcionalmente para un símbolo): petición y resultado de C02. */
const c02 = async (provider: Spy, symbol?: string) => {
  const calls = provider.evaluate.mock.calls.map(([r], i) => ({ r, i }))
    .filter(({ r }) => (!r.only || r.only.includes('ESTRATEGIA_PROPIA')) && (!symbol || r.symbol === symbol));
  const last = calls.at(-1)!;
  const results = await provider.evaluate.mock.results[last.i]!.value as Array<{ coreId: string; status: string; evidence: Array<{ metric: string; interpretation: string; observedValue: unknown }>; limitations: string[] }>;
  return { request: last.r, result: results.find((x) => x.coreId === 'ESTRATEGIA_PROPIA')! };
};
const rule = (result: Awaited<ReturnType<typeof c02>>['result'], metric: string) => result.evidence.find((e) => e.metric === metric);
const ownAsked = (provider: Spy) => provider.evaluate.mock.calls.some(([r]) => !r.only || r.only.includes('ESTRATEGIA_PROPIA'));
const loadMarket = async (s: string) => { const b = bundleFixture(s); return { ...b, chain: b.chain.map((row) => ({ ...row, quoteObservedAt: '2026-11-10T20:59:00.000Z' })) }; };

// ---- Modo 1 ----
const m1Box = () => screen.getByLabelText('Incluir Estrategia propia') as HTMLInputElement;
function mountMode1(symbols: string, extra: Partial<React.ComponentProps<typeof OpportunityScreenerMode1>> = {}) {
  const provider = spy();
  render(<OpportunityScreenerMode1 loadMarket={async (s: string) => bundleFixture(s)} provider={provider} now={() => T1} {...extra} />);
  fireEvent.change(screen.getByLabelText('Nombre de watchlist'), { target: { value: 'W' } });
  fireEvent.change(screen.getByLabelText('Símbolos de watchlist'), { target: { value: symbols } });
  fireEvent.click(screen.getByText('Guardar watchlist'));
  fireEvent.change(screen.getByLabelText('Confluencia mínima'), { target: { value: '0' } });
  return provider;
}
const scan = async () => {
  fireEvent.click(screen.getByText('Iniciar escaneo'));
  await waitFor(() => expect(screen.getByTestId('scan-status').textContent).toContain('COMPLETE'), { timeout: 15000 });
};

// ---- Modo 2 ----
const m2Box = () => screen.getByLabelText('Activar Estrategia propia') as HTMLInputElement;
function mountMode2(symbol: string, strategy: CoreStrategy = 'CASH_SECURED_PUT', extra: Partial<React.ComponentProps<typeof AssetDetailMode2>> = {}) {
  const provider = spy();
  const view = render(<AssetDetailMode2 initialSymbol={symbol} initialStrategy={strategy} loadMarket={loadMarket} provider={provider} now={() => T2} {...extra} />);
  return { provider, view };
}
const evaluated = async (provider: Spy) => waitFor(() => expect(ownAsked(provider)).toBe(true), { timeout: 15000 });

describe('Aceptación rev. 5 · símbolo y contrato automáticos, sin activación', () => {
  it('1. Modo 1: sin símbolos manuales, alcance ni acción; incluir el core evalúa cada oportunidad con su símbolo', async () => {
    const provider = mountMode1('AAPL MSFT NVDA');
    expect(screen.queryByLabelText('Símbolo de la declaración manual')).toBeNull();
    expect(screen.queryByRole('textbox', { name: /declaraci/i })).toBeNull();
    expect(screen.queryByTestId('own-scope-count')).toBeNull();
    expect(screen.queryByRole('button', { name: /Activar Estrategia propia/ })).toBeNull();
    expect(m1Box().checked).toBe(true); // [M1UX-05] rev. 9: inicia seleccionada
    await scan();
    for (const sym of ['AAPL', 'MSFT', 'NVDA']) {
      const { request } = await c02(provider, sym);
      expect(request.symbol).toBe(sym);
      expect(request.option?.symbol).toBeTruthy(); // el contrato de la oportunidad
      expect(request.accountEvidence?.availableCash?.value).toBe(72_500);
      expect(request.accountEvidence?.willingToOwn).toBeNull();
    }
    expect(analysisUrls().map((u) => new URL(u, 'http://x').searchParams.get('symbol')).sort()).toEqual(['AAPL', 'MSFT', 'NVDA']);
  });

  it('2. Modo 2: el activo y el contrato elegidos; la aceptación queda para la orden y no decide el resultado', async () => {
    const { provider } = mountMode2('AAPL');
    expect(screen.getByTestId('own-auto-scope').textContent).toContain('Evalúa AAPL con el contrato seleccionado');
    expect(screen.getByTestId('own-ep10-pending').textContent).toBe(OWN_EP10_CSP_PENDING);
    expect(m2Box().checked).toBe(true); // [M2UX-06] rev. 9: inicia seleccionada también en la entrada directa
    await evaluated(provider);
    const { request, result } = await c02(provider);
    expect(request.symbol).toBe('AAPL');
    expect(request.accountEvidence?.willingToOwn).toBeNull();
    expect(rule(result, 'EP-07.availableCash')?.interpretation).not.toBe('UNAVAILABLE'); // la caja del broker se evalúa
    // [EP-10]/[EP-11] rev. 6: la aceptación es informativa (sin outcome) y el estado lo deciden solo las reglas financieras.
    const acceptance = rule(result, 'EP-10.willingToOwn');
    expect(acceptance?.observedValue).toBe('NOT_PROVIDED');
    expect(acceptance && 'outcome' in acceptance).toBe(false);
    expect(result.evidence.some((e) => e.metric === 'EP-12.issue.account.value.willingToOwn')).toBe(false);
    const outcomes = result.evidence.flatMap((e) => { const o = (e as { outcome?: string }).outcome; return o ? [o] : []; });
    const incomplete = outcomes.includes('UNAVAILABLE') || result.evidence.some((e) => e.metric.startsWith('EP-12.issue.'));
    expect(result.status).toBe(incomplete ? 'UNAVAILABLE' : outcomes.every((o) => o === 'PASS' || o === 'NOT_APPLICABLE') ? 'PASS' : 'FAIL');
  });

  it('3. Ninguna aceptación USER_INPUT registrada al incluir ni al escanear (no existe canal de declaración)', async () => {
    const provider = mountMode1('AAPL');
    await scan();
    expect(ownAsked(provider)).toBe(true);
    expect((await c02(provider)).request.accountEvidence?.willingToOwn).toBeNull();
  });

  it('4. Quitar el core: deja de participar y no queda nada registrado', async () => {
    const provider = mountMode1('AAPL');
    expect(m1Box().checked).toBe(true);
    fireEvent.click(m1Box());
    expect(m1Box().checked).toBe(false);
    await scan();
    expect(ownAsked(provider)).toBe(false);
  });

  it('5. Cambio de símbolo en Modo 2 (AAPL → MSFT): sigue incluida y evalúa el nuevo activo', async () => {
    const { provider } = mountMode2('AAPL', 'CASH_SECURED_PUT', { initialEnabled: CORE_IDS, autoLoad: false });
    fireEvent.change(screen.getByLabelText('Ticker'), { target: { value: 'MSFT' } });
    expect(m2Box().checked).toBe(true);
    expect(screen.getByTestId('own-auto-scope').textContent).toContain('Evalúa MSFT');
    fireEvent.click(screen.getByRole('button', { name: 'Evaluar' }));
    await evaluated(provider);
    expect((await c02(provider)).request.symbol).toBe('MSFT');
  });

  it('6. Cambio CSP → CC en Modo 2: sigue incluida; la tendencia CC es automática con las velas diarias ([D1-05])', async () => {
    const { provider } = mountMode2('AAPL', 'CASH_SECURED_PUT', { initialEnabled: CORE_IDS, autoLoad: false });
    fireEvent.change(screen.getByLabelText('Estrategia'), { target: { value: 'COVERED_CALL' } });
    expect(m2Box().checked).toBe(true);
    expect(screen.queryByLabelText('Tendencia CC manual')).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: 'Evaluar' }));
    await evaluated(provider);
    const { request, result } = await c02(provider);
    expect(request.strategyObservations).toBeUndefined(); // ninguna tendencia declarada
    expect(['NEUTRAL', 'SLIGHTLY_BULLISH', 'OTHER']).toContain(rule(result, 'EP-10.trend')?.observedValue);
  });

  it('7. Cambio de universo en Modo 1: la inclusión se conserva (no hay alcance que revalidar)', () => {
    mountMode1('AAPL');
    fireEvent.change(screen.getByLabelText('Universo'), { target: { value: '__TECH__' } });
    expect(m1Box().checked).toBe(true);
    expect(screen.queryByTestId('own-strategy-notice')).toBeNull();
  });

  it('9 y 19. Modo 1 → Modo 2: se transfiere la selección; ninguna aceptación viaja entre modos', async () => {
    const onSelect = vi.fn();
    mountMode1('AAPL', { onSelectOpportunity: onSelect as never });
    await scan();
    fireEvent.click(screen.getByRole('button', { name: 'Analizar AAPL en Modo 2' }));
    expect(onSelect.mock.calls[0]![2]).toBeUndefined();
    cleanup();
    const { provider } = mountMode2('AAPL', 'CASH_SECURED_PUT', { initialEnabled: onSelect.mock.calls[0]![1].enabled });
    expect(m2Box().checked).toBe(true);
    await evaluated(provider);
    expect((await c02(provider)).request.accountEvidence?.willingToOwn).toBeNull();
  });

  it('10. Modo 2 no admite activaciones recibidas: ninguna aceptación viaja entre modos', async () => {
    const { provider } = mountMode2('MSFT', 'CASH_SECURED_PUT', { initialEnabled: CORE_IDS });
    await evaluated(provider);
    expect((await c02(provider)).request.accountEvidence?.willingToOwn).toBeNull();
  });
});

describe('Aceptación rev. 5 · cuenta y broker de la sesión', () => {
  it('11. Alpaca como broker de la sesión: se lee solo la cuenta de la sesión', async () => {
    session.accounts = [ALPACA, ALPACA_2, WEBULL];
    session.sessionAccountId = 'alpaca-2';
    const { provider } = mountMode2('AAPL', 'CASH_SECURED_PUT', { initialEnabled: CORE_IDS });
    await evaluated(provider);
    await waitFor(() => expect(analysisUrls().length).toBeGreaterThan(0));
    expect(analysisUrls().every((u) => u.includes('/accounts/alpaca-2/analysis-evidence'))).toBe(true);
    expect(screen.getByTestId('mode2-own-strategy-reader').textContent).toContain('ALPACA_PAPER …5555, la cuenta de tu sesión');
    expect((await c02(provider)).request.accountEvidence?.availableCash?.value).toBe(72_500);
  });

  it.each([
    ['12. Webull sin lector', WEBULL, 'WEBULL_PAPER'],
    ['13. IBKR sin lector', IBKR, 'IBKR_GATEWAY'],
  ])('%s: falta la evidencia, C02 queda UNAVAILABLE y no se lee Alpaca ni el diario', async (_name, account, broker) => {
    session.broker = broker; session.accounts = [account, ALPACA];
    const { provider } = mountMode2('AAPL', 'CASH_SECURED_PUT', { initialEnabled: CORE_IDS });
    expect(m2Box().checked).toBe(true);
    await evaluated(provider);
    await waitFor(() => expect(screen.getByTestId('diag-state-ESTRATEGIA_PROPIA').textContent).toBe('No se pudo evaluar'), { timeout: 15000 });
    expect(screen.getByTestId('mode2-own-strategy-reader').textContent).toContain('no tiene lector de cartera');
    const { request, result } = await c02(provider);
    expect(result.status).toBe('UNAVAILABLE');
    expect(request.accountEvidence).toMatchObject({ accountId: account.id, availableCash: null, availableShares: null, averageCostPerShare: null });
    expect(request.accountEvidence?.willingToOwn).toBeNull();
    expect(urls.filter((u) => u.includes('analysis-evidence') || ORDER_URL.test(u))).toEqual([]); // sin Alpaca ni diario
  });

  it('14. Cuenta sin evidencia suficiente (la sesión no identifica cuál de varias): no se elige ninguna', async () => {
    session.accounts = [ALPACA, ALPACA_2];
    const { provider } = mountMode2('AAPL', 'CASH_SECURED_PUT', { initialEnabled: CORE_IDS });
    await evaluated(provider);
    expect(analysisUrls()).toEqual([]);
    expect(screen.getByTestId('mode2-own-strategy-reader').textContent).toContain('no identifica cuál de tus cuentas ALPACA_PAPER usar');
    const { request, result } = await c02(provider);
    expect(result.status).toBe('UNAVAILABLE');
    expect(request.accountEvidence).toMatchObject({ availableCash: null, availableShares: null });
  });

  it('15. CSP con efectivo ausente: el efectivo no se inventa y no aparece una aceptación', async () => {
    portfolio = { cash: null, shares: 0, cost: null, limitations: ['OPEN_ORDER_COMMITMENTS_NOT_NORMALIZED'] };
    const { provider } = mountMode2('AAPL', 'CASH_SECURED_PUT', { initialEnabled: CORE_IDS });
    await evaluated(provider);
    const { request, result } = await c02(provider);
    expect(request.accountEvidence?.willingToOwn).toBeNull();
    expect(request.accountEvidence?.availableCash?.value ?? null).toBeNull();
    expect(rule(result, 'EP-07.availableCash')?.interpretation).toBe('UNAVAILABLE');
    expect(result.status).toBe('UNAVAILABLE');
  });

  it('16. CC con acciones libres suficientes: la regla de acciones libres se cumple con el dato del broker', async () => {
    portfolio = { cash: 72_500, shares: 100, cost: 150, limitations: [] };
    const { provider } = mountMode2('AAPL', 'COVERED_CALL', { initialEnabled: CORE_IDS });
    await evaluated(provider);
    const { request, result } = await c02(provider);
    expect(request.accountEvidence?.availableShares).toEqual({ value: 100, source: 'ALPACA_PAPER_QTY_AVAILABLE', observedAt: READ_AT });
    expect(rule(result, 'EP-07.availableShares')?.interpretation).toBe('PASS');
    expect(request.strategyObservations).toBeUndefined(); // [D1-05] tendencia automática, nunca declarada
  });

  it('17. CC con acciones libres insuficientes: la regla de acciones libres no se cumple', async () => {
    portfolio = { cash: 72_500, shares: 50, cost: 150, limitations: [] };
    const { provider } = mountMode2('AAPL', 'COVERED_CALL', { initialEnabled: CORE_IDS });
    await evaluated(provider);
    const { result } = await c02(provider);
    expect(rule(result, 'EP-07.availableShares')?.interpretation).toBe('FAIL');
    expect(result.status).not.toBe('PASS');
  });

  it('18. CC sin evidencia verificable de acciones libres: UNAVAILABLE, sin sustituirlas por las de propiedad', async () => {
    portfolio = { cash: 72_500, shares: null, cost: null, limitations: ['OPEN_ORDER_COMMITMENTS_NOT_NORMALIZED'] };
    const { provider } = mountMode2('AAPL', 'COVERED_CALL', { initialEnabled: CORE_IDS });
    await evaluated(provider);
    const { request, result } = await c02(provider);
    expect(request.accountEvidence?.availableShares?.value ?? null).toBeNull();
    expect(rule(result, 'EP-07.availableShares')?.interpretation).toBe('UNAVAILABLE');
    expect(result.status).toBe('UNAVAILABLE');
  });

  it('20. Ninguna orden por incluir o evaluar el core: no se llaman endpoints ni métodos de orden', async () => {
    const orderMethods = (['submitOrder', 'createOrderIntent', 'confirmOrderIntent', 'transmitOrderIntent'] as const)
      .map((m) => vi.spyOn(defaultApiClient, m));
    const { provider } = mountMode2('AAPL', 'CASH_SECURED_PUT', { initialEnabled: CORE_IDS });
    expect(screen.getByTestId('own-analysis-only').textContent).toBe(OWN_ANALYSIS_ONLY);
    expect(m2Box().checked).toBe(true);
    await evaluated(provider);
    for (const m of orderMethods) expect(m).not.toHaveBeenCalled();
    expect(urls.filter((u) => ORDER_URL.test(u))).toEqual([]);
    // [5.7] sin persistencia: la activación vive solo en memoria
    expect(Object.keys(localStorage).join(' ') + Object.keys(sessionStorage).join(' ')).not.toMatch(/own|activation|declar|willing/i);
  });
});

describe('Aceptación rev. 5 · Modo 3 lee solo la cuenta de la sesión ([EPC-UI-03-C])', () => {
  const runMode3 = async (choose: string) => {
    const provider = spy();
    render(<StrategyRecommenderMode3 accountsOverride={[ALPACA, ALPACA_2].map((a) => ({ id: a.id, alias: a.alias!, broker: a.broker }))}
      initialEnabled={['ESTRATEGIA_PROPIA']} loadMarket={async (s: string) => bundleFixture(s)} provider={provider} now={() => T2} />);
    fireEvent.change(screen.getByLabelText('Cuenta'), { target: { value: choose } });
    fireEvent.change(screen.getByLabelText('Ticker'), { target: { value: 'AAPL' } });
    // [EP-10] rev. 6: Modo 3 no pide aceptación de asignación en el análisis.
    expect(screen.queryByLabelText('Disposición a poseer 100 acciones si el put es asignado')).toBeNull();
    await act(async () => { fireEvent.click(screen.getByText(/Evaluar cores analíticos/)); });
    await waitFor(() => expect(provider.evaluate).toHaveBeenCalled());
    return provider.evaluate.mock.calls[0]![0];
  };
  it('la cuenta de Modo 3 distinta de la sesión no se lee ni sustituye a la de la sesión', async () => {
    session.accounts = [ALPACA, ALPACA_2]; session.sessionAccountId = 'alpaca-1';
    const request = await runMode3('alpaca-2');
    expect(analysisUrls()).toEqual([]);
    expect(request.accountEvidence).toMatchObject({ accountId: 'alpaca-2', availableCash: null, availableShares: null });
    expect(request.accountEvidence?.unavailableReason).toContain('no es la de tu sesión');
  });
  it('la cuenta de la sesión sí se lee', async () => {
    session.accounts = [ALPACA, ALPACA_2]; session.sessionAccountId = 'alpaca-1';
    const request = await runMode3('alpaca-1');
    expect(analysisUrls().every((u) => u.includes('/accounts/alpaca-1/analysis-evidence'))).toBe(true);
    expect(request.accountEvidence?.availableCash?.value).toBe(72_500);
  });
});

describe('Aceptación rev. 9 · Estrategia propia seleccionada por defecto en los Modos 1 y 2', () => {
  it('R9-1. Modo 1 inicia con Estrategia propia seleccionada junto con los demás cores', () => {
    mountMode1('AAPL');
    expect(m1Box().checked).toBe(true);
  });

  it('R9-2. Modo 2 en entrada directa (sin selección recibida ni cuenta inyectada) inicia seleccionada', async () => {
    const { provider } = mountMode2('AAPL');
    expect(m2Box().checked).toBe(true);
    await evaluated(provider);
    expect((await c02(provider)).request.symbol).toBe('AAPL');
  });

  it('R9-3. Modo 1 → Modo 2: la selección recibida se respeta y llega incluida', async () => {
    const onSelect = vi.fn();
    mountMode1('AAPL', { onSelectOpportunity: onSelect as never });
    await scan();
    fireEvent.click(screen.getByRole('button', { name: 'Analizar AAPL en Modo 2' }));
    expect(onSelect.mock.calls[0]![1].enabled).toContain('ESTRATEGIA_PROPIA');
    cleanup();
    mountMode2('AAPL', 'CASH_SECURED_PUT', { initialEnabled: onSelect.mock.calls[0]![1].enabled });
    expect(m2Box().checked).toBe(true);
  });

  it('R9-4. Desactivación manual en Modo 1: se respeta, no participa y llega desmarcada a Modo 2', async () => {
    const onSelect = vi.fn();
    const provider = mountMode1('AAPL', { onSelectOpportunity: onSelect as never });
    fireEvent.click(m1Box());
    expect(m1Box().checked).toBe(false);
    await scan();
    expect(ownAsked(provider)).toBe(false);
    fireEvent.click(screen.getByRole('button', { name: 'Analizar AAPL en Modo 2' }));
    const enabled = onSelect.mock.calls[0]![1].enabled as string[];
    expect(enabled).not.toContain('ESTRATEGIA_PROPIA');
    expect(enabled.length).toBe(CORE_IDS.length - 1); // los otros siete cores se conservan
    cleanup();
    const m2 = mountMode2('AAPL', 'CASH_SECURED_PUT', { initialEnabled: enabled as never });
    expect(m2Box().checked).toBe(false);
    await new Promise((r) => setTimeout(r, 50));
    expect(ownAsked(m2.provider)).toBe(false);
  });

  it('R9-5. Desactivación manual en Modo 2: se respeta y no se reactiva al cambiar de ticker ni de estrategia', async () => {
    mountMode2('AAPL', 'CASH_SECURED_PUT', { autoLoad: false });
    expect(m2Box().checked).toBe(true);
    fireEvent.click(m2Box());
    expect(m2Box().checked).toBe(false);
    fireEvent.change(screen.getByLabelText('Ticker'), { target: { value: 'MSFT' } });
    expect(m2Box().checked).toBe(false);
    fireEvent.change(screen.getByLabelText('Estrategia'), { target: { value: 'COVERED_CALL' } });
    expect(m2Box().checked).toBe(false);
  });

  it('R9-6. Sin cuenta compatible: UNAVAILABLE con explicación, sin PASS artificial y sin bloquear los otros siete cores', async () => {
    session.accounts = []; session.sessionAccountId = null;
    const { provider } = mountMode2('AAPL');
    expect(m2Box().checked).toBe(true);
    await evaluated(provider);
    const { request, result } = await c02(provider);
    expect(result.status).toBe('UNAVAILABLE');
    expect(request.accountEvidence?.availableCash?.value ?? null).toBeNull();
    expect(analysisUrls()).toEqual([]);
    expect(screen.getByTestId('mode2-own-strategy-reader').textContent).toMatch(/\S/);
    const results = await provider.evaluate.mock.results[provider.evaluate.mock.results.length - 1]!.value as Array<{ coreId: string; status: string }>;
    const others = results.filter((x) => x.coreId !== 'ESTRATEGIA_PROPIA');
    expect(others.length).toBe(CORE_IDS.length - 1); // los otros siete cores se evalúan
  });
});
