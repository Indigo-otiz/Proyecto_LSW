import { describe, expect, it, vi } from 'vitest';
import type { CoreId } from '@sixseven/contracts';
import { computeConfluence } from '../confluence/confluenceAdapter';
import { CORE_IDS } from '../confluence/confluenceTypes';
import type { CoreEvaluationRequest, ICoreEvaluationProvider } from '../confluence/coreProvider';
import { DEFAULT_SELECTION, rankOpportunities, sameSelection, summarize, type CoreSelection } from '../screener/ranking';
import { runStagedScan } from '../screener/scanEngine';
import { DEFAULT_FILTERS, type Opportunity, type ScreenerFilters } from '../screener/screenerTypes';
import { AS_OF, bundleFixture, dto } from './helpers';

// Pruebas del ranking de empresas con cores seleccionables. Fixtures sintéticos: nada se presenta como dato real.
type Spec = Partial<Record<CoreId, [status: 'PASS' | 'FAIL' | 'UNAVAILABLE' | 'DEGRADED', score: number]>>;

function opp(symbol: string, spec: Spec, over: Partial<Opportunity> = {}): Opportunity {
  const results = (Object.entries(spec) as [CoreId, ['PASS' | 'FAIL' | 'UNAVAILABLE' | 'DEGRADED', number]][]).map(([id, [status, score]]) => dto(id, status, score, { symbol }));
  return {
    id: `${symbol}-o`, symbol, strategy: 'CASH_SECURED_PUT', optionSymbol: `${symbol}O`, optionType: 'PUT', strike: 100,
    expirationDate: '2026-12-18', dte: 38, spot: 105, spotSource: 's', spotObservedAt: AS_OF, asOf: AS_OF, premium: 1, premiumNetUSD: 100,
    rocAnnualizedPct: 20, delta: -0.25, iv: 0.3, confluencePct: null, confluenceState: 'NO_EVALUABLE', confluenceLabel: '',
    popPct: null, monteCarloStatus: 'NOT_RUN', finalist: false, contract: {} as never, results, ...over,
  };
}
const NO_FILTERS: ScreenerFilters = { ...DEFAULT_FILTERS, minConfluencePct: 0, minAnnualizedPct: 0 };
const sel = (enabled: CoreId[], weights: CoreSelection['weights'] = {}): CoreSelection => ({ enabled, weights });
const order = (list: Opportunity[], s: CoreSelection, key: Parameters<typeof rankOpportunities>[2] = 'confluence') =>
  rankOpportunities(list, s, key, NO_FILTERS).ranked.map((r) => r.opportunity.symbol);

const A = () => opp('AAA', { TECNICO: ['PASS', 0.9], INDICADORES: ['FAIL', 0.2] });
const B = () => opp('BBB', { TECNICO: ['FAIL', 0.2], INDICADORES: ['PASS', 0.9] });

