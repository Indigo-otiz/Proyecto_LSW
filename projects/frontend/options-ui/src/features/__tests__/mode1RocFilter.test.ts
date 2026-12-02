// [M1UX-04] Filtro de rendimiento anual de Modo 1 al 0 %: no existe un 15 % oculto, el RoC anualizado se sigue calculando
// y mostrando, y la preselección de Monte Carlo conserva su requisito de RoC calculable y no negativo. Fixtures sintéticos.
import { describe, expect, it } from 'vitest';
import type { CoreId } from '@sixseven/contracts';
import { CORE_IDS } from '../confluence/confluenceTypes';
import type { ICoreEvaluationProvider } from '../confluence/coreProvider';
import { rankOpportunities } from '../screener/ranking';
import { runStagedScan } from '../screener/scanEngine';
import { DEFAULT_FILTERS, type ScreenerFilters } from '../screener/screenerTypes';
import { bundleFixture, dto, putRowFixture } from './helpers';

// Mismo filtro efectivo que inicia Modo 1 (OpportunityScreenerMode1: { ...DEFAULT_FILTERS, minAnnualizedPct: 0 }).
const MODE1_FILTERS: ScreenerFilters = { ...DEFAULT_FILTERS, minConfluencePct: 0, minAnnualizedPct: 0 };
const provider: ICoreEvaluationProvider = {
  id: 'fijo',
  evaluate: async (req) => (req.only ?? CORE_IDS).map((id) => dto(id, 'PASS', 0.6, { symbol: req.symbol, strategy: req.strategy, asOf: req.asOf, evaluatedAt: req.evaluatedAt })),
};
// POS: prima 1.50 × 100 − 100 USD de comisión > 0. NEG: prima 0.50 × 100 − 100 USD < 0 (RoC calculable y negativo).
const loadMarket = async (s: string) => {
  const b = bundleFixture(s);
  const strike = Math.round(b.spot!.price * 0.95);
  const mid = s === 'NEG' ? 0.5 : 1.5;
  return { ...b, chain: [putRowFixture(strike, -0.25, { bid: mid - 0.05, ask: mid + 0.05, mid })] };
};

describe('[M1UX-04] Modo 1 sin filtro de rendimiento anual mínimo', () => {
  it('el 15 % anterior queda desactivado: un RoC negativo sigue listado y visible en el ranking, pero no llega a Monte Carlo', async () => {
    expect(DEFAULT_FILTERS.minAnnualizedPct).toBe(15); // el valor por defecto del motor no cambia; Modo 1 usa 0
    const enabled: CoreId[] = ['TECNICO', 'MONTE_CARLO'];
    const out = await runStagedScan(['POS', 'NEG'], 'CASH_SECURED_PUT', MODE1_FILTERS,
      { loadMarket, provider, yieldToUi: async () => {}, selection: { enabled, weights: {} }, assumptions: { totalFees: 100, contractQuantity: 1 } }, () => {});
    const pos = out.opportunities.find((o) => o.symbol === 'POS')!;
    const neg = out.opportunities.find((o) => o.symbol === 'NEG')!;
    // RoC anualizado calculado para ambos (fórmula sin cambios)
    expect(pos.rocAnnualizedPct).not.toBeNull();
    expect(neg.rocAnnualizedPct).not.toBeNull();
    expect(pos.rocAnnualizedPct!).toBeGreaterThan(0);
    expect(neg.rocAnnualizedPct!).toBeLessThan(0);
    // preselección de Monte Carlo: exige RoC calculable y no negativo
    expect(pos.finalist).toBe(true);
    expect(neg.finalist).toBe(false);
    // sin filtro oculto: con 0 % ambas oportunidades siguen en el ranking, que puede ordenarse por RoC
    const ranked = rankOpportunities(out.opportunities, { enabled, weights: {} }, 'roc', MODE1_FILTERS);
    const symbols = ranked.ranked.map((r) => r.opportunity.symbol);
    expect(symbols).toEqual(expect.arrayContaining(['POS', 'NEG']));
    expect(symbols.indexOf('POS')).toBeLessThan(symbols.indexOf('NEG'));
  });
});
