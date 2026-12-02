import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { CoreResultDTOSchema, type CoreId } from '@sixseven/contracts';
import { LocalCoreEvaluationProvider } from '../../../projects/frontend/options-ui/src/features/confluence/coreProvider';
import { computeConfluence } from '../../../projects/frontend/options-ui/src/features/confluence/confluenceAdapter';
import { runStagedScan } from '../../../projects/frontend/options-ui/src/features/screener/scanEngine';
import { DEFAULT_FILTERS } from '../../../projects/frontend/options-ui/src/features/screener/screenerTypes';
import { supplementaryFromFeeds } from '../../../projects/frontend/options-ui/src/features/screener/feedAdapter';
import { DEMO, CORE_IDS, baseRequest, bundleFixture, ASOF, selections } from './fixtures';

describe('[SINTETICO] evaluadores reales, sin votos PASS inventados', () => {
  it('el ejemplo contiene cálculos reales y publica estados financieros separados del estado del test', async () => {
    const results = await new LocalCoreEvaluationProvider().evaluate({ ...baseRequest(), only: CORE_IDS });
    console.info('SINTETICOS / NO OPERAR: estados de dominio (no resultados de la batería)', results.map(r => ({ core: r.coreId, status: r.status, score: r.score })));
    expect(results.some(r => r.status === 'PASS' || r.status === 'FAIL')).toBe(true);
  });
  it('identifica fixtures y las 127 selecciones únicas, incluidos todos los pares e individuales', () => {
    expect(DEMO).toMatchObject({ synthetic: true, simulatedProviders: true, tradingEnabled: false });
    expect(DEMO.label).toContain('NO OPERAR');
    expect(new Set(selections.map(s => s.label)).size).toBe(127);
    expect(selections.filter(s => s.enabled.length === 1)).toHaveLength(7);
    expect(selections.filter(s => s.enabled.length === 2)).toHaveLength(21);
  });
  it.each(selections)('$label: solo evalúa seleccionados y conserva su resultado real', async ({ enabled }) => {
    const provider = new LocalCoreEvaluationProvider();
    const request = baseRequest();
    const all = await provider.evaluate({ ...request, only: CORE_IDS });
    const actual = await provider.evaluate({ ...request, only: enabled });
    expect(actual.map(r => r.coreId)).toEqual(enabled);
    for (const r of actual) {
      expect(CoreResultDTOSchema.safeParse(r).success).toBe(true);
      expect([r.status, r.score, r.signal]).toEqual((() => {
        const other = all.find(a => a.coreId === r.coreId)!;
        return [other.status, other.score, other.signal];
      })());
    }
    const confluence = computeConfluence(actual, enabled, {});
    expect(confluence.enabledCount).toBe(enabled.length);
    expect(actual.find(r => r.coreId === 'NOTICIAS')?.status ?? 'UNAVAILABLE').toBe('UNAVAILABLE');
  });
  it('cero cores no produce resultados ni puntuación', async () => {
    const results = await new LocalCoreEvaluationProvider().evaluate({ ...baseRequest(), only: [] });
    expect(results).toEqual([]);
    expect(computeConfluence(results, [], {})).toMatchObject({ state: 'NO_EVALUABLE', confluencePct: null });
  });
  it('sin contrato, INDICADORES puede originar una fila pero ninguna prima/strike/rendimiento se inventa', async () => {
    const out = await runStagedScan(['AAPL'], 'CASH_SECURED_PUT', { ...DEFAULT_FILTERS, minConfluencePct: 0, minAnnualizedPct: 0 }, {
      loadMarket: async () => bundleFixture('AAPL', { chain: [] }), provider: new LocalCoreEvaluationProvider(),
      selection: { enabled: ['INDICADORES'], weights: {} }, now: () => ASOF, yieldToUi: async () => {},
    }, () => {});
    expect(out.opportunities).toHaveLength(1);
    expect(out.opportunities[0]).toMatchObject({ contract: null, optionSymbol: null, strike: null, premium: null, rocAnnualizedPct: null });
  });
  it('sin velas auténticas (FALLBACK), INDICADORES no emite un voto favorable', async () => {
    const request = baseRequest();
    const [result] = await new LocalCoreEvaluationProvider().evaluate({ ...request, only: ['INDICADORES'], candles: { ...request.candles!, source: 'FALLBACK' } });
    expect(result.status).toBe('UNAVAILABLE');
  });
  it('[REGRESION #103 H3] omisión deliberada de feeds: NOT_PROVIDED en los tres feeds, sin error de transporte ni datos exitosos', () => {
    const value = supplementaryFromFeeds(null);
    expect(value.supplementary).toEqual({});
    expect(value.observedAt).toEqual([]);
    for (const id of ['FUNDAMENTAL', 'INSTITUCIONAL', 'NOTICIAS'] as const) {
      expect(value.feedDiagnostics?.[id]).toEqual({ status: 'NOT_PROVIDED', message: 'El consumidor recibió null sin detalle; no se conoce el motivo del proveedor.' });
    }
  });
  it('[REGRESION #103 H3] fallo real de transporte: LOAD_ERROR con el motivo real (Error o valor no-Error), distinto de NOT_PROVIDED', () => {
    const withError = supplementaryFromFeeds(null, new Error('SYNTHETIC_NETWORK_FAILURE'));
    const withString = supplementaryFromFeeds(null, 'SYNTHETIC_TIMEOUT');
    for (const id of ['FUNDAMENTAL', 'INSTITUCIONAL', 'NOTICIAS'] as const) {
      expect(withError.feedDiagnostics?.[id]).toEqual({ status: 'LOAD_ERROR', message: 'Error de transporte/carga: SYNTHETIC_NETWORK_FAILURE' });
      expect(withString.feedDiagnostics?.[id]).toEqual({ status: 'LOAD_ERROR', message: 'Error de transporte/carga: SYNTHETIC_TIMEOUT' });
    }
    expect(withError.supplementary).toEqual({});
  });
  it('[REGRESION #103 H5] TECNICO CSP conserva activo sin contrato', async () => {
    const out = await runStagedScan(['AAPL'], 'CASH_SECURED_PUT', DEFAULT_FILTERS, {
      loadMarket: async () => bundleFixture('AAPL', { chain: [] }), provider: new LocalCoreEvaluationProvider(),
      selection: { enabled: ['TECNICO'], weights: {} }, now: () => ASOF, yieldToUi: async () => {},
    }, () => {});
    expect(out.opportunities).toHaveLength(1);
    expect(out.opportunities[0]).toMatchObject({ contract: null, optionSymbol: null, strike: null, premium: null, rocAnnualizedPct: null });
  });
});

