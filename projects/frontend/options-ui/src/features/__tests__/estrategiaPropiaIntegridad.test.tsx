// v2-integridad-estrategia-propia-cartera: [EP-16], [EP-17], [EPC-UI-01..04]. Todas las respuestas son dobles SINTÉTICOS:
// ningún backend, broker ni cuenta real; no acreditan conectividad con Alpaca.
import React from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';

vi.mock('lightweight-charts', async () => (await import('./mockLightweightCharts')).lightweightChartsMock);

import { AppProvider } from '../../context/AppContext';
import { ApiClient, classifyAccountAnalysisFailure } from '../../services/api';
import { LocalCoreEvaluationProvider, type CoreEvaluationRequest } from '../confluence/coreProvider';
import { StrategyRecommenderMode3 } from '../screener/StrategyRecommenderMode3';
import { buildConnectedSnapshot, evaluateRecommendation } from '../screener/portfolioLogic';
import { accountReadFailureText, declarationOnlyEvidence, readAnalysisEvidence } from '../screener/accountAnalysisInputs';
import { ASOF, bundleFixture, d1bCcRequest, d1bCspRequest } from './helpers';

type Dto = Awaited<ReturnType<LocalCoreEvaluationProvider['evaluate']>>[number];
const provider = new LocalCoreEvaluationProvider();
const evaluateEp = async (request: CoreEvaluationRequest) => (await provider.evaluate(request)).find(r => r.coreId === 'ESTRATEGIA_PROPIA')!;
const rule = (dto: Dto, metric: string) => dto.evidence.find(e => e.metric === metric)?.interpretation;
const ev = (dto: Dto, metric: string) => dto.evidence.find(e => e.metric === metric)?.observedValue;
const base = d1bCspRequest().accountEvidence!;
const declaredAt = '2026-10-26T20:30:00.000Z';
const consent = { value: true, source: 'USER_INPUT', observedAt: declaredAt };

