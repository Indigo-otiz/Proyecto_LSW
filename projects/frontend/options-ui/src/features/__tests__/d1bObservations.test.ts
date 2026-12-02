import { afterEach, describe, expect, it, vi } from 'vitest';
import { CoreResultDTOSchema, type CoreId, type CoreResultDTO } from '@sixseven/contracts';
import { fundamentalCore, technicalCore } from '@sixseven/quant-core/cores';
import { observeCspSupport, observeFundamentalEligibility } from '@sixseven/quant-core/cores';
import { computeConfluence } from '../confluence/confluenceAdapter';
import { DEFAULT_PLUGINS, LocalCoreEvaluationProvider, toClosedBars, type CoreEvaluationRequest } from '../confluence/coreProvider';
import { d1bCcRequest, d1bCcRequestHourly, d1bCspRequest, dto } from './helpers';
import { runStagedScan } from '../screener/scanEngine';
import { DEFAULT_FILTERS, type MarketBundle } from '../screener/screenerTypes';
import { supplementaryFromFeeds } from '../screener/feedAdapter';

const local = () => new LocalCoreEvaluationProvider();
const evidence = (r: CoreResultDTO) => JSON.stringify(r.evidence);
const contextOf = (spy: ReturnType<typeof vi.fn>) => spy.mock.calls[0]![0] as Record<string, any>;
const availableValue = (e: any) => { expect(e.availability).toBe('AVAILABLE'); return e.value; };
vi.mock('@sixseven/quant-core/cores', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@sixseven/quant-core/cores')>();
  return { ...actual, technicalCore: { ...actual.technicalCore, evaluate: vi.fn(actual.technicalCore.evaluate) },
    observeCspSupport: vi.fn(actual.observeCspSupport), observeFundamentalEligibility: vi.fn(actual.observeFundamentalEligibility) };
});
afterEach(() => { vi.restoreAllMocks(); vi.clearAllMocks(); });

