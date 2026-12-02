import { describe, expect, it, vi } from 'vitest';
import type { CoreId } from '@sixseven/contracts';
import { CORE_IDS } from '../confluence/confluenceTypes';
import { LocalCoreEvaluationProvider, type CoreEvaluationRequest, type ICoreEvaluationProvider } from '../confluence/coreProvider';
import { rankOpportunities, type CoreSelection } from '../screener/ranking';
import { runMonteCarloStage, runStagedScan } from '../screener/scanEngine';
import { DEFAULT_FILTERS, OFFICIAL_MC_PATHS, type ScanAction, type ScreenerFilters } from '../screener/screenerTypes';
import { bundleFixture, dto, putRowFixture } from './helpers';

// Finalistas de Monte Carlo = Top pedido al iniciar el escaneo (5 o 10). Fixtures sintéticos; nada es dato real.
const NO_FILTERS: ScreenerFilters = { ...DEFAULT_FILTERS, minConfluencePct: 0, minAnnualizedPct: 0 };
const sel = (enabled: CoreId[]): CoreSelection => ({ enabled, weights: {} });
const names = (n: number) => Array.from({ length: n }, (_, i) => `S${String(i + 1).padStart(2, '0')}`);

function spy(inner?: ICoreEvaluationProvider) {
  const calls: CoreEvaluationRequest[] = [];
  const p: ICoreEvaluationProvider = {
    id: 'spy',
    evaluate: async (req) => {
      calls.push(req);
      return inner ? inner.evaluate(req) : (req.only ?? CORE_IDS).map((id) => dto(id, 'PASS', 0.6, { symbol: req.symbol, strategy: req.strategy, asOf: req.asOf, evaluatedAt: req.evaluatedAt }));
    },
  };
  return { p, calls, mc: () => calls.filter((c) => c.only?.join() === 'MONTE_CARLO') };
}
const scan = (p: ICoreEvaluationProvider, symbols: string[], selection: CoreSelection, maxFinalists?: number, dispatch: (a: ScanAction) => void = () => {}) =>
  runStagedScan(symbols, 'CASH_SECURED_PUT', NO_FILTERS, { loadMarket: async (s) => bundleFixture(s), provider: p, yieldToUi: async () => {}, selection, ...(maxFinalists ? { maxFinalists } : {}) }, dispatch);

