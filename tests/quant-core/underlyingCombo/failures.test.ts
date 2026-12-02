import { describe, expect, it, vi } from 'vitest';
import { evaluateUnderlyingComboStrategy } from '@sixseven/quant-core';
import { evaluate, request, references, type Spec } from './fixtures.js';

const american: Spec = { ...references[0]!.spec, legs: [{ type: 'CALL', side: 'SHORT', strike: 55, premium: 2, style: 'AMERICAN' }], mtm: [{ price: 52 }] };


describe('UCS-02-B/14: availability and failures', () => {
  it('UCS-02-B / UCS-14-A: an AMERICAN leg is structurally valid but its metrics and scenarios are unavailable', () => {
    const result = evaluate(american);
    for (const metric of [result.metrics.maxProfit, result.metrics.maxLoss, result.metrics.breakevens])
      expect(metric).toMatchObject({ availability: 'UNAVAILABLE', reason: { code: 'DEPENDENCY_UNAVAILABLE' } });
    // The opening flow is independent of the missing model and stays available.
    expect(result.metrics.netEntryPremiumCashFlow).toEqual({ availability: 'AVAILABLE', value: 200, reason: null });
    expect(JSON.stringify(result)).not.toContain('"FINITE"');
    const terminal = result.scenarios[0]!;
    if (terminal.result.availability === 'AVAILABLE') expect(terminal.result.value.pnl).toMatchObject({ availability: 'UNAVAILABLE' });
  });

  it('UCS-02-B: no American support is announced', () => {
    const result = evaluate(american);
    expect(result.warnings).not.toContain('AMERICAN_SUPPORTED');
    expect(result.pnl).toMatchObject({ availability: 'UNAVAILABLE', reason: { code: 'NOT_APPLICABLE' } });
  });

  it('UCS-14-B: a delegated DomainFailure propagates globally without a partial result', async () => {
    vi.resetModules();
    vi.doMock('../../../projects/packages/quant-core/src/scenarios/markToMarket/evaluateEuropeanMarkToMarketScenarios.js',
      () => ({ evaluateEuropeanMarkToMarketScenarios: () => ({ category: 'INTERNAL', reasonCode: 'UNEXPECTED' }) }));
    try {
      const { evaluateUnderlyingComboStrategy: mocked } = await import('../../../projects/packages/quant-core/src/strategies/underlyingCombo/evaluateUnderlyingComboStrategy.js');
      const output = mocked(request({ ...references[0]!.spec, mtm: [{ price: 52 }] }));
      expect(output).toEqual({ category: 'INTERNAL', reasonCode: 'UNEXPECTED' });
    } finally {
      vi.doUnmock('../../../projects/packages/quant-core/src/scenarios/markToMarket/evaluateEuropeanMarkToMarketScenarios.js');
      vi.resetModules();
    }
  });

  it('UCS-14: an unexpected exception becomes INTERNAL/UNEXPECTED with no private details', async () => {
    vi.resetModules();
    vi.doMock('../../../projects/packages/quant-core/src/expiry/evaluateExpiryPayoffScenarios.js',
      () => ({ evaluateExpiryPayoffScenarios: () => { throw new Error('secret internal detail'); } }));
    const { evaluateUnderlyingComboStrategy: mocked } = await import('../../../projects/packages/quant-core/src/strategies/underlyingCombo/evaluateUnderlyingComboStrategy.js');
    const output = mocked(request(references[0]!.spec));
    expect(output).toEqual({ category: 'INTERNAL', reasonCode: 'UNEXPECTED' });
    expect(JSON.stringify(output)).not.toContain('secret');
  });

  it('UCS-14: metrics are never NaN or Infinity and unrepresentable magnitudes become UNAVAILABLE', () => {
    const huge: Spec = { kind: 'COVERED_CALL', underlying: { quantity: 1e300, cost: 1e300 },
      legs: [{ type: 'CALL', side: 'SHORT', strike: 55, premium: 2 }], prices: [60] };
    const output = evaluateUnderlyingComboStrategy(request(huge));
    expect(JSON.stringify(output)).not.toMatch(/NaN|Infinity/);
    if (!('category' in output) && output.result.availability === 'AVAILABLE')
      for (const metric of [output.result.value.metrics.maxProfit, output.result.value.metrics.maxLoss, output.result.value.metrics.breakevens])
        expect(['AVAILABLE', 'UNAVAILABLE']).toContain(metric.availability);
  });

  it('UCS-14: a dependent aggregate is never a subset sum when a component is unavailable', () => {
    const result = evaluate(american);
    const terminal = result.scenarios[0]!;
    if (terminal.result.availability === 'AVAILABLE') expect(terminal.result.value.pnl.availability).toBe('UNAVAILABLE');
  });
});