describe('D1-b — public consumer observations and selection', () => {
  it('D1-01-A / D1-09-A: only strategy yields actual PASS/FAIL and its single vote', async () => {
    const request = d1bCspRequest();
    const [pass] = await local().evaluate(request);
    expect(pass!.coreId).toBe('ESTRATEGIA_PROPIA');
    expect(pass!.status, evidence(pass!)).toBe('PASS');
    expect(() => CoreResultDTOSchema.parse(pass)).not.toThrow();
    expect(evidence(pass!)).toContain('C03_VALIDATED_SUPPORT');
    const summary = computeConfluence([pass!], request.only!);
    expect(summary).toMatchObject({ confluencePct: 100, enabledCount: 1, favorableCount: 1 });
    expect(summary.rows.map(r => r.coreId)).toEqual(['ESTRATEGIA_PROPIA']);
    const failed = d1bCspRequest(); failed.option!.delta = -0.5;
    expect((await local().evaluate(failed))[0]!.status).toBe('FAIL');
  });

  it('D1-01-B: official support analysis is shared and only selected DTOs are emitted', async () => {
    const technical = vi.mocked(technicalCore.evaluate);
    const c02 = vi.fn(DEFAULT_PLUGINS.ESTRATEGIA_PROPIA.evaluate);
    const provider = new LocalCoreEvaluationProvider({ ...DEFAULT_PLUGINS, ESTRATEGIA_PROPIA: { ...DEFAULT_PLUGINS.ESTRATEGIA_PROPIA, evaluate: c02 } });
    const results = await provider.evaluate(d1bCspRequest({ only: ['ESTRATEGIA_PROPIA', 'TECNICO'] }));
    expect(results.map(r => r.coreId)).toEqual(['ESTRATEGIA_PROPIA', 'TECNICO']);
    expect(results.every(r => r.status === 'PASS')).toBe(true);
    // observeCspSupport returned the official analysis.result: no second official evaluation.
    expect(technical).not.toHaveBeenCalled();
    expect(observeCspSupport).toHaveBeenCalledTimes(1);
    expect(c02).toHaveBeenCalledTimes(1);
    expect(availableValue(contextOf(c02).strategyInput.technical)).toMatchObject({ majorSupport: 100, supportTestCount: 2 });
  });

  it('D1-01-B: an injected technical plugin keeps its visible result', async () => {
    const custom = vi.fn(async () => dto('TECNICO', 'FAIL', 0, { symbol: 'TEST', timeframe: '1Hour', asOf: d1bCspRequest().asOf }));
    const provider = new LocalCoreEvaluationProvider({ ...DEFAULT_PLUGINS, TECNICO: { ...DEFAULT_PLUGINS.TECNICO, evaluate: custom } });
    const results = await provider.evaluate(d1bCspRequest({ only: ['ESTRATEGIA_PROPIA', 'TECNICO'] }));
    expect(custom).toHaveBeenCalledTimes(1);
    expect(results.find(r => r.coreId === 'TECNICO')!.status).toBe('FAIL');
    expect(results.find(r => r.coreId === 'ESTRATEGIA_PROPIA')!.status).toBe('PASS');
  });

  it('D1-01-C: technical alone and empty only never evaluate C02 or C05 dependencies', async () => {
    const c02 = vi.fn(DEFAULT_PLUGINS.ESTRATEGIA_PROPIA.evaluate);
    const c05 = vi.mocked(observeFundamentalEligibility);
    const provider = new LocalCoreEvaluationProvider({ ...DEFAULT_PLUGINS, ESTRATEGIA_PROPIA: { ...DEFAULT_PLUGINS.ESTRATEGIA_PROPIA, evaluate: c02 } });
    expect((await provider.evaluate(d1bCspRequest({ only: ['TECNICO'] }))).map(r => r.coreId)).toEqual(['TECNICO']);
    expect(await provider.evaluate(d1bCspRequest({ only: [] }))).toEqual([]);
    expect(c02).not.toHaveBeenCalled(); expect(c05).not.toHaveBeenCalled();
  });

  it('D1-04-A: one C05 calculation, independent of selection and of account availability', async () => {
    const spy = vi.mocked(observeFundamentalEligibility);
    const strategyOnly = await local().evaluate(d1bCspRequest());
    expect(strategyOnly.map(r => r.coreId)).toEqual(['ESTRATEGIA_PROPIA']);
    expect(strategyOnly[0]!.status).toBe('PASS'); expect(spy).toHaveBeenCalledTimes(1);
    spy.mockClear();
    const both = await local().evaluate(d1bCspRequest({ only: ['ESTRATEGIA_PROPIA', 'FUNDAMENTAL'] }));
    expect(both.every(r => r.status === 'PASS')).toBe(true); expect(spy).toHaveBeenCalledTimes(1);
    spy.mockClear();
    const withoutAccount = await local().evaluate(d1bCspRequest({ accountEvidence: null }));
    expect(withoutAccount[0]!.status).toBe('UNAVAILABLE'); expect(spy).toHaveBeenCalledTimes(1);
    const prepared = await spy.mock.results[0]!.value;
    expect(availableValue(prepared.observation)).toMatchObject({ eligibleToOwn: true, method: 'C05_CSP_POLICY' });
    expect(evidence(withoutAccount[0]!)).toContain('OBS.FUNDAMENTAL');
  });

  it('D1-04-A: metrics/feed availability do not substitute for policy eligibility or SOURCE_DATES', async () => {
    const rejected = d1bCspRequest();
    const input = rejected.supplementary!.FUNDAMENTAL!.fundamentalInput as any;
    input.metrics.eps = -1;
    expect((await local().evaluate(rejected))[0]!.status).toBe('FAIL');
    const missingDate = d1bCspRequest();
    delete (missingDate.supplementary!.FUNDAMENTAL!.fundamentalInput as any).publishedAt;
    expect((await local().evaluate(missingDate))[0]!.status).toBe('UNAVAILABLE');
  });

  it.each([100, 101])('complete valid support100 equal/below strike%s remains FAIL', async strike => {
    const request = d1bCspRequest(); request.option!.strike = strike;
    request.accountEvidence!.availableCash!.value = strike * 100;
    (request.supplementary!.TECNICO!.technicalInput as any).strike = strike;
    const result = (await local().evaluate(request))[0]!;
    expect(result.status).toBe('FAIL'); expect(evidence(result)).toContain('C03_VALIDATED_SUPPORT');
  });

  it('one valid support test gives known absence/FAIL; missing or inconsistent history stays UNAVAILABLE', async () => {
    const one = d1bCspRequest();
    const bars = (one.supplementary!.TECNICO!.technicalInput as any).history.value.bars;
    bars[4].candle.low = 104;
    const result = (await local().evaluate(one))[0]!;
    expect(result.status).toBe('FAIL'); expect(evidence(result)).toContain('NO_VALID_SUPPORT');
    const absent = d1bCspRequest({ candles: null }); delete absent.supplementary!.TECNICO;
    expect((await local().evaluate(absent))[0]!.status).toBe('UNAVAILABLE');
    const invalid = d1bCspRequest();
    (invalid.supplementary!.TECNICO!.technicalInput as any).history.value.bars[0].candle.low = 111;
    expect((await local().evaluate(invalid))[0]!.status).toBe('UNAVAILABLE');
  });
});

