import { it, expect } from 'vitest';
import { spawnSync } from 'node:child_process';
import * as core from '@sixseven/quant-core';
import { PricingRequestSchema, GreeksResultSchema, GREEK_UNITS } from '@sixseven/contracts/quant';
import { DomainFailureSchema } from '@sixseven/contracts/common';
import { STRATEGY_CATALOG } from '@sixseven/contracts/strategies';
import { greekReferences, requestFor, rawRequest, metricNames, base } from './fixtures.js';
import { invalidRequests } from '../fixtures.js';
import { computed, metricValue, expectClose, toleranceFor } from './assertions.js';

it('V-BSG-8.1 exact public ESM surface and independent typed consumer', () => {
  expect(Object.keys(core).sort()).toEqual(['ACADEMIC_POLICY_C05', 'ACADEMIC_POLICY_C05_ID', 'ACADEMIC_POLICY_C05_VERSION', 'CoreRegistry', 'INDICADORES_DEFAULT_PARAMETERS', 'MAX_GENERATED_SCENARIOS', 'QUANT_CORE_CAPABILITIES', 'USER_MODIFIED_POLICY_SUFFIX', 'calculateConfluenceScore', 'calculateEuropeanImpliedVolatility', 'calculateEuropeanOptionGreeks', 'checkUnderlyingCoverage', 'coreRegistry', 'dominantIndicadoresHistoryParameter', 'evaluateEuropeanMarkToMarketScenarioSweep', 'evaluateEuropeanMarkToMarketScenarios', 'evaluateExpiryPayoffScenarios', 'evaluateExpiryScenarioSweep', 'evaluateSingleLegStrategy', 'evaluateUnderlyingComboStrategy', 'fundamentalCore', 'indicadoresPlugin', 'institucionalCore', 'isMonthlyExpiration', 'listEntryContracts', 'monteCarloPlugin', 'noticiasPlugin', 'observeCcTrend', 'observeCspSupport', 'observeFundamentalEligibility', 'priceEuropeanOption', 'priceOptionBinomialCrr', 'requiredIndicadoresBars', 'requiredWarmupSessions', 'runAutomaticBacktest', 'simulateHistoricalPosition', 'strategyPropiaCore', 'technicalCore', 'validateFundamentalPolicy', 'validateIndicadoresParameters', 'validateInstitutionalPolicy']);
  expect(core.QUANT_CORE_CAPABILITIES).toEqual({ pricing: 'IMPLEMENTED', greeks: 'IMPLEMENTED', impliedVolatility: 'IMPLEMENTED', binomial: 'IMPLEMENTED', pnl: 'NOT_IMPLEMENTED', expiryPayoffScenarios:'IMPLEMENTED', europeanMarkToMarketScenarios:'IMPLEMENTED', underlyingComboStrategies:'IMPLEMENTED', singleLegStrategies:'IMPLEMENTED', europeanScenarioSweeps:'IMPLEMENTED' });
  expect(Object.isFrozen(core.QUANT_CORE_CAPABILITIES)).toBe(true);
  expect(STRATEGY_CATALOG.every(x => x.status === 'IMPLEMENTED' && x.financialEvaluation === 'IMPLEMENTED')).toBe(true);
  const result = spawnSync(process.execPath, ['node_modules/typescript/bin/tsc', '-p', 'tests/tsconfig.consumer.json'], { encoding: 'utf8' });
  expect(result.stdout + result.stderr).toBe(''); expect(result.status).toBe(0);
});
it.each(['math/normalCdf', 'math/normalPdf', 'pricing/blackScholes', 'greeks/numericPolicy'])('V-BSG-8.1 private subpath %s remains inaccessible', async subpath => {
  const privateSpecifier = `@sixseven/quant-core/${subpath}`;
  await expect(import(privateSpecifier)).rejects.toThrow();
});
it.each(greekReferences)('V-BSG-8.1 emitted public function $id $type', row => {
  const result = core.calculateEuropeanOptionGreeks(requestFor(row, row.type));
  const payload = computed(result);
  for (const key of metricNames) expectClose(metricValue(payload, key), row.expected[key], toleranceFor(row.id, row.type, key));
  expect(payload.units).toEqual(GREEK_UNITS);
  expect(GreeksResultSchema.safeParse(result).success).toBe(true);
});
it.each(invalidRequests)('V-BSG-8.1 public boundary rejects $id', row => {
  const result = DomainFailureSchema.parse(core.calculateEuropeanOptionGreeks(row.input as Parameters<typeof core.calculateEuropeanOptionGreeks>[0]));
  expect(result.category).toBe('VALIDATION'); expect(result.reasonCode).toBe(row.reasonCode);
});
it('V-BSG-8.1 derived UTC/time and multiplier do not alter unit Greeks or metadata', () => {
  const raw = rawRequest(), { timeToExpiryYears: _time, ...valuation } = raw.valuation;
  const first = PricingRequestSchema.parse({ ...raw, valuation });
  const second = PricingRequestSchema.parse({ ...raw, valuation: { ...valuation, contract: { ...valuation.contract, multiplier: 100 } } });
  expect(first.valuation.timeToExpiryYears).toBe(1);
  expect(core.calculateEuropeanOptionGreeks(first)).toEqual(core.calculateEuropeanOptionGreeks(second));
  const result = GreeksResultSchema.parse(core.calculateEuropeanOptionGreeks(first));
  expect(result.context.calculationProvenance).toEqual({ kind: 'ALGORITHM', algorithmId: 'BLACK_SCHOLES_MERTON_GREEKS', algorithmVersion: '1.0.0' });
  expect(result.context.valuationAt).toBe('2026-01-01T00:00:00.000Z');
});
it('V-BSG-8.1 public support checks precede expiry and validation precedes support', () => {
  const raw = rawRequest({ ...base, T: 0, sigma: 0 }); raw.valuation.contract.exerciseStyle = 'AMERICAN';
  const request = PricingRequestSchema.parse(raw);
  const american = GreeksResultSchema.parse(core.calculateEuropeanOptionGreeks(request));
  expect(american.result.reason?.code).toBe('NOT_APPLICABLE');
  expect(american.context.calculationProvenance).toEqual({ kind: 'NONE', reason: 'NOT_APPLICABLE' });
  expect(GreeksResultSchema.parse(core.calculateEuropeanOptionGreeks({ ...request, modelId: 'UNKNOWN' })).result.reason?.code).toBe('UNSUPPORTED_MODEL');
  expect(core.calculateEuropeanOptionGreeks({ ...request, modelId: 'UNKNOWN', valuation: { ...request.valuation, spot: 0 } })).toMatchObject({ category: 'VALIDATION', reasonCode: 'INVALID_INPUT' });
});
