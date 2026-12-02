import { it, expect } from 'vitest';
import * as core from '@sixseven/quant-core';
import type { ImpliedVolatilityRequest, ImpliedVolatilityResult } from '@sixseven/contracts/quant';
import type { DomainFailure } from '@sixseven/contracts/common';
import { rawRequest, request } from './fixtures.js';
const solve = (core as unknown as { calculateEuropeanImpliedVolatility: (input: ImpliedVolatilityRequest) => ImpliedVolatilityResult | DomainFailure }).calculateEuropeanImpliedVolatility;
const invalid: { path: string; value: unknown; omit?: boolean }[] = [
  ...[0, -1].flatMap(value => [{ path: 'valuation.spot', value }, { path: 'valuation.contract.strike', value }]),
  { path: 'targetPremiumPerUnit', value: -1 }, { path: 'valuation.dividendYieldAnnual', value: -.01 },
  { path: 'valuation.dividendYieldAnnual', value: undefined, omit: true }, { path: 'valuation.contract.currency', value: 'EUR' },
  { path: 'valuation.contract.currency', value: undefined, omit: true }, { path: 'valuation.valuationAt', value: '2026-01-01T00:00:00' },
  { path: 'valuation.contract.expirationAt', value: '2025-01-01T00:00:00Z' }, { path: 'valuation.inputId', value: 'private-invalid-id' },
  { path: 'private-secret', value: 'private-secret-value' }, { path: 'solverOptions.bracket', value: { low: 1, high: .1 } },
  { path: 'solverOptions.bracket', value: { low: 0, high: 1 } },
  ...[0, -1].flatMap(value => [{ path: 'solverOptions.priceTolerance', value }, { path: 'solverOptions.volatilityTolerance', value }]),
  ...[0, 1.5, Number.MAX_SAFE_INTEGER + 1].map(value => ({ path: 'solverOptions.maxIterations', value })),
];
for (const path of ['valuation.spot', 'valuation.contract.strike', 'valuation.contract.multiplier', 'valuation.timeToExpiryYears',
  'valuation.riskFreeRateAnnual', 'valuation.dividendYieldAnnual', 'targetPremiumPerUnit', 'solverOptions.priceTolerance',
  'solverOptions.volatilityTolerance', 'solverOptions.maxIterations', 'solverOptions.bracket.low', 'solverOptions.bracket.high'])
  for (const value of [NaN, Infinity, -Infinity]) invalid.push({ path, value });
it.each(invalid)('EIV-02 rejects invalid $path=$value without leaks', ({ path, value, omit }) => {
  const input = { ...rawRequest(), solverOptions: { ...rawRequest().solverOptions, bracket: { low: .01, high: 1 } } } as Record<string, unknown>;
  const parts = path.split('.'); let target = input;
  for (const key of parts.slice(0, -1)) target = target[key] as Record<string, unknown>;
  const key = parts.at(-1)!; if (omit) delete target[key]; else target[key] = value;
  const outcome = solve(input as unknown as ImpliedVolatilityRequest);
  expect(outcome).toMatchObject({ category: 'VALIDATION', reasonCode: 'INVALID_INPUT' });
  expect(outcome).not.toHaveProperty('context');
  expect(JSON.stringify(outcome)).not.toContain('private-secret');
  expect(JSON.stringify(outcome)).not.toContain('private-invalid-id');
});
it('EIV-02 rejects unsupported contract version', () => { expect(solve({ ...request(), contractVersion: '2.0.0' })).toMatchObject({ category: 'VALIDATION', reasonCode: 'UNSUPPORTED_CONTRACT_VERSION' }); });
it('EIV-02 normalizes offsets and redundant time, with no rate or q defaults', () => {
  const input = request(); input.valuation.valuationAt = '2025-12-31T17:00:00-07:00';
  input.valuation.contract.expirationAt = '2026-12-31T17:00:00-07:00';
  input.valuation.timeToExpiryYears = 1 + 1 / 31_536_000;
  expect(solve(input)).toEqual(solve(request()));
  input.valuation.timeToExpiryYears = 1 + 1.001 / 31_536_000;
  expect(solve(input)).toMatchObject({ category: 'VALIDATION', reasonCode: 'INVALID_INPUT' });
});