describe('selección y deselección de cores', () => {
  it('desactivar un core reordena la tabla y el core desactivado no participa ni se cuenta', () => {
    const list = [A(), B()];
    expect(order(list, sel(['TECNICO']))).toEqual(['AAA', 'BBB']);
    expect(order(list, sel(['INDICADORES']))).toEqual(['BBB', 'AAA']);
    const onlyTec = summarize(list[0]!, sel(['TECNICO']));
    expect(onlyTec).toMatchObject({ enabledCount: 1, evaluableCount: 1, favorableCount: 1, neutralizedCount: 0 });
    expect(onlyTec.rows.map((r) => r.coreId)).toEqual(['TECNICO']);
  });

  it('desactivado ≠ UNAVAILABLE: el primero no se cuenta; el segundo cuenta como «sin datos» con peso efectivo 0', () => {
    const o = opp('CCC', { TECNICO: ['PASS', 0.8], FUNDAMENTAL: ['UNAVAILABLE', 0] });
    const withFund = summarize(o, sel(['TECNICO', 'FUNDAMENTAL']));
    expect(withFund).toMatchObject({ enabledCount: 2, evaluableCount: 1, neutralizedCount: 1, favorableCount: 1, incomplete: true });
    const withoutFund = summarize(o, sel(['TECNICO']));
    expect(withoutFund).toMatchObject({ enabledCount: 1, neutralizedCount: 0, incomplete: false });
    expect(withFund.confluencePct).toBe(withoutFund.confluencePct); // el UNAVAILABLE no altera el cálculo, tampoco inventa un 0
  });

  it('sin cores evaluables → NO_EVALUABLE (sin puntuación), fuera del ranking y listado aparte', () => {
    const dead = opp('DDD', { TECNICO: ['UNAVAILABLE', 0], INDICADORES: ['UNAVAILABLE', 0] });
    const r = rankOpportunities([A(), dead], DEFAULT_SELECTION, 'confluence', NO_FILTERS);
    expect(r.ranked.map((x) => x.opportunity.symbol)).toEqual(['AAA']);
    expect(r.notEvaluable.map((x) => x.opportunity.symbol)).toEqual(['DDD']);
    expect(r.notEvaluable[0]!.summary).toMatchObject({ state: 'NO_EVALUABLE', confluencePct: null });
    // Todos los cores desactivados: nadie es evaluable; nunca un 0 % falso.
    const none = rankOpportunities([A(), B()], sel([]), 'confluence', NO_FILTERS);
    expect(none.ranked).toEqual([]);
    expect(none.notEvaluable).toHaveLength(2);
  });
});

describe('pesos y recálculo de confluencia', () => {
  it('cambiar pesos recalcula la confluencia y el orden (sin nuevo escaneo)', () => {
    const list = [A(), B()];
    const even = rankOpportunities(list, sel(['TECNICO', 'INDICADORES']), 'confluence', NO_FILTERS).ranked.map((r) => r.summary.confluencePct);
    expect(even[0]).toBeCloseTo(even[1]!); // 0.9/0.2 simétricos con pesos iguales
    expect(order(list, sel(['TECNICO', 'INDICADORES'], { TECNICO: 4 }))).toEqual(['AAA', 'BBB']);
    expect(order(list, sel(['TECNICO', 'INDICADORES'], { INDICADORES: 4 }))).toEqual(['BBB', 'AAA']);
    const heavy = summarize(list[0]!, sel(['TECNICO', 'INDICADORES'], { TECNICO: 4 }));
    const light = summarize(list[0]!, sel(['TECNICO', 'INDICADORES'], { TECNICO: 1 }));
    expect(heavy.confluencePct!).toBeGreaterThan(light.confluencePct!);
  });

  it('la confluencia no es la PoP: la PoP queda aparte y no altera la confluencia', () => {
    const o = opp('EEE', { TECNICO: ['PASS', 0.7] }, { popPct: 91 });
    expect(summarize(o, sel(['TECNICO'])).confluencePct).not.toBe(91);
  });
});