describe('A.6 · ESTRATEGIA_PROPIA con declaración y cartera independientes (proveedor)', () => {
  it('1. CSP con aceptación válida y efectivo verificado → PASS', async () => {
    const dto = await evaluateEp(d1bCspRequest({ accountEvidence: { ...base, willingToOwn: consent } }));
    expect([dto.status, dto.signal]).toEqual(['PASS', 'SELL']);
    expect(rule(dto, 'EP-07.availableCash')).toBe('PASS');
    expect(ev(dto, 'EP-10.willingToOwn')).toBe('true'); // informativa: condición de la orden ([EP-10] rev. 6)
  });

  it('2. CSP con aceptación válida y efectivo ausente → efectivo UNAVAILABLE, global UNAVAILABLE por la caja', async () => {
    const dto = await evaluateEp(d1bCspRequest({ accountEvidence: { ...base, availableCash: null, willingToOwn: consent,
      unavailableReason: 'Lectura de cartera no disponible (doble).' } }));
    expect(ev(dto, 'EP-10.willingToOwn')).toBe('true');
    expect(rule(dto, 'EP-07.availableCash')).toBe('UNAVAILABLE');
    expect([dto.status, dto.score, dto.confidence, dto.signal]).toEqual(['UNAVAILABLE', 0, 0, 'NONE']);
    expect(dto.limitations.join(' ')).toContain('Lectura de cartera no disponible (doble).');
  });

  it('3. CSP sin aceptación y efectivo suficiente → PASS; la aceptación consta pendiente de la orden (sin inventar voluntad)', async () => {
    const dto = await evaluateEp(d1bCspRequest({ accountEvidence: { ...base, willingToOwn: null } }));
    expect(rule(dto, 'EP-07.availableCash')).toBe('PASS');
    expect(ev(dto, 'EP-10.willingToOwn')).toBe('NOT_PROVIDED');
    expect(dto.evidence.find(e => e.metric === 'EP-10.willingToOwn')?.outcome).toBeUndefined();
    expect(ev(dto, 'EP-12.declaration.source')).toBeUndefined();
    expect([dto.status, dto.score, dto.confidence, dto.signal]).toEqual(['PASS', 1, 1, 'SELL']);
  });

  it('4. CC con acciones libres suficientes → PASS', async () => {
    const dto = await evaluateEp(d1bCcRequest());
    expect(rule(dto, 'EP-07.availableShares')).toBe('PASS');
    expect(dto.status).toBe('PASS');
  });

  it('5. CC con acciones libres insuficientes: regla FAIL; global FAIL con costo conocido y también sin costo (EP-11 1.3.0)', async () => {
    const cc = d1bCcRequest().accountEvidence!;
    const withCost = await evaluateEp(d1bCcRequest({ accountEvidence: { ...cc, availableShares: { ...cc.availableShares!, value: 50 } } }));
    expect(rule(withCost, 'EP-07.availableShares')).toBe('FAIL');
    expect([withCost.status, withCost.confidence]).toEqual(['FAIL', 1]);
    const noCost = await evaluateEp(d1bCcRequest({ accountEvidence: { ...cc, availableShares: { ...cc.availableShares!, value: 0 },
      averageCostPerShare: { ...cc.averageCostPerShare!, value: null } } }));
    expect(rule(noCost, 'EP-07.availableShares')).toBe('FAIL');
    expect(rule(noCost, 'EP-06.costProtection')).toBe('UNAVAILABLE');
    expect(noCost.status).toBe('FAIL'); // EP-11 1.3.0: el costo ausente es independiente y no oculta el incumplimiento demostrado
  });

  it('6. CC sin evidencia de acciones libres → UNAVAILABLE con causa; el costo conocido se sigue evaluando', async () => {
    const cc = d1bCcRequest().accountEvidence!;
    const dto = await evaluateEp(d1bCcRequest({ accountEvidence: { ...cc, availableShares: null,
      unavailableReason: 'el broker no informó acciones disponibles; las acciones en propiedad no las sustituyen' } }));
    expect(rule(dto, 'EP-07.availableShares')).toBe('UNAVAILABLE');
    expect(rule(dto, 'EP-06.costProtection')).toBe('PASS');
    expect(dto.limitations.join(' ')).toContain('las acciones en propiedad no las sustituyen');
  });

  it('9. la aceptación conserva su fuente y fecha USER_INPUT originales (no la del corte)', async () => {
    const request = d1bCspRequest({ accountEvidence: { ...base, willingToOwn: consent } });
    const dto = await evaluateEp(request);
    expect(ev(dto, 'EP-12.declaration.source')).toBe('USER_INPUT');
    expect(ev(dto, 'EP-12.declaration.observedAt')).toBe(declaredAt);
    expect(ev(dto, 'EP-12.declaration.observedAt')).not.toBe(request.asOf);
  });

  it('14. evidencia parcial de una cuenta conectada: la causa por campo llega a las limitaciones', async () => {
    const dto = await evaluateEp(d1bCspRequest({ accountEvidence: declarationOnlyEvidence('acc-1', 'TEST', consent,
      'Sin valor del broker para availableCash: hay órdenes abiertas en la cuenta: efectivo y acciones no se acreditan (AAE-04).') }));
    expect(ev(dto, 'EP-10.willingToOwn')).toBe('true');
    expect(rule(dto, 'EP-07.availableCash')).toBe('UNAVAILABLE');
    expect(dto.limitations.join(' ')).toContain('hay órdenes abiertas en la cuenta');
  });
});

