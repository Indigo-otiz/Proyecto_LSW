import { it, expect } from 'vitest';
import * as core from '@sixseven/quant-core';
import { ImpliedVolatilityRequestSchema, ImpliedVolatilityResultSchema, type ImpliedVolatilityRequest, type ImpliedVolatilityResult } from '@sixseven/contracts/quant';
import type { DomainFailure } from '@sixseven/contracts/common';
import { references, rawRequest, request } from './fixtures.js';

const solve = (core as unknown as { calculateEuropeanImpliedVolatility: (input: ImpliedVolatilityRequest) => ImpliedVolatilityResult | DomainFailure }).calculateEuropeanImpliedVolatility;
function result(input: ImpliedVolatilityRequest) {
  const outcome = solve(input);
  expect(outcome).not.toHaveProperty('category');
  return ImpliedVolatilityResultSchema.parse(outcome);
}
function absent(input: ImpliedVolatilityRequest, code: string) {
  const outcome = result(input);
  expect(outcome.result).toMatchObject({ availability: 'UNAVAILABLE', value: null, reason: { code } });
  return outcome;
}
it('EIV-01 exposes a callable public IV function', () => { expect(solve).toBeTypeOf('function'); });
it.each(references)('EIV-07/11 recovers independent Call/Put reference $id', fixture => {
  for (const type of ['CALL', 'PUT'] as const) {
    const input = ImpliedVolatilityRequestSchema.parse(rawRequest(fixture, type));
    const outcome = result(input);
    expect(outcome.result.availability).toBe('AVAILABLE');
    expect(Math.abs(outcome.result.value!.volatilityAnnual - fixture.sigma)).toBeLessThanOrEqual(fixture.id === 'IV-SMALL' ? 1e-11 : 1e-9);
    expect(outcome.diagnostics.availability).toBe('AVAILABLE');
    expect(outcome.diagnostics.value!.residual).toBeLessThanOrEqual(input.solverOptions.priceTolerance);
    expect(outcome.diagnostics.value!.iterations).toBeLessThanOrEqual(200);
    const priced = core.priceEuropeanOption({ valuation: { ...input.valuation, volatilityAnnual: outcome.result.value!.volatilityAnnual }, modelId: 'BLACK_SCHOLES', contractVersion: input.contractVersion });
    expect(priced).not.toHaveProperty('category');
    if ('category' in priced || priced.result.availability !== 'AVAILABLE') throw new Error('Expected repricing');
    expect(Math.abs(priced.result.value.pricePerUnit - input.targetPremiumPerUnit)).toBeLessThanOrEqual(input.solverOptions.priceTolerance);
  }
});
it('EIV-08 correlates result metadata and diagnostic', () => {
  const outcome = result(request());
  expect(outcome.context).toEqual({ inputId: request().valuation.inputId, inputRef: { kind: 'OPTION_CONTRACT', id: request().valuation.contract.contractId },
    instrument: { underlyingSymbol: 'SPY' }, valuationAt: '2026-01-01T00:00:00.000Z', currency: 'USD', contractVersion: '1.0.0',
    calculationProvenance: { kind: 'ALGORITHM', algorithmId: 'EUROPEAN_IV_BISECTION', algorithmVersion: '1.0.0' } });
});
it.each([false, true])('EIV-03 rejects American before computation, expiry=%s', expiry => {
  const input = request(); input.valuation.contract.exerciseStyle = 'AMERICAN';
  if (expiry) { input.valuation.contract.expirationAt = input.valuation.valuationAt; input.valuation.timeToExpiryYears = 0; }
  const outcome = absent(input, 'UNSUPPORTED_MODEL');
  expect(outcome.context.calculationProvenance).toEqual({ kind: 'NONE', reason: 'NOT_IMPLEMENTED' });
  expect(outcome.diagnostics).toMatchObject({ availability: 'UNAVAILABLE', reason: { code: 'NOT_IMPLEMENTED' } });
});
it('EIV-03 consumes explicit price independent of source', () => {
  const outcomes = ['INPUT', 'BID', 'ASK', 'LAST', 'MID'].map(source => result({ ...request(), targetPriceSource: source as ImpliedVolatilityRequest['targetPriceSource'] }));
  for (const outcome of outcomes) expect(outcome).toEqual(outcomes[0]);
});
it.each([20, 21])('EIV-05 explains expiry target %s without discount overflow', target => {
  const input = request(); input.valuation.spot = 120; input.valuation.contract.expirationAt = input.valuation.valuationAt;
  input.valuation.timeToExpiryYears = 0; input.valuation.riskFreeRateAnnual = -1000; input.targetPremiumPerUnit = target;
  const outcome = absent(input, 'NO_SOLUTION');
  expect(outcome.result.reason!.message).toMatch(target === 20 ? /identificable/i : /incompatible/i);
  expect(outcome.diagnostics.availability).toBe('UNAVAILABLE');
});
it.each(['CALL', 'PUT'] as const)('EIV-04 distinguishes upper/lower bounds for %s', type => {
  const input = request(); input.valuation.contract.optionType = type; input.valuation.riskFreeRateAnnual = 0;
  input.targetPremiumPerUnit = 101; absent(input, 'NO_SOLUTION');
  const upper = core.priceEuropeanOption({ valuation: { ...input.valuation, volatilityAnnual: 100 }, modelId: 'BLACK_SCHOLES', contractVersion: '1.0.0' });
  if ('category' in upper || upper.result.availability !== 'AVAILABLE') throw new Error('Expected upper-price fixture');
  input.targetPremiumPerUnit = upper.result.value.pricePerUnit; absent(input, 'NO_SOLUTION');
  input.valuation.spot = type === 'CALL' ? 120 : 80; input.targetPremiumPerUnit = 19; absent(input, 'NO_SOLUTION');
});
it.each(['CALL', 'PUT'] as const)('EIV-04 rejects the literal undiscounted upper bound for %s', type => {
  const input = request(); input.valuation.contract.optionType = type;
  input.valuation.riskFreeRateAnnual = 0; input.targetPremiumPerUnit = 100;
  absent(input, 'NO_SOLUTION');
});
it('EIV-05 returns only exact zero and respects explicit positive bracket', () => {
  const input = request(); input.valuation.riskFreeRateAnnual = 0; input.targetPremiumPerUnit = 0;
  const outcome = result(input);
  expect(outcome.result.value).toEqual({ volatilityAnnual: 0 });
  expect(Object.is(outcome.result.value!.volatilityAnnual, -0)).toBe(false);
  expect(outcome.diagnostics.value).toEqual({ iterations: 0, residual: 0 });
  input.solverOptions.bracket = { low: .01, high: 1 }; absent(input, 'NON_CONVERGENCE');
});
it.each(['CALL', 'PUT'] as const)('EIV-05 classifies underflow and collapsed bounds for %s', type => {
  const input = request(); input.valuation.contract.optionType = type; input.valuation.dividendYieldAnnual = 1000;
  absent(input, 'NON_CONVERGENCE');
  input.valuation.dividendYieldAnnual = 0; input.valuation.spot = type === 'CALL' ? 1e100 : 1e-100;
  absent(input, 'NON_CONVERGENCE');
});
it('EIV-09 maps real discount overflow to dependency failure', () => {
  const input = request(); input.valuation.riskFreeRateAnnual = -1000;
  const outcome = absent(input, 'DEPENDENCY_UNAVAILABLE');
  expect(outcome.diagnostics.availability).toBe('UNAVAILABLE');
});
it('EIV-06 does not expand the explicit bracket', () => {
  const input = request(); input.solverOptions.bracket = { low: .3, high: .4 };
  absent(input, 'NON_CONVERGENCE');
  input.solverOptions.bracket = { low: .1, high: .3 };
  expect(result(input).result.value!.volatilityAnnual).toBeCloseTo(.2, 9);
});
it('EIV-06 expands beyond sigma one using a complementary pricing roundtrip', () => {
  const input = request(); input.valuation.riskFreeRateAnnual = 0;
  const priced = core.priceEuropeanOption({ valuation: { ...input.valuation, volatilityAnnual: 2 }, modelId: 'BLACK_SCHOLES', contractVersion: '1.0.0' });
  if ('category' in priced || priced.result.availability !== 'AVAILABLE') throw new Error('Expected price');
  input.targetPremiumPerUnit = priced.result.value.pricePerUnit;
  expect(result(input).result.value!.volatilityAnnual).toBeCloseTo(2, 9);
});
it('EIV-07 enforces budget including endpoints, with diagnostic of last candidate', () => {
  const input = request(); input.solverOptions.maxIterations = 1;
  const outcome = absent(input, 'NON_CONVERGENCE');
  expect(outcome.diagnostics.value!.iterations).toBe(1);
  const priced = core.priceEuropeanOption({ valuation: { ...input.valuation, volatilityAnnual: 1 }, modelId: 'BLACK_SCHOLES', contractVersion: '1.0.0' });
  if ('category' in priced || priced.result.availability !== 'AVAILABLE') throw new Error('Expected last price');
  expect(outcome.diagnostics.value!.residual).toBe(Math.abs(priced.result.value.pricePerUnit - input.targetPremiumPerUnit));
});
it('EIV-07 does not accept residual alone and terminates at representable stagnation', () => {
  const input = request(); input.solverOptions.priceTolerance = 100; input.solverOptions.maxIterations = 2;
  absent(input, 'NON_CONVERGENCE');
  input.solverOptions.maxIterations = Number.MAX_SAFE_INTEGER;
  input.solverOptions.priceTolerance = Number.MIN_VALUE; input.solverOptions.volatilityTolerance = Number.MIN_VALUE;
  const outcome = absent(input, 'NON_CONVERGENCE');
  expect(outcome.diagnostics.value!.iterations).toBeLessThan(2000);
});
it('EIV-09 preserves previous diagnostic when a positive candidate is outside pricing range', () => {
  const input = request(); input.solverOptions.bracket = { low: Number.MIN_VALUE, high: Number.MAX_VALUE };
  input.valuation.riskFreeRateAnnual = 0; input.valuation.contract.expirationAt = '2028-01-01T00:00:00Z'; input.valuation.timeToExpiryYears = 2;
  const outcome = absent(input, 'DEPENDENCY_UNAVAILABLE');
  expect(outcome.diagnostics.value!.iterations).toBe(2);
});
it('EIV-06 stops automatic expansion at its cap without claiming no global solution', () => {
  const input = request(); input.valuation.riskFreeRateAnnual = 0;
  input.valuation.contract.expirationAt = '2026-01-01T00:00:00.001Z'; input.valuation.timeToExpiryYears = .001 / 31_536_000;
  const priced = core.priceEuropeanOption({ valuation: { ...input.valuation, volatilityAnnual: 2048 }, modelId: 'BLACK_SCHOLES', contractVersion: '1.0.0' });
  if ('category' in priced || priced.result.availability !== 'AVAILABLE') throw new Error('Expected cap fixture');
  input.targetPremiumPerUnit = priced.result.value.pricePerUnit;
  const outcome = absent(input, 'NON_CONVERGENCE');
  expect(outcome.diagnostics.value!.iterations).toBe(11);
  input.solverOptions.bracket = { low: 1024, high: 4096 };
  expect(result(input).result.value!.volatilityAnnual).toBeCloseTo(2048, 7);
});
it('EIV-10 leaves frozen success, invalid and no-solution inputs deterministic', () => {
  function freeze<T>(value: T): T { if (value && typeof value === 'object') { for (const nested of Object.values(value)) freeze(nested); Object.freeze(value); } return value; }
  for (const input of [request(), { ...request(), targetPremiumPerUnit: -1 }, { ...request(), targetPremiumPerUnit: 1000 }]) {
    const before = structuredClone(input); freeze(input);
    expect(solve(input)).toEqual(solve(input)); expect(input).toEqual(before);
  }
});