describe('D1-b — explicit account and trend evidence', () => {
  it('D1-06-A: connected evidence preserves broker provenance and explicit willingness', async () => {
    const request = d1bCspRequest();
    Object.assign(request.accountEvidence!, { origin: 'CONNECTED_ACCOUNT', cashBasis: 'BROKER', educationalAccepted: false });
    const result = (await local().evaluate(request))[0]!;
    expect(result.status, evidence(result)).toBe('PASS');
    expect(evidence(result)).toContain('CONNECTED_ACCOUNT'); expect(evidence(result)).toContain('BROKER');
  });

  it('D1-06-B: educational account is accepted only explicitly and remains labeled', async () => {
    const request = d1bCspRequest();
    const result = (await local().evaluate(request))[0]!;
    expect(result.status).toBe('PASS'); expect(evidence(result)).toContain('EDUCATIONAL_SIMULATION');
    request.accountEvidence!.educationalAccepted = false;
    expect((await local().evaluate(request))[0]!.status).toBe('UNAVAILABLE');
  });

  it('D1-06-C / D1-08-C: null cost is unknown for CC and is not required by CSP', async () => {
    const csp = d1bCspRequest(); expect(csp.accountEvidence!.averageCostPerShare!.value).toBeNull();
    expect((await local().evaluate(csp))[0]!.status).toBe('PASS');
    const cc = d1bCcRequest(); cc.accountEvidence!.averageCostPerShare!.value = null;
    expect((await local().evaluate(cc))[0]!.status).toBe('UNAVAILABLE');
  });

  it('D1-06-C / [EP-10] rev. 6: absent or refused willingness does not change the financial result; real shortfall is FAIL', async () => {
    const absent = d1bCspRequest(); delete absent.accountEvidence!.willingToOwn;
    expect((await local().evaluate(absent))[0]!.status).toBe('PASS');
    const refusal = d1bCspRequest(); refusal.accountEvidence!.willingToOwn!.value = false;
    expect((await local().evaluate(refusal))[0]!.status).toBe('PASS');
    const cash = d1bCspRequest(); cash.accountEvidence!.availableCash!.value = 9899.99;
    expect((await local().evaluate(cash))[0]!.status).toBe('FAIL');
    const cc = d1bCcRequest(); cc.accountEvidence!.availableShares!.value = 99;
    expect((await local().evaluate(cc))[0]!.status).toBe('FAIL');
  });

  it.each(['PLATFORM_LEDGER', 'DEFAULT', undefined] as const)('D1-06-C: %s is not promoted to verified broker cash', async cashBasis => {
    const request = d1bCspRequest();
    Object.assign(request.accountEvidence!, { origin: 'CONNECTED_ACCOUNT', educationalAccepted: false, cashBasis });
    const result = (await local().evaluate(request))[0]!;
    expect(result.status).toBe('UNAVAILABLE');
    if (cashBasis) expect(evidence(result)).toContain(cashBasis);
  });

  it('D1-06-A / D1-08-C: symbol mismatch and a future component cannot be hidden by oldest aggregate date', async () => {
    const wrong = d1bCspRequest(); wrong.accountEvidence!.symbol = 'OTHER';
    expect((await local().evaluate(wrong))[0]!.status).toBe('UNAVAILABLE');
    const future = d1bCspRequest(); future.accountEvidence!.availableCash!.observedAt = '2026-10-26T21:00:00.001Z';
    const result = (await local().evaluate(future))[0]!;
    expect(result.status).toBe('UNAVAILABLE'); expect(evidence(result)).toContain('2026-10-26T21:00:00.001Z');
    // [EP-10] rev. 6: a future acceptance is recorded with its cause but never decides the analysis.
    const futureAcceptance = d1bCspRequest(); futureAcceptance.accountEvidence!.willingToOwn!.observedAt = '2026-10-26T21:00:00.001Z';
    const accepted = (await local().evaluate(futureAcceptance))[0]!;
    expect(accepted.status).toBe('PASS');
    expect(accepted.evidence.some(e => e.metric.startsWith('EP-10.willingToOwn.issue.'))).toBe(true);
  });

  it('D1-06-A: aggregate uses oldest component while retaining all original dates', async () => {
    const request = d1bCspRequest(); request.accountEvidence!.availableCash!.observedAt = '2026-10-26T20:55:00.000Z';
    const c02 = vi.fn(DEFAULT_PLUGINS.ESTRATEGIA_PROPIA.evaluate);
    const provider = new LocalCoreEvaluationProvider({ ...DEFAULT_PLUGINS, ESTRATEGIA_PROPIA: { ...DEFAULT_PLUGINS.ESTRATEGIA_PROPIA, evaluate: c02 } });
    const result = (await provider.evaluate(request))[0]!;
    expect(result.status).toBe('PASS');
    expect(availableValue(contextOf(c02).strategyInput.account).observedAt).toBe('2026-10-26T20:55:00.000Z');
    expect(evidence(result)).toContain('2026-10-26T20:59:00.000Z');
  });

  it.each([undefined, 'OTHER'])('legacy account symbol%s cannot lend positions to TEST', async symbol => {
    const request = d1bCspRequest({ accountEvidence: undefined,
      account: { symbol, availableShares: 100, averageCostPerShare: 104, availableCash: 9900, willingToOwn: true,
        origin: 'EDUCATIONAL_SIMULATION', observedAt: '2026-10-26T20:59:00.000Z' } });
    expect((await local().evaluate(request))[0]!.status).toBe('UNAVAILABLE');
    request.account!.symbol = 'TEST';
    expect((await local().evaluate(request))[0]!.status).toBe('PASS');
  });

  it('explicit accountEvidence:null does not fall back to a legacy account', async () => {
    const request = d1bCspRequest({ accountEvidence: null,
      account: { symbol: 'TEST', availableShares: 100, averageCostPerShare: 104, availableCash: 9900, willingToOwn: true,
        origin: 'EDUCATIONAL_SIMULATION', observedAt: '2026-10-26T20:59:00.000Z' } });
    expect((await local().evaluate(request))[0]!.status).toBe('UNAVAILABLE');
  });

  // [D1-05] rev. 7: tendencia CC objetiva de Estrategia propia con velas diarias verificadas; nunca declarada.
  it.each([[0, 'NEUTRAL', 'PASS'], [0.05, 'SLIGHTLY_BULLISH', 'PASS'], [-0.06, 'OTHER', 'FAIL']] as const)(
    'CC with a 20-session return of %s: automatic trend %s → %s', async (ret, trend, status) => {
      const result = (await local().evaluate(d1bCcRequest({}, ret)))[0]!;
      expect(result.evidence.find(e => e.metric === 'EP-10.trend')?.observedValue).toBe(trend);
      expect(result.status).toBe(status);
    });

  it('CC with hourly history only: the trend is not determined and the result stays UNAVAILABLE (never invented)', async () => {
    const result = (await local().evaluate(d1bCcRequestHourly()))[0]!;
    expect(result.evidence.find(e => e.metric === 'EP-10.trend')?.observedValue).toBe('NOT_PROVIDED');
    expect(result.status).toBe('UNAVAILABLE');
  });

  it('D1-09-B: selected independent weights give75%; all unavailable stays NO_EVALUABLE', async () => {
    const custom = vi.fn(async () => dto('TECNICO', 'FAIL', 0, { symbol: 'TEST', strategy: 'COVERED_CALL', timeframe: '1Hour', asOf: d1bCcRequest().asOf }));
    const provider = new LocalCoreEvaluationProvider({ ...DEFAULT_PLUGINS, TECNICO: { ...DEFAULT_PLUGINS.TECNICO, evaluate: custom } });
    const request = d1bCcRequest({ only: ['ESTRATEGIA_PROPIA', 'TECNICO'] });
    const results = await provider.evaluate(request);
    expect(computeConfluence(results, request.only!, { ESTRATEGIA_PROPIA: 3, TECNICO: 1 })).toMatchObject({ confluencePct: 75, enabledCount: 2, favorableCount: 1 });
    const unavailable = await local().evaluate(d1bCspRequest({ accountEvidence: null, candles: null, spot: null, supplementary: undefined }));
    expect(computeConfluence(unavailable, ['ESTRATEGIA_PROPIA']).state).toBe('NO_EVALUABLE');
  });
});