describe('A.4 · errores de lectura clasificados, sin null silencioso', () => {
  it('11/12. clasificación por estado y código', () => {
    expect(classifyAccountAnalysisFailure(400, undefined)).toBe('SERVER_WITHOUT_SESSION_SIGNING');
    expect(classifyAccountAnalysisFailure(400, 'INVALID_DATASTORE')).toBe('INVALID_REQUEST');
    expect(classifyAccountAnalysisFailure(401, undefined)).toBe('SESSION_MISSING_OR_EXPIRED');
    expect(classifyAccountAnalysisFailure(401, 'AUTH_REQUIRED')).toBe('SERVER_WITHOUT_SESSION_SIGNING');
    expect(classifyAccountAnalysisFailure(403, undefined)).toBe('FORBIDDEN');
    expect(classifyAccountAnalysisFailure(404, 'ACCOUNT_NOT_OWNED')).toBe('ACCOUNT_NOT_FOUND');
    expect(classifyAccountAnalysisFailure(409, 'DATASTORE_MISMATCH')).toBe('CONFLICT');
    expect(classifyAccountAnalysisFailure(422, 'ANALYSIS_BROKER_NOT_SUPPORTED')).toBe('BROKER_WITHOUT_READER');
    expect(classifyAccountAnalysisFailure(503, 'BROKER_READ_UNAVAILABLE')).toBe('BROKER_UNAVAILABLE');
  });

  it('EPC-UI-01-C/E. cada causa tiene un texto específico y comprensible (nunca el genérico)', () => {
    const generic = accountReadFailureText('UNKNOWN');
    const expected: Array<[Parameters<typeof accountReadFailureText>[0], RegExp]> = [
      ['ACCOUNT_NOT_FOUND', /no existe, no es tuya o no es una cuenta PAPER activa/],
      ['CONFLICT', /almacén o la identidad de la cuenta no coinciden/],
      ['BROKER_UNAVAILABLE', /broker no respondió/],
      ['NETWORK', /Sin conexión con el servidor/],
      ['BROKER_WITHOUT_READER', /no tiene lector de cartera.*no se lee otra cuenta/],
      ['FORBIDDEN', /no corresponde a la persona/],
    ];
    for (const [kind, text] of expected) {
      expect(accountReadFailureText(kind)).toMatch(text);
      expect(accountReadFailureText(kind)).not.toBe(generic);
    }
  });

  describe('lectura real del cliente con fetch doble', () => {
    let reply: () => Promise<Response>;
    beforeEach(() => { vi.stubGlobal('fetch', vi.fn(() => reply())); });
    afterEach(() => vi.unstubAllGlobals());
    const read = () => new ApiClient().readAccountAnalysisEvidence('acc-1', 'aapl');

    it('11. 400 del guardia sin clave de firma (sin código) → SERVER_WITHOUT_SESSION_SIGNING', async () => {
      reply = async () => new Response(JSON.stringify({ status: 'error', error: { message: 'email es requerido' } }), { status: 400 });
      expect(await read()).toEqual({ ok: false, kind: 'SERVER_WITHOUT_SESSION_SIGNING', status: 400 });
      expect(accountReadFailureText('SERVER_WITHOUT_SESSION_SIGNING')).toContain('SESSION_SIGNING_KEY');
    });

    it('12. 401 del guardia con clave y sin token (sin código) → SESSION_MISSING_OR_EXPIRED', async () => {
      reply = async () => new Response(JSON.stringify({ status: 'error', error: { message: 'Sesión requerida o expirada.' } }), { status: 401 });
      expect(await read()).toEqual({ ok: false, kind: 'SESSION_MISSING_OR_EXPIRED', status: 401 });
      expect(accountReadFailureText('SESSION_MISSING_OR_EXPIRED')).toContain('inicia sesión de nuevo');
    });

    it('fallo de red y respuesta de otra cuenta se clasifican; el texto nunca incluye el cuerpo ni tokens', async () => {
      reply = async () => { throw new TypeError('Failed to fetch'); };
      expect(await read()).toEqual({ ok: false, kind: 'NETWORK' });
      reply = async () => new Response(JSON.stringify({ status: 'success', data: { evidence: { accountId: 'otra', symbol: 'AAPL' }, limitations: [] } }), { status: 200 });
      expect(await read()).toEqual({ ok: false, kind: 'INVALID_RESPONSE', status: 200 });
      expect(await new ApiClient().getAccountAnalysisEvidence('acc-1', 'AAPL')).toBeNull(); // compatibilidad
    });

    it('un cliente que solo ofrece la lectura antigua queda sin clasificar, sin lanzar', async () => {
      expect(await readAnalysisEvidence({ getAccountAnalysisEvidence: async () => null }, 'acc-1', 'AAPL')).toEqual({ ok: false, kind: 'UNKNOWN' });
      expect(await readAnalysisEvidence(null, 'acc-1', 'AAPL')).toEqual({ ok: false, kind: 'UNKNOWN' });
    });
  });
});