describe('finalistas de Monte Carlo según el Top solicitado', () => {
  it('Top 5 → hasta 5 simulaciones; Top 10 → hasta 10; el valor por defecto sigue siendo 5', async () => {
    const s5 = spy(); const o5 = await scan(s5.p, names(12), sel(['TECNICO', 'MONTE_CARLO']), 5);
    expect(s5.mc()).toHaveLength(5);
    expect(o5.monteCarloRuns).toBe(5);
    const s10 = spy(); const o10 = await scan(s10.p, names(12), sel(['TECNICO', 'MONTE_CARLO']), 10);
    expect(s10.mc()).toHaveLength(10);
    expect(o10.opportunities.filter((o) => o.finalist)).toHaveLength(10);
    const sd = spy(); await scan(sd.p, names(12), sel(['TECNICO', 'MONTE_CARLO']));
    expect(sd.mc()).toHaveLength(5);
  });

  it('menos candidatos elegibles que el Top: simula solo los disponibles y lo declara (cobertura)', async () => {
    const s = spy(); const actions: ScanAction[] = [];
    const out = await scan(s.p, names(7), sel(['TECNICO', 'MONTE_CARLO']), 10, (a) => actions.push(a));
    expect(s.mc()).toHaveLength(7);
    expect(actions.find((a) => a.type === 'STAGE2')).toEqual({ type: 'STAGE2', finalists: 7 });
    expect(rankOpportunities(out.opportunities, sel(['TECNICO', 'MONTE_CARLO']), 'confluence', NO_FILTERS).ranked).toHaveLength(7);
  });

  it('solo Monte Carlo, combinación con otros cores y Monte Carlo desactivado', async () => {
    const only = spy(); await scan(only.p, names(12), sel(['MONTE_CARLO']), 10);
    expect(only.calls).toHaveLength(10);
    expect(only.mc()).toHaveLength(10);
    const mix = spy(); await scan(mix.p, names(12), sel(['TECNICO', 'INDICADORES', 'MONTE_CARLO']), 10);
    expect(mix.calls.filter((c) => c.only?.join() !== 'MONTE_CARLO')).toHaveLength(12);
    expect(mix.mc()).toHaveLength(10);
    const off = spy(); const o = await scan(off.p, names(12), sel(['TECNICO', 'INDICADORES']), 10);
    expect(off.mc()).toHaveLength(0);
    expect(o.monteCarloRuns).toBe(0);
  });

  it('pasar de Top 5 a Top 10 deja los 5 adicionales preliminares hasta completarlos; no se mezclan', async () => {
    const s = spy(); const selection = sel(['TECNICO', 'MONTE_CARLO']);
    const out = await scan(s.p, names(12), selection, 5);
    const rankedBefore = rankOpportunities(out.opportunities, selection, 'confluence', NO_FILTERS).ranked;
    expect(rankedBefore.slice(0, 5).every((r) => r.stage === 'COMPLETE')).toBe(true);
    expect(rankedBefore.slice(5, 10).every((r) => r.stage === 'PRELIMINARY')).toBe(true);
    const pending = rankedBefore.slice(5, 10).map((r) => r.opportunity);
    const runs = await runMonteCarloStage(pending, 'CASH_SECURED_PUT', selection, { provider: s.p, yieldToUi: async () => {} });
    expect(runs).toBe(5);
    expect(s.mc()).toHaveLength(10);
    const after = rankOpportunities(out.opportunities, selection, 'confluence', NO_FILTERS).ranked;
    expect(after.slice(0, 10).every((r) => r.stage === 'COMPLETE')).toBe(true);
    expect(after.slice(10).every((r) => r.stage === 'PRELIMINARY')).toBe(true);
    // Confluencia y PoP siguen separadas: la PoP es el score de Monte Carlo, la confluencia es otra magnitud.
    expect(after[0]!.opportunity.popPct).toBe(60);
    expect(after[0]!.opportunity.confluencePct).not.toBeNull();
  });

  it('cancelar durante la simulación detiene los finalistas restantes', async () => {
    const ctl = new AbortController(); const s = spy();
    const p: ICoreEvaluationProvider = { id: 'c', evaluate: async (r) => { const x = await s.p.evaluate(r); if (r.only?.join() === 'MONTE_CARLO') ctl.abort(); return x; } };
    const actions: ScanAction[] = [];
    await runStagedScan(names(8), 'CASH_SECURED_PUT', NO_FILTERS, { loadMarket: async (x) => bundleFixture(x), provider: p, yieldToUi: async () => {}, selection: sel(['MONTE_CARLO']), maxFinalists: 10, signal: ctl.signal }, (a) => actions.push(a));
    expect(s.mc()).toHaveLength(1);
    expect(actions.at(-1)).toMatchObject({ type: 'FAIL' });
  });

  it('cede el hilo entre simulaciones (no bloquea la interfaz)', async () => {
    const yieldToUi = vi.fn(async () => {});
    const s = spy();
    await runStagedScan(names(10), 'CASH_SECURED_PUT', NO_FILTERS, { loadMarket: async (x) => bundleFixture(x), provider: s.p, yieldToUi, selection: sel(['MONTE_CARLO']), maxFinalists: 10 }, () => {});
    expect(yieldToUi.mock.calls.length).toBeGreaterThanOrEqual(10);
  });
});