describe('D1-b — temporal boundaries and provenance', () => {
  it.each(['1Hour', '1Day'] as const)('D1-07-C: %s Alpaca CACHE preserves real technical/indicator evaluations and CSP support', async timeframe => {
    // Synthetic bars exercise the consumer's normal history path, without supplementary.TECNICO.
    const request = d1bCspRequest({ only: ['ESTRATEGIA_PROPIA', 'TECNICO', 'INDICADORES'] });
    delete request.supplementary!.TECNICO;
    const span = timeframe === '1Hour' ? 3_600_000 : 86_400_000;
    const bars = Array.from({ length: 260 }, (_, i) => {
      const ms = Date.parse(request.asOf) - (260 - i) * span;
      const close = 105 + i * 0.02 + Math.sin(i / 4) * 0.2;
      return { timestamp: new Date(ms).toISOString(), time: ms / 1000, open: close - 0.05,
        high: close + 1, low: i === 250 || i === 256 ? 100 : 103,
        close, volume: 1000 + i };
    });
    request.candles = { bars, timeframe, source: 'ALPACA', asOf: request.asOf };
    const c02 = vi.fn(DEFAULT_PLUGINS.ESTRATEGIA_PROPIA.evaluate);
    const provider = new LocalCoreEvaluationProvider({ ...DEFAULT_PLUGINS,
      ESTRATEGIA_PROPIA: { ...DEFAULT_PLUGINS.ESTRATEGIA_PROPIA, evaluate: c02 } });
    const alpaca = await provider.evaluate(request);
    const cachedRequest = { ...request, candles: { ...request.candles, source: 'CACHE' as const } };
    const cached = await provider.evaluate(cachedRequest);
    for (const results of [alpaca, cached]) {
      expect(results.map(r => r.coreId)).toEqual(request.only);
      expect(results.every(r => r.status === 'PASS' || r.status === 'FAIL'), JSON.stringify(results)).toBe(true);
      expect(results[0]!.status).toBe('PASS');
      for (const result of results) expect(() => CoreResultDTOSchema.parse(result)).not.toThrow();
    }
    expect(cached.map(({ status, score, signal, confidence }) => ({ status, score, signal, confidence })))
      .toEqual(alpaca.map(({ status, score, signal, confidence }) => ({ status, score, signal, confidence })));
    for (const call of c02.mock.calls) {
      const context = call[0] as Record<string, any>;
      expect(availableValue(context.strategyInput.technical)).toMatchObject({ majorSupport: 100, supportTestCount: 2 });
    }
    expect(evidence(cached[0]!)).toContain('CACHE');
    expect(evidence(cached[0]!)).toContain('INFERRED_FROM_TIMEFRAME');
    expect(toClosedBars(cachedRequest.candles, request.asOf)).toEqual(toClosedBars(request.candles, request.asOf));
    expect(() => toClosedBars({ ...cachedRequest.candles, closeProfile: 'UNSUPPORTED' }, request.asOf)).toThrow('Inference requires');
    expect(() => toClosedBars({ ...cachedRequest.candles, source: 'UNKNOWN' as any }, request.asOf)).toThrow('Inference requires');
    const fallback = await provider.evaluate({ ...cachedRequest, candles: { ...cachedRequest.candles, source: 'FALLBACK' } });
    expect(fallback.every(r => r.status === 'UNAVAILABLE')).toBe(true);
  });

  it.each(['1Hour', '1Day'] as const)('D1-07-C: %s inference includes exact close and excludes1ms before', timeframe => {
    const request = d1bCspRequest(); const candle = request.candles!.bars[0]!;
    const series = { ...request.candles!, bars: [candle], timeframe };
    const closed = Date.parse(candle.timestamp) + (timeframe === '1Hour' ? 3_600_000 : 86_400_000);
    expect(toClosedBars(series, new Date(closed - 1).toISOString())).toHaveLength(0);
    expect(toClosedBars(series, new Date(closed).toISOString())).toHaveLength(1);
  });

  it('D1-07-C/D: generated technical and auxiliary support use labeled closures; explicit future wins', async () => {
    const request = d1bCspRequest(); delete request.supplementary!.TECNICO;
    const generated = (await local().evaluate(request))[0]!;
    expect(evidence(generated)).toContain('INFERRED_FROM_TIMEFRAME');
    const candle = { ...request.candles!.bars[0]!, closedAt: '2026-10-27T00:00:00.000Z' };
    expect(toClosedBars({ ...request.candles!, bars: [candle] }, request.asOf)).toHaveLength(0);
    const explicit = { ...candle, closedAt: request.asOf };
    const bars = toClosedBars({ ...request.candles!, bars: [explicit] }, request.asOf);
    expect(bars[0]!.closedAt).toBe(request.asOf);
    expect(JSON.stringify(bars)).toContain('PROVIDER_EXPLICIT');
    request.candles!.source = 'FALLBACK';
    expect((await local().evaluate(request))[0]!.status).toBe('UNAVAILABLE');
  });

  it('D1-07-D: unsupported close profile is unavailable, not inferred as an admitted US-equity bar', async () => {
    const request = d1bCspRequest(); delete request.supplementary!.TECNICO;
    request.candles!.closeProfile = 'UNSUPPORTED';
    const result = (await local().evaluate(request))[0]!;
    expect(result.status).toBe('UNAVAILABLE'); expect(evidence(result)).toContain('INVALID_DATA');
    expect(() => toClosedBars(request.candles!, request.asOf)).toThrow('Inference requires');
  });

  it('D1-07-F: incoherent spot is rejected without clipping, coherent provenance survives C00', async () => {
    const request = d1bCspRequest();
    const valid = (await local().evaluate(request))[0]!;
    for (const key of ['priceBasis', 'feed', 'tradeObservedAt', 'quoteObservedAt', 'capturedAt']) expect(evidence(valid)).toContain(key);
    Object.assign(request.spot!, { observedAt: '2026-10-26T21:00:00.001Z', capturedAt: request.asOf });
    const invalid = (await local().evaluate(request))[0]!;
    expect(invalid.status).toBe('UNAVAILABLE'); expect(evidence(invalid)).toContain('2026-10-26T21:00:00.001Z');
  });

  it('D1-07-G / R-COORD3: null contract date is NOT_PROVIDED for C02/MC, no fetchedAt fallback', async () => {
    const request = d1bCspRequest({ only: ['ESTRATEGIA_PROPIA', 'MONTE_CARLO'] });
    request.option!.observedAt = null;
    const results = await local().evaluate(request);
    expect(results.map(r => r.coreId)).toEqual(['ESTRATEGIA_PROPIA', 'MONTE_CARLO']);
    for (const r of results) { expect(r.status).toBe('UNAVAILABLE'); expect(evidence(r)).toContain('NOT_PROVIDED'); }
    expect(computeConfluence(results, request.only!).state).toBe('NO_EVALUABLE');
  });

  it('D1-07-E: future fundamental observation stays unavailable at the fixed supplied cutoff', async () => {
    const request = d1bCspRequest();
    (request.supplementary!.FUNDAMENTAL!.fundamentalInput as any).observedAt = '2026-10-26T21:00:00.001Z';
    const result = (await local().evaluate(request))[0]!;
    expect(result.asOf).toBe(request.asOf); expect(result.status).toBe('UNAVAILABLE');
    expect(evidence(result)).toContain('2026-10-26T21:00:00.001Z');
  });

  it('supplementary cannot replace the requested identity or historical cutoff', async () => {
    const request = d1bCspRequest();
    Object.assign(request.supplementary!.FUNDAMENTAL!, { symbol: 'OTHER', asOf: '2026-10-27T21:00:00Z', evaluatedAt: '2026-10-27T21:00:00Z' });
    const results = await local().evaluate(request);
    for (const r of results) expect(r).toMatchObject({ symbol: 'TEST', asOf: request.asOf, evaluatedAt: request.evaluatedAt });
  });

  it.each([345600, 345601, 388800])('C03/C02 keep distinct original history ages at %ss', async age => {
    const request = d1bCspRequest({ only: ['ESTRATEGIA_PROPIA', 'TECNICO'] });
    const oldAsOf = request.asOf;
    request.asOf = new Date(Date.parse(oldAsOf) + age * 1000).toISOString(); request.evaluatedAt = request.asOf;
    request.option!.observedAt = request.asOf;
    request.option!.expirationDate = new Date(Date.parse(request.asOf) + 30 * 86400000).toISOString().slice(0, 10);
    request.spot!.observedAt = request.asOf; Object.assign(request.spot!, { capturedAt: request.asOf });
    const technical = request.supplementary!.TECNICO!.technicalInput as any;
    technical.quote.value.observedAt = request.asOf;
    for (const field of Object.values(request.accountEvidence!)) if (field && typeof field === 'object' && 'observedAt' in field) field.observedAt = request.asOf;
    (request.supplementary!.FUNDAMENTAL!.fundamentalInput as any).observedAt = request.asOf;
    const results = await local().evaluate(request);
    expect(results.find(r => r.coreId === 'TECNICO')!.status).toBe('PASS');
    expect(results.find(r => r.coreId === 'ESTRATEGIA_PROPIA')!.status).toBe(age === 345600 ? 'PASS' : 'UNAVAILABLE');
    if (age > 345600) expect(evidence(results[0]!)).toContain('STALE_DATA');
  });
});