describe('A.5 · M3-04: saldo leído con posiciones fallidas', () => {
  it('13. PORTFOLIO_UNAVAILABLE con datos parciales nombrados; sin recomendación ni contratos', () => {
    const snap = buildConnectedSnapshot('acc-1', { available: true, freeCashUSD: 30_000, cashSource: 'BROKER' },
      { available: false, reason: 'HTTP 500' }, 'AAPL');
    expect(snap).toMatchObject({ status: 'PORTFOLIO_UNAVAILABLE', freeCash: null, cashBasis: null, committedShares: null });
    expect(snap.reasons[0]).toBe('Posiciones no disponibles: HTTP 500.');
    expect(snap.reasons[1]).toContain('Datos parciales: se leyó un efectivo libre de $30000.00 (consultado al broker');
    const rec = evaluateRecommendation(snap, { ccStrike: 100, cspStrike: 100 });
    expect([rec.status, rec.recommended, rec.canPreviewOrder]).toEqual(['PORTFOLIO_UNAVAILABLE', 'NONE', false]);
  });

  it('posiciones no consultadas también dejan la cartera no disponible; el libro interno se rotula como tal', () => {
    const snap = buildConnectedSnapshot('acc-1', { available: true, freeCashUSD: 1000, cashSource: 'PLATFORM_LEDGER' }, null, 'AAPL');
    expect(snap.status).toBe('PORTFOLIO_UNAVAILABLE');
    expect(snap.reasons.join(' ')).toContain('libro interno PAPER, no verificado con el broker');
  });

  it('con posiciones leídas la fórmula vigente no cambia', () => {
    const snap = buildConnectedSnapshot('acc-1', { available: true, freeCashUSD: 30_000, cashSource: 'BROKER' }, { available: true, positions: [] }, 'AAPL');
    expect(snap).toMatchObject({ status: 'AVAILABLE', freeCash: 30_000, cashBasis: 'BROKER', committedShares: 0 });
    expect(evaluateRecommendation(snap, { cspStrike: 100 }).csp.contracts).toBe(3);
  });
});