// W-1 (re-VERIFY #105): cadena de opciones UNAVAILABLE con runStagedScan REAL y LocalCoreEvaluationProvider real.
// Contrato vigente de #103 (scanEngine.selectionFailsClosedOnUnavailableChain): solo una cadena declarada `chainUnavailable`
// (la que produce marketLoader) activa la regla. Selección solo de derivados o de los siete cores → OMITIDA (fail-closed);
// selección mixta con algún core de subyacente → UNA fila diagnóstica sin contrato, derivados UNAVAILABLE/DEPENDENCY_UNAVAILABLE.
// Fixtures sintéticos; ninguna prima, strike, rendimiento ni orden se inventa; sin red ni broker.
const UNAVAILABLE_CHAIN = { reasonCode: 'RATE_LIMITED', provider: 'TEST', retryAt: null, message: 'fixture quota' };
const scanUnavailable = (strategy: 'COVERED_CALL' | 'CASH_SECURED_PUT', enabled: readonly CoreId[], over: Record<string, unknown> = { chain: [], chainUnavailable: UNAVAILABLE_CHAIN }) =>
  runStagedScan(['AAPL'], strategy, { ...DEFAULT_FILTERS, minConfluencePct: 0, minAnnualizedPct: 0 }, {
    loadMarket: async () => bundleFixture('AAPL', over as never), provider: new LocalCoreEvaluationProvider(),
    selection: { enabled: [...enabled], weights: {} }, now: () => ASOF, yieldToUi: async () => {},
  }, () => {});
const NO_INVENTED = { contract: null, optionSymbol: null, strike: null, expirationDate: null, dte: null, premium: null, premiumNetUSD: null, rocAnnualizedPct: null, delta: null, iv: null, popPct: null, monteCarloStatus: 'NOT_RUN', finalist: false };
// La confluencia refleja SOLO votos reales: sin ningún voto evaluable (todo UNAVAILABLE) es NO_EVALUABLE/null; con un voto real (p. ej. TECNICO en CC) se calcula con ese voto.
const expectConfluenceFromRealVotes = (row: { results: { status: string }[]; confluencePct: number | null; confluenceState: string; confluenceLabel: string }) => {
  if (row.results.some(r => r.status !== 'UNAVAILABLE')) expect(row.confluenceState).toBe('EVALUABLE');
  else { expect(row).toMatchObject({ confluencePct: null, confluenceState: 'NO_EVALUABLE', confluenceLabel: 'Sin contrato evaluable' }); }
};