/** Explicit dated D1-b bundle, without changing the shared null defaults. */
function d1bBundle(symbol = 'TEST'): MarketBundle {
  const request = d1bCspRequest(); const option = request.option!;
  return { symbol, fetchedAt: request.asOf, candles: request.candles!, spot: request.spot as MarketBundle['spot'],
    chainSource: option.source, errors: [], chain: [{ strike: option.strike, expiration: option.expirationDate,
      optionType: option.optionType, symbol: option.symbol.replace('TEST', symbol), bid: option.bid, ask: option.ask,
      mid: option.mid, iv: option.iv, delta: option.delta, quoteObservedAt: option.observedAt }] };
}
function d1bSupplementary(symbol: string) {
  const request = d1bCspRequest(); const supplementary = request.supplementary!;
  const technical = supplementary.TECNICO!.technicalInput as any;
  technical.history.value.symbol = symbol; technical.quote.value.symbol = symbol;
  return { supplementary, observedAt: ['2026-10-26T20:59:00.000Z'] };
}

describe('D1-b — real staged scanner consumer', () => {
  it('D1-08-A / D1-09-A: CSP alone loads fundamental independently and resolves account per symbol', async () => {
    const loadSupplementary = vi.fn(async (symbol: string) => d1bSupplementary(symbol));
    const accountBySymbol = vi.fn((symbol: string) => symbol === 'TEST' ? d1bCspRequest().accountEvidence! : null);
    const result = await runStagedScan(['TEST', 'OTHER'], 'CASH_SECURED_PUT',
      { ...DEFAULT_FILTERS, minAnnualizedPct: 0, minConfluencePct: 0 },
      { loadMarket: async s => d1bBundle(s), provider: local(), selection: { enabled: ['ESTRATEGIA_PROPIA'], weights: {} },
        loadSupplementary, accountBySymbol, now: () => d1bCspRequest().asOf, yieldToUi: async () => {} }, () => {});
    expect(loadSupplementary).toHaveBeenCalledTimes(2);
    expect(accountBySymbol.mock.calls.map(c => c[0])).toEqual(['TEST', 'OTHER']);
    expect(result.opportunities).toHaveLength(2);
    const first = result.opportunities.find(o => o.symbol === 'TEST')!;
    const other = result.opportunities.find(o => o.symbol === 'OTHER')!;
    expect(first.results.map(r => r.coreId)).toEqual(['ESTRATEGIA_PROPIA']);
    expect(first.results[0]!.status).toBe('PASS'); expect(first.confluencePct).toBe(100);
    expect(other.results[0]!.status).toBe('UNAVAILABLE'); expect(other.confluenceState).toBe('NO_EVALUABLE');
  });

  it('D1-07-E / R-COORD1/7: one final clock after feeds, bundle floor, future feed rejected without recapture', async () => {
    const request = d1bCspRequest(); const order: string[] = [];
    const now = vi.fn(() => { order.push('clock'); return '2026-10-26T21:00:10.000Z'; });
    const loadSupplementary = vi.fn(async () => { order.push('feeds'); return {
      ...d1bSupplementary('TEST'), observedAt: ['2026-10-26T21:00:12.000Z'],
      feedDiagnostics: { FUNDAMENTAL: { status: 'OK', source: 'TEST_CAPTURE', observedAt: '2026-10-26T21:00:12.000Z' } },
    }; });
    const deps = { loadMarket: async () => d1bBundle(), provider: local(), selection: { enabled: ['ESTRATEGIA_PROPIA'] as CoreId[], weights: {} },
      loadSupplementary, accountBySymbol: () => request.accountEvidence, now, yieldToUi: async () => {} };
    const result = await runStagedScan(['TEST'], 'CASH_SECURED_PUT', { ...DEFAULT_FILTERS, minAnnualizedPct: 0 }, deps, () => {});
    expect(order).toEqual(['feeds', 'clock']); expect(now).toHaveBeenCalledTimes(1); expect(loadSupplementary).toHaveBeenCalledTimes(1);
    expect(result.opportunities[0]!.asOf).toBe('2026-10-26T21:00:10.000Z');
    expect(result.opportunities[0]!.results[0]!.status).toBe('UNAVAILABLE');
    expect(evidence(result.opportunities[0]!.results[0]!)).toContain('2026-10-26T21:00:12.000Z');
    const floored = await runStagedScan(['TEST'], 'CASH_SECURED_PUT', { ...DEFAULT_FILTERS, minAnnualizedPct: 0 },
      { ...deps, loadMarket: async () => ({ ...d1bBundle(), fetchedAt: '2026-10-26T21:00:20.000Z' }) }, () => {});
    expect(floored.opportunities[0]!.asOf).toBe('2026-10-26T21:00:20.000Z');
    expect(floored.opportunities[0]!.results[0]!.status).toBe('PASS');
  });

  it('D1-07-E: explicit historical cutoff stays fixed without a clock read', async () => {
    const request = d1bCspRequest(); const now = vi.fn(() => '2026-10-27T00:00:00.000Z');
    const result = await runStagedScan(['TEST'], 'CASH_SECURED_PUT', { ...DEFAULT_FILTERS, minAnnualizedPct: 0 },
      { loadMarket: async () => d1bBundle(), provider: local(), selection: { enabled: ['ESTRATEGIA_PROPIA'], weights: {} },
        loadSupplementary: async () => d1bSupplementary('TEST'), accountBySymbol: () => request.accountEvidence,
        asOf: request.asOf, now, yieldToUi: async () => {} }, () => {});
    expect(now).not.toHaveBeenCalled(); expect(result.opportunities[0]!.asOf).toBe(request.asOf);
    expect(result.opportunities[0]!.results[0]!.status).toBe('PASS');
  });

  it('R-COORD6: preserves received non-OK status/code/message through feedAdapter and scanEngine', async () => {
    const unavailable = { status: 'UNAVAILABLE' as const, reasonCode: 'PROVIDER_QUOTA', message: 'TEST: cuota de captura agotada' };
    const adapted = supplementaryFromFeeds({ FUNDAMENTAL: unavailable, INSTITUCIONAL: unavailable, NOTICIAS: unavailable,
      OPTION_VOLUME_HISTORY: null, parameters: { lookbackHours: 24, freshnessLimitSeconds: 60 } });
    expect(adapted.feedDiagnostics.FUNDAMENTAL).toEqual(unavailable);
    expect(adapted.supplementary).toEqual({}); expect(adapted.observedAt).toEqual([]);
    const request = d1bCspRequest();
    const result = await runStagedScan(['TEST'], 'CASH_SECURED_PUT', { ...DEFAULT_FILTERS, minAnnualizedPct: 0 },
      { loadMarket: async () => d1bBundle(), provider: local(), selection: { enabled: ['ESTRATEGIA_PROPIA'], weights: {} },
        loadSupplementary: async () => ({ ...adapted, supplementary: { TECNICO: request.supplementary!.TECNICO! } }),
        accountBySymbol: () => request.accountEvidence, now: () => request.asOf, yieldToUi: async () => {} }, () => {});
    const dto = result.opportunities[0]!.results[0]!;
    expect(dto.status).toBe('UNAVAILABLE');
    expect(evidence(dto)).toContain(unavailable.reasonCode); expect(evidence(dto)).toContain(unavailable.message);
  });

  it('R-COORD6: null without detail is distinct from transport error and invents no provider reason', () => {
    const absent = supplementaryFromFeeds(null);
    const transport = supplementaryFromFeeds(null, new Error('TEST_HTTP_503'));
    expect(absent.feedDiagnostics.FUNDAMENTAL).toMatchObject({ status: 'NOT_PROVIDED' });
    expect(absent.feedDiagnostics.FUNDAMENTAL!.reasonCode).toBeUndefined();
    expect(absent.feedDiagnostics.FUNDAMENTAL!.message).toContain('null sin detalle');
    expect(transport.feedDiagnostics.FUNDAMENTAL).toMatchObject({ status: 'LOAD_ERROR' });
    expect(transport.feedDiagnostics.FUNDAMENTAL!.reasonCode).toBeUndefined();
    expect(transport.feedDiagnostics.FUNDAMENTAL!.message).toContain('TEST_HTTP_503');
  });

  it('R-COORD6: thrown feed loading error survives scan as transport evidence without a fabricated payload', async () => {
    const request = d1bCspRequest();
    const result = await runStagedScan(['TEST'], 'CASH_SECURED_PUT', { ...DEFAULT_FILTERS, minAnnualizedPct: 0 },
      { loadMarket: async () => d1bBundle(), provider: local(), selection: { enabled: ['ESTRATEGIA_PROPIA'], weights: {} },
        loadSupplementary: async () => { throw new Error('TEST_TRANSPORT_503'); },
        accountBySymbol: () => request.accountEvidence, now: () => request.asOf, yieldToUi: async () => {} }, () => {});
    const dto = result.opportunities[0]!.results[0]!;
    expect(dto.status).toBe('UNAVAILABLE'); expect(evidence(dto)).toContain('LOAD_ERROR');
    expect(evidence(dto)).toContain('TEST_TRANSPORT_503');
  });
});