describe('A.3/A.5 · Modo 3: evidencia de ESTRATEGIA_PROPIA desde el lector de análisis, con fechas originales', () => {
  const READ_AT = '2026-11-10T20:59:30.000Z';
  let analysisCalls: string[] = [];
  let analysisReply: (url: string) => Response;
  beforeEach(() => {
    localStorage.clear();
    analysisCalls = [];
    analysisReply = (url) => {
      const symbol = new URL(url, 'http://x').searchParams.get('symbol')!;
      return new Response(JSON.stringify({ status: 'success', data: {
        evidence: { snapshotId: 's1', accountId: 'a1', symbol, currency: 'USD', origin: 'CONNECTED_ACCOUNT', cashBasis: 'BROKER',
          availableCash: { value: 72_500, source: 'MIN_ALPACA_PAPER_CASH_AND_OPTIONS_BUYING_POWER', observedAt: READ_AT },
          availableShares: { value: 0, source: 'ALPACA_PAPER_QTY_AVAILABLE', observedAt: READ_AT },
          averageCostPerShare: { value: null, source: 'ALPACA_PAPER_AVG_ENTRY_PRICE', observedAt: READ_AT }, willingToOwn: null },
        portfolio: {}, limitations: ['AVERAGE_COST_NOT_PROVIDED_FOR_SYMBOL'], source: 'ALPACA_PAPER_BROKER_RESPONSE', observedAt: READ_AT } }), { status: 200 });
    };
    vi.stubGlobal('fetch', vi.fn((url: string) => {
      const u = String(url);
      if (u.includes('/analysis-evidence')) { analysisCalls.push(u); return Promise.resolve(analysisReply(u)); }
      if (/\/accounts\/[^/]+\/cash/.test(u)) {
        return Promise.resolve(new Response(JSON.stringify({ success: true, data: { accountId: u.match(/\/accounts\/([^/]+)\/cash/)![1],
          broker: 'ALPACA', accountNumber: 'X', totalCashCents: 9_999_999, reservedCollateralCents: 0, availableFreeCashCents: 9_999_999, cashSource: 'BROKER' } }), { status: 200 }));
      }
      return Promise.resolve(new Response('{}', { status: 503 }));
    }));
  });
  afterEach(() => { vi.unstubAllGlobals(); vi.restoreAllMocks(); cleanup(); });

  const clock = () => { let tick = 0; return () => new Date(Date.parse(ASOF) + ++tick * 1000).toISOString(); };
  const run = async (accounts: { id: string; alias: string; broker: string }[], check = true) => {
    const real = new LocalCoreEvaluationProvider();
    const spy = { id: real.id, evaluate: vi.fn((r: CoreEvaluationRequest) => real.evaluate(r)) };
    render(<AppProvider><StrategyRecommenderMode3 accountsOverride={accounts} initialEnabled={['ESTRATEGIA_PROPIA']}
      loadMarket={async (s: string) => bundleFixture(s)} provider={spy} now={clock()} /></AppProvider>);
    fireEvent.change(screen.getByLabelText('Ticker'), { target: { value: 'AAPL' } });
    // [EP-10] rev. 6: Modo 3 no pide aceptación de asignación; el parámetro `check` ya no marca nada.
    void check;
    expect(screen.queryByLabelText('Disposición a poseer 100 acciones si el put es asignado')).toBeNull();
    await act(async () => { fireEvent.click(screen.getByText(/Evaluar cores analíticos/)); });
    await waitFor(() => expect(spy.evaluate).toHaveBeenCalled());
    return spy.evaluate.mock.calls[0]![0];
  };

  it('cuenta Alpaca: caja y acciones con la fecha de lectura; sin aceptación en el análisis; nunca el libro interno', async () => {
    const request = await run([{ id: 'a1', alias: 'a1', broker: 'ALPACA_PAPER' }]);
    expect(analysisCalls).toHaveLength(1);
    expect(request.accountEvidence?.availableCash).toEqual({ value: 72_500, source: 'MIN_ALPACA_PAPER_CASH_AND_OPTIONS_BUYING_POWER', observedAt: READ_AT });
    expect(request.accountEvidence?.availableCash?.value).not.toBe(99_999.99); // el saldo del libro no se entrega a C02
    expect(request.accountEvidence?.willingToOwn).toBeNull(); // [EP-10] rev. 6: la aceptación pertenece a la orden
    expect(request.accountEvidence?.unavailableReason).toContain('sin costo promedio para el símbolo');
  });

  // EPC-UI-03-C: la sesión de AppProvider sin login es ALPACA_PAPER; la cuenta Webull de Modo 3 no es la de la sesión.
  // El caso de sesión Webull sin lector está en estrategiaPropiaActivacion.test.tsx.
  it('10/15. cuenta Webull ajena a la sesión: no se lee ninguna cuenta (ni Alpaca); la causa queda visible y no hay aceptación', async () => {
    const request = await run([{ id: 'w1', alias: 'w1', broker: 'WEBULL_PAPER' }]);
    expect(analysisCalls).toEqual([]);
    expect(request.accountEvidence).toMatchObject({ accountId: 'w1', availableCash: null, availableShares: null });
    expect(request.accountEvidence?.unavailableReason).toContain('no es la de tu sesión');
    expect(request.accountEvidence?.willingToOwn).toBeNull();
  });

  it('lectura Alpaca fallida (503): sin cifras, con causa; sin aceptación no se inventa voluntad', async () => {
    analysisReply = () => new Response(JSON.stringify({ status: 'error', error: { code: 'BROKER_READ_UNAVAILABLE' } }), { status: 503 });
    const request = await run([{ id: 'a1', alias: 'a1', broker: 'ALPACA_PAPER' }], false);
    expect(request.accountEvidence).toMatchObject({ availableCash: null, availableShares: null, willingToOwn: null });
    expect(request.accountEvidence?.unavailableReason).toContain('El broker no respondió');
  });
});