describe('criterio de preselección y reordenamiento', () => {
  // ROC anualizado creciente con el índice del símbolo (strike más bajo, misma prima).
  const bundles = (s: string) => {
    const i = Number(s.slice(1)); const b = bundleFixture(s);
    const spot = b.spot!.price; const strike = Math.round(spot * 0.95) - i;
    return { ...b, chain: [putRowFixture(strike, -0.25)] };
  };
  const scanRoc = (p: ICoreEvaluationProvider, selection: CoreSelection, n: number) =>
    runStagedScan(names(12), 'CASH_SECURED_PUT', NO_FILTERS, { loadMarket: async (s) => bundles(s), provider: p, yieldToUi: async () => {}, selection, maxFinalists: n }, () => {});

  it('solo Monte Carlo: sin confluencia previa, los finalistas son los de mayor rendimiento anualizado', async () => {
    const s = spy(); const out = await scanRoc(s.p, sel(['MONTE_CARLO']), 5);
    const finalists = out.opportunities.filter((o) => o.finalist).map((o) => o.symbol).sort();
    const topRoc = [...out.opportunities].sort((a, b) => (b.rocAnnualizedPct ?? 0) - (a.rocAnnualizedPct ?? 0)).slice(0, 5).map((o) => o.symbol).sort();
    expect(out.opportunities.every((o) => o.confluencePct === null || o.finalist)).toBe(true);
    expect(finalists).toEqual(topRoc);
    expect(new Set(out.opportunities.map((o) => o.rocAnnualizedPct)).size).toBeGreaterThan(1);
  });

  it('al completar pendientes el orden por PoP se recalcula: un pendiente con mejor PoP pasa al primer lugar', async () => {
    const selection = sel(['TECNICO', 'MONTE_CARLO']);
    const pop: Record<string, number> = { S12: 0.5, S11: 0.5, S10: 0.5, S09: 0.5, S08: 0.5, S01: 0.9 };
    const p: ICoreEvaluationProvider = { id: 'pop', evaluate: async (req) => (req.only ?? CORE_IDS).map((id) => dto(id, 'PASS', id === 'MONTE_CARLO' ? (pop[req.symbol] ?? 0.4) : 0.6, { symbol: req.symbol, strategy: req.strategy, asOf: req.asOf, evaluatedAt: req.evaluatedAt })) };
    const out = await scanRoc(p, selection, 5);
    const rank = () => rankOpportunities(out.opportunities, selection, 'pop', NO_FILTERS).ranked;
    expect(rank().slice(0, 5).every((r) => r.stage === 'COMPLETE')).toBe(true);
    expect(rank().some((r) => r.opportunity.symbol === 'S01' && r.stage === 'COMPLETE')).toBe(false);
    await runMonteCarloStage(out.opportunities.filter((o) => o.symbol === 'S01'), 'CASH_SECURED_PUT', selection, { provider: p, yieldToUi: async () => {} });
    expect(rank()[0]!.opportunity.symbol).toBe('S01');
    expect(rank()[0]!.stage).toBe('COMPLETE');
  });
});

describe('medición de tiempo real: Monte Carlo oficial (10,000 trayectorias) para Top 5 y Top 10', () => {
  it('mide y reporta; no supone que duplicar los finalistas duplica el tiempo', async () => {
    const real = new LocalCoreEvaluationProvider();
    const time = async (n: number) => {
      const t0 = performance.now();
      const out = await scan(real, names(12), sel(['MONTE_CARLO']), n);
      return { ms: performance.now() - t0, out };
    };
    await time(1); // calentamiento del motor
    const t5 = await time(5);
    const t10 = await time(10);
    for (const t of [t5, t10]) {
      for (const o of t.out.opportunities.filter((x) => x.finalist)) {
        const mc = o.results.find((r) => r.coreId === 'MONTE_CARLO')!;
        expect(mc.evidence.some((e) => e.observedValue === OFFICIAL_MC_PATHS)).toBe(true);
      }
    }
    expect(t5.out.monteCarloRuns).toBe(5);
    expect(t10.out.monteCarloRuns).toBe(10);
    // eslint-disable-next-line no-console
    console.log(`[MC-TIMING] Top5=${t5.ms.toFixed(0)} ms (${(t5.ms / 5).toFixed(0)} ms/finalista) · Top10=${t10.ms.toFixed(0)} ms (${(t10.ms / 10).toFixed(0)} ms/finalista) · razón=${(t10.ms / t5.ms).toFixed(2)}x`);
    expect(t10.ms).toBeGreaterThan(0);
  }, 120000);
});
