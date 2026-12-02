import { describe, expect, it } from 'vitest';
import { evaluateExpiryPayoffScenarios, evaluateEuropeanMarkToMarketScenarios } from '@sixseven/quant-core';
import { evaluate, request, references, mtm, terminal, type Spec } from './fixtures.js';

const covered = references[0]!.spec;
type Scenario = ReturnType<typeof evaluate>['scenarios'][number];
const pnlOf = (scenario: Scenario) => {
  if (scenario.result.availability !== 'AVAILABLE') throw new Error('scenario unavailable');
  return scenario.result.value;
};
const summaryOf = (scenario: Scenario) => {
  const { pnl } = pnlOf(scenario);
  if (pnl.availability !== 'AVAILABLE' || pnl.value.result.availability !== 'AVAILABLE') throw new Error('pnl unavailable');
  return pnl.value.result.value;
};

describe('UCS-04/05/06: delegated scenarios', () => {
  it('UCS-04-A: Covered Call terminal at 60 nets 700 (underlying 1000, option -300)', () => {
    const result = evaluate({ ...covered, prices: [60] });
    expect(summaryOf(result.scenarios[0]!)).toMatchObject({ total: 700, underlyingPnl: 1000, optionPnl: -300, fees: 0, valuationMode: 'EXPIRY_PAYOFF' });
  });

  it('UCS-04-B/05: projection equals each engine summary field by field', () => {
    const spec: Spec = { ...covered, fees: 3, prices: [40, 60], mtm: [{ price: 52 }, { price: 58, sigma: 0.35, rate: 0.01 }] };
    const input = request(spec);
    const { scenarios } = evaluate(input);
    const base = { inputId: input.inputId, composition: input.composition, valuationAt: input.valuationAt, fees: input.fees, contractVersion: input.contractVersion };
    const direct = evaluateExpiryPayoffScenarios({ ...base, scenarios: input.scenarios.filter(s => s.valuationMode === 'EXPIRY_PAYOFF') });
    const direct2 = evaluateEuropeanMarkToMarketScenarios({ ...base, scenarios: input.scenarios.filter(s => s.valuationMode === 'MARK_TO_MARKET') });
    if (!Array.isArray(direct) || !Array.isArray(direct2)) throw new Error('engine failure');
    const engines = [...direct, ...direct2];
    expect(scenarios).toHaveLength(4);
    scenarios.forEach((scenario, i) => {
      const engine = engines[i]!.result;
      if (engine.availability !== 'AVAILABLE') throw new Error('engine unavailable');
      expect(summaryOf(scenario)).toEqual(engine.value.summary.availability === 'AVAILABLE' ? engine.value.summary.value : null);
      expect(pnlOf(scenario).scenario).toEqual(engine.value.scenario);
      expect(scenario.context).toEqual(engines[i]!.context);
    });
  });

  it('UCS-06-A: mixed modes keep the consumer order, ids and modes', () => {
    const base = request({ ...covered });
    const scenarios = [mtm(52, 1), terminal(60, 2), mtm(58, 3), terminal(40, 4)];
    const { scenarios: out } = evaluate({ ...base, scenarios } as typeof base);
    expect(out.map(s => pnlOf(s).scenario.scenarioId)).toEqual(scenarios.map(s => s.scenarioId));
    expect(out.map(s => pnlOf(s).scenario.valuationMode)).toEqual(['MARK_TO_MARKET', 'EXPIRY_PAYOFF', 'MARK_TO_MARKET', 'EXPIRY_PAYOFF']);
    expect(out.map(s => summaryOf(s).valuationMode)).toEqual(['MARK_TO_MARKET', 'EXPIRY_PAYOFF', 'MARK_TO_MARKET', 'EXPIRY_PAYOFF']);
  });

  it('UCS-05-A: each MTM scenario uses its own assumptions', () => {
    const { scenarios } = evaluate({ ...covered, prices: [], mtm: [{ price: 55, sigma: 0.1 }, { price: 55, sigma: 0.6 }] });
    expect(summaryOf(scenarios[0]!).total).not.toBe(summaryOf(scenarios[1]!).total);
  });

  it('UCS-06-B: scenario greeks are not applicable and no Greeks are invoked', () => {
    const { scenarios } = evaluate({ ...covered, mtm: [{ price: 55 }] });
    for (const scenario of scenarios) expect(pnlOf(scenario).greeks).toMatchObject({ availability: 'UNAVAILABLE', reason: { code: 'NOT_APPLICABLE' } });
  });

  it('UCS-08-A/B: reservedCash changes nothing in scenarios or metrics and returns untouched', () => {
    const spec: Spec = { kind: 'CASH_SECURED_PUT', legs: [{ type: 'PUT', side: 'SHORT', strike: 50, premium: 3 }], prices: [40, 60], mtm: [{ price: 52 }] };
    const rich = evaluate({ ...spec, reservedCash: 5000 }), none = evaluate({ ...spec, reservedCash: 0 }), small = evaluate({ ...spec, reservedCash: 1 });
    expect(rich.scenarios).toEqual(none.scenarios);
    expect(rich.metrics).toEqual(none.metrics);
    expect(small.scenarios).toEqual(rich.scenarios);
    expect(rich.fundingContext).toEqual(request({ ...spec, reservedCash: 5000 }).fundingContext);
    expect(small.fundingContext.eligibility).toBe('NOT_ASSESSED');
  });

  it('UCS-06: the composition is returned unmodified', () => {
    const input = request({ ...references[3]!.spec, mtm: [{ price: 52 }] });
    expect(evaluate(input).composition).toEqual(input.composition);
  });
});