describe('Top 5 / Top 10 y criterios de orden', () => {
  const many = Array.from({ length: 12 }, (_, i) => opp(`S${String(i).padStart(2, '0')}`, { TECNICO: ['PASS', 0.5 + i * 0.03] }, { premiumNetUSD: 100 + (i % 5) * 10, rocAnnualizedPct: 10 + ((i * 7) % 12), iv: 0.2 + i * 0.01 }));

  it('devuelve las empresas evaluables ordenadas; el recorte Top N es el prefijo del ranking', () => {
    const r = rankOpportunities(many, sel(['TECNICO']), 'confluence', NO_FILTERS).ranked;
    expect(r).toHaveLength(12);
    expect(r[0]!.opportunity.symbol).toBe('S11');
    expect(r.slice(0, 5).map((x) => x.opportunity.symbol)).toEqual(r.map((x) => x.opportunity.symbol).slice(0, 5));
    expect(r.slice(0, 10)).toHaveLength(10);
  });

  it('ordena por prima, rendimiento, IV, DTE y proporción de favorables (nulos al final)', () => {
    const byPremium = rankOpportunities(many, sel(['TECNICO']), 'premium', NO_FILTERS).ranked.map((r) => r.opportunity.premiumNetUSD);
    expect([...byPremium].sort((a, b) => (b ?? 0) - (a ?? 0))).toEqual(byPremium);
    const byRoc = rankOpportunities(many, sel(['TECNICO']), 'roc', NO_FILTERS).ranked.map((r) => r.opportunity.rocAnnualizedPct);
    expect([...byRoc].sort((a, b) => (b ?? 0) - (a ?? 0))).toEqual(byRoc);
    expect(rankOpportunities(many, sel(['TECNICO']), 'iv', NO_FILTERS).ranked[0]!.opportunity.symbol).toBe('S11');
    const withPop = [opp('P1', { TECNICO: ['PASS', 0.6] }, { popPct: 80 }), opp('P2', { TECNICO: ['PASS', 0.9] })];
    expect(order(withPop, sel(['TECNICO']), 'pop')).toEqual(['P1', 'P2']); // sin PoP al final, nunca como 0
    const fav = [opp('F1', { TECNICO: ['PASS', 0.6], INDICADORES: ['FAIL', 0.1] }), opp('F2', { TECNICO: ['PASS', 0.6], INDICADORES: ['PASS', 0.6] })];
    expect(order(fav, sel(['TECNICO', 'INDICADORES']), 'favorable')).toEqual(['F2', 'F1']);
  });

  it('respeta los filtros de estrategia, rendimiento y confluencia mínima', () => {
    const list = [opp('AAA', { ESTRATEGIA_PROPIA: ['PASS', 0.9] }), opp('LOW', { ESTRATEGIA_PROPIA: ['PASS', 0.9] }, { rocAnnualizedPct: 1 }), opp('CC', { ESTRATEGIA_PROPIA: ['PASS', 0.9] }, { strategy: 'COVERED_CALL' })];
    const filtered = rankOpportunities(list, sel(['ESTRATEGIA_PROPIA']), 'confluence', { ...DEFAULT_FILTERS, minAnnualizedPct: 15, minConfluencePct: 50 });
    expect(filtered.ranked.map((r) => r.opportunity.symbol)).toEqual(['AAA']);
  });
});

describe('comparación justa entre candidatos con distinta profundidad de evaluación', () => {
  it('una confluencia sin Monte Carlo (preliminar) nunca se intercala con una completa aunque sea mayor', () => {
    const complete = opp('CMP', { TECNICO: ['PASS', 0.55], MONTE_CARLO: ['PASS', 0.7] }, { finalist: true });
    const prelim = opp('PRE', { TECNICO: ['PASS', 0.99] });
    const r = rankOpportunities([prelim, complete], sel(['TECNICO', 'MONTE_CARLO']), 'confluence', NO_FILTERS).ranked;
    expect(r.map((x) => x.opportunity.symbol)).toEqual(['CMP', 'PRE']);
    expect(r[0]).toMatchObject({ stage: 'COMPLETE', pendingCores: [] });
    expect(r[1]).toMatchObject({ stage: 'PRELIMINARY', pendingCores: ['MONTE_CARLO'] });
  });

  it('sin Monte Carlo seleccionado todas las filas son completas y se comparan sobre la misma base', () => {
    const r = rankOpportunities([A(), B()], sel(['TECNICO', 'INDICADORES']), 'confluence', NO_FILTERS).ranked;
    expect(r.every((x) => x.stage === 'COMPLETE')).toBe(true);
  });

  it('baja cobertura (menos de la mitad de los cores activados con dato) se ordena después de la cobertura adecuada', () => {
    const wide = opp('WID', { TECNICO: ['PASS', 0.5], INDICADORES: ['PASS', 0.5], FUNDAMENTAL: ['PASS', 0.5], NOTICIAS: ['PASS', 0.5] });
    const thin = opp('THN', { TECNICO: ['PASS', 0.99], INDICADORES: ['UNAVAILABLE', 0], FUNDAMENTAL: ['UNAVAILABLE', 0], NOTICIAS: ['UNAVAILABLE', 0] });
    const s = sel(['TECNICO', 'INDICADORES', 'FUNDAMENTAL', 'NOTICIAS']);
    const r = rankOpportunities([thin, wide], s, 'confluence', NO_FILTERS).ranked;
    expect(r.map((x) => x.opportunity.symbol)).toEqual(['WID', 'THN']);
    expect(r[1]!.lowCoverage).toBe(true);
    expect(r[0]!.lowCoverage).toBe(false);
  });

  it('un core activado después del escaneo y sin resultado en ninguna fila se informa como pendiente, no como evaluado', () => {
    const r = rankOpportunities([A(), B()], sel(['TECNICO', 'INDICADORES', 'NOTICIAS']), 'confluence', NO_FILTERS);
    expect(r.pendingCores).toEqual(['NOTICIAS']);
    expect(r.ranked.every((x) => x.stage === 'PRELIMINARY')).toBe(true);
  });
});