describe.each(['COVERED_CALL', 'CASH_SECURED_PUT'] as const)('[SINTETICO] cadena UNAVAILABLE con runStagedScan real: %s', (strategy) => {
  beforeEach(() => { vi.stubGlobal('fetch', () => { throw new Error('NO_NETWORK_NO_ORDERS_IN_THIS_SCAN'); }); });
  afterEach(() => { vi.unstubAllGlobals(); });

  it.each([
    ['TECNICO+ESTRATEGIA_PROPIA', ['TECNICO', 'ESTRATEGIA_PROPIA']],
    ['TECNICO+INSTITUCIONAL+MONTE_CARLO', ['TECNICO', 'INSTITUCIONAL', 'MONTE_CARLO']],
  ] as const)('mixta %s: UNA fila diagnóstica sin contrato; derivados UNAVAILABLE por dependencia; nada inventado; Monte Carlo NOT_RUN', async (_label, enabled) => {
    const out = await scanUnavailable(strategy, enabled);
    expect(out.skipped).toEqual([]);
    expect(out.opportunities).toHaveLength(1);
    const row = out.opportunities[0];
    expect(row).toMatchObject({ symbol: 'AAPL', strategy, ...NO_INVENTED });
    expectConfluenceFromRealVotes(row);
    const byId = new Map(row.results.map(r => [r.coreId, r]));
    const evaluated = enabled.filter(id => id !== 'MONTE_CARLO');
    expect([...byId.keys()].sort()).toEqual([...evaluated].sort());
    expect(byId.has('MONTE_CARLO')).toBe(false);
    for (const id of evaluated.filter(i => i === 'ESTRATEGIA_PROPIA' || i === 'INSTITUCIONAL')) {
      expect(byId.get(id)).toMatchObject({ status: 'UNAVAILABLE', signal: 'NONE' });
      expect(JSON.stringify(byId.get(id))).toContain('DEPENDENCY_UNAVAILABLE');
      expect(JSON.stringify(byId.get(id))).toContain('RATE_LIMITED');
    }
    const tecnico = byId.get('TECNICO')!;
    if (strategy === 'CASH_SECURED_PUT') {
      expect(tecnico.status).toBe('UNAVAILABLE'); // CSP sin strike: falla cerrado, no vota
      expect(tecnico.limitations).toContain('strike: NOT_PROVIDED');
    } else {
      expect(tecnico.status).not.toBe('UNAVAILABLE'); // CC: el subyacente se evalúa de forma independiente
    }
  });

  it.each([
    ['ESTRATEGIA_PROPIA', ['ESTRATEGIA_PROPIA']],
    ['INSTITUCIONAL+MONTE_CARLO', ['INSTITUCIONAL', 'MONTE_CARLO']],
    ['ESTRATEGIA_PROPIA+INSTITUCIONAL+MONTE_CARLO', ['ESTRATEGIA_PROPIA', 'INSTITUCIONAL', 'MONTE_CARLO']],
  ] as const)('solo opciones %s: omitida (fail-closed), cero filas', async (_label, enabled) => {
    // Con cadena vacía y también con filas residuales: la declaración UNAVAILABLE manda (no se reconstruye un contrato).
    for (const over of [{ chain: [], chainUnavailable: UNAVAILABLE_CHAIN }, { chainUnavailable: UNAVAILABLE_CHAIN }]) {
      const out = await scanUnavailable(strategy, enabled, over);
      expect(out.opportunities).toHaveLength(0);
      expect(out.skipped).toHaveLength(1);
      expect(out.skipped[0].symbol).toBe('AAPL');
      expect(out.skipped[0].reason).toContain('cadena no disponible');
      expect(out.skipped[0].reason).toContain('RATE_LIMITED');
    }
  });

  it('los siete cores con cadena declarada UNAVAILABLE: omitida (fail-closed), cero filas, ningún voto', async () => {
    const out = await scanUnavailable(strategy, CORE_IDS);
    expect(out.opportunities).toHaveLength(0);
    expect(out.skipped).toHaveLength(1);
    expect(out.skipped[0].reason).toContain('cadena no disponible');
    expect(out.skipped[0].reason).toContain('RATE_LIMITED');
  });

  it('CONTRASTE: los siete cores SIN cadena declarada UNAVAILABLE (cadena vacía sin metadatos o cobertura INCOMPLETE) dan UNA fila no operable, no omitida', async () => {
    const incomplete = { status: 'INCOMPLETE', reason: 'RANGE_EXCEEDED', provider: 'TEST', expirationFrom: '2026-12-09', expirationTo: '2026-12-26', contractsReceived: 0, withoutQuote: 0, withoutGreeks: 0, unpaired: 0 };
    for (const over of [{ chain: [] }, { chain: [], chainCoverage: incomplete }]) {
      const out = await scanUnavailable(strategy, CORE_IDS, over);
      expect(out.skipped).toEqual([]);
      expect(out.opportunities).toHaveLength(1);
      expect(out.opportunities[0]).toMatchObject({ strategy, ...NO_INVENTED });
      expectConfluenceFromRealVotes(out.opportunities[0]);
      expect(out.opportunities[0].results.find(r => r.coreId === 'ESTRATEGIA_PROPIA')?.status).toBe('UNAVAILABLE');
      expect(out.opportunities[0].results.some(r => r.coreId === 'MONTE_CARLO')).toBe(false);
    }
  });

  it('ningún escaneo con cadena UNAVAILABLE usa la red ni crea órdenes (fetch no se invoca)', async () => {
    const fetchSpy = vi.fn(() => { throw new Error('NO_NETWORK_NO_ORDERS_IN_THIS_SCAN'); });
    vi.stubGlobal('fetch', fetchSpy);
    for (const enabled of [['TECNICO', 'ESTRATEGIA_PROPIA'], ['ESTRATEGIA_PROPIA'], [...CORE_IDS]] as CoreId[][]) await scanUnavailable(strategy, enabled);
    expect(fetchSpy).not.toHaveBeenCalled();
  });
});