describe('coherencia con el análisis detallado (mismo motor)', () => {
  it('el resumen del ranking coincide con computeConfluence aplicado a los mismos resultados, cores y pesos', () => {
    const o = opp('AAA', { TECNICO: ['PASS', 0.9], INDICADORES: ['FAIL', 0.2], NOTICIAS: ['UNAVAILABLE', 0] });
    const s = sel(['TECNICO', 'INDICADORES', 'NOTICIAS'], { TECNICO: 3 });
    const modo2 = computeConfluence(o.results, s.enabled, s.weights, { symbol: 'AAA', strategy: 'CASH_SECURED_PUT', asOf: AS_OF });
    expect(summarize(o, s)).toEqual(modo2);
  });

  it('sameSelection distingue cores y pesos; el peso por defecto es 1', () => {
    expect(sameSelection(DEFAULT_SELECTION, sel([...CORE_IDS], { TECNICO: 1 }))).toBe(true);
    expect(sameSelection(DEFAULT_SELECTION, sel([...CORE_IDS], { TECNICO: 2 }))).toBe(false);
    expect(sameSelection(DEFAULT_SELECTION, sel(['TECNICO']))).toBe(false);
  });
});

describe('escaneo escalonado con la selección del usuario', () => {
  const provider = () => {
    const calls: CoreEvaluationRequest[] = [];
    const p: ICoreEvaluationProvider = {
      id: 'FAKE',
      evaluate: vi.fn(async (req: CoreEvaluationRequest) => {
        calls.push(req);
        return (req.only ?? CORE_IDS).map((id) => dto(id, 'PASS', 0.7, { symbol: req.symbol, strategy: req.strategy, asOf: req.asOf, evaluatedAt: req.evaluatedAt }));
      }),
    };
    return { p, calls };
  };
  const deps = (p: ICoreEvaluationProvider, selection: CoreSelection, extra: Record<string, unknown> = {}) => ({
    loadMarket: async (s: string) => bundleFixture(s), provider: p, yieldToUi: async () => {}, selection, ...extra,
  });
  const run = (selection: CoreSelection, symbols = ['AAA', 'BBB']) => {
    const { p, calls } = provider();
    return runStagedScan(symbols, 'CASH_SECURED_PUT', NO_FILTERS, deps(p, selection), () => {}).then((out) => ({ out, calls }));
  };

  it('etapa 1 evalúa solo los cores seleccionados (sin Monte Carlo) y Monte Carlo solo corre si está seleccionado', async () => {
    const a = await run(sel(['TECNICO']));
    expect(a.calls.every((c) => c.only?.join() === 'TECNICO')).toBe(true);
    expect(a.out.monteCarloRuns).toBe(0);
    expect(a.out.opportunities.every((o) => !o.finalist && o.results.every((r) => r.coreId === 'TECNICO'))).toBe(true);
    const b = await run(sel(['TECNICO', 'MONTE_CARLO']));
    expect(b.out.monteCarloRuns).toBe(2);
    expect(b.calls.filter((c) => c.only?.join() === 'MONTE_CARLO')).toHaveLength(2);
  });

  it('los finalistas de Monte Carlo (Top pedido, por defecto 5) no limitan la cantidad de empresas del ranking', async () => {
    const symbols = ['A1', 'A2', 'A3', 'A4', 'A5', 'A6', 'A7'];
    const { out } = await run(sel(['TECNICO', 'MONTE_CARLO']), symbols);
    expect(out.opportunities).toHaveLength(7);
    expect(out.opportunities.filter((o) => o.finalist)).toHaveLength(5);
    const ranked = rankOpportunities(out.opportunities, sel(['TECNICO', 'MONTE_CARLO']), 'confluence', NO_FILTERS).ranked;
    expect(ranked).toHaveLength(7);
    expect(ranked.slice(0, 5).every((r) => r.stage === 'COMPLETE')).toBe(true);
    expect(ranked.slice(5).every((r) => r.stage === 'PRELIMINARY')).toBe(true);
  });

  it('solo Monte Carlo seleccionado: la etapa 1 no evalúa cores y los no finalistas quedan preliminares', async () => {
    const { out, calls } = await run(sel(['MONTE_CARLO']), ['A1', 'A2', 'A3', 'A4', 'A5', 'A6']);
    expect(calls.filter((c) => c.only?.join() !== 'MONTE_CARLO')).toEqual([]);
    expect(out.opportunities.filter((o) => o.finalist)).toHaveLength(5);
    expect(out.opportunities.filter((o) => !o.finalist).every((o) => o.results.length === 0)).toBe(true);
  });

  it('feeds generales: FUNDAMENTAL/NOTICIAS se piden por contrato candidato solo si están seleccionados; un fallo no inventa datos', async () => {
    const { p, calls } = provider();
    const now = () => '2026-11-10T20:59:00.000Z'; // D-T/R(a): reloj controlado tras cargas, anterior al piso fetchedAt.
    const loadSupplementary = vi.fn(async () => ({ supplementary: { FUNDAMENTAL: { x: 1 } }, observedAt: ['2026-11-10T21:00:30.000Z'] }));
    await runStagedScan(['AAA'], 'CASH_SECURED_PUT', NO_FILTERS, deps(p, sel(['TECNICO']), { loadSupplementary, now }), () => {});
    expect(loadSupplementary).not.toHaveBeenCalled();
    const out = await runStagedScan(['AAA'], 'CASH_SECURED_PUT', NO_FILTERS, deps(p, sel(['TECNICO', 'FUNDAMENTAL']), { loadSupplementary, now }), () => {});
    expect(loadSupplementary).toHaveBeenCalledTimes(1);
    expect(calls.at(-1)!.supplementary).toEqual({ FUNDAMENTAL: { x: 1 } });
    expect(calls.at(-1)!.asOf).toBe('2026-11-10T21:00:00.000Z'); // D-T/R(a): piso fetchedAt, no fecha futura del feed.
    expect(out.opportunities[0]!.asOf).toBe('2026-11-10T21:00:00.000Z');
    const failing = vi.fn(async () => { throw new Error('503'); });
    const bad = await runStagedScan(['AAA'], 'CASH_SECURED_PUT', NO_FILTERS, deps(p, sel(['TECNICO', 'FUNDAMENTAL']), { loadSupplementary: failing, now }), () => {});
    expect(calls.at(-1)!.supplementary).toBeUndefined();
    expect(bad.opportunities).toHaveLength(1);
  });
});
