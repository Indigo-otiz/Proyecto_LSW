import { it, expect } from 'vitest';
import { STRATEGY_CATALOG } from '@sixseven/contracts/strategies';
import * as core from '@sixseven/quant-core';
import { PricingRequestSchema } from '@sixseven/contracts/quant';
import { pricingReferences, requestFor, rawRequest } from './fixtures.js';
import { computed, expectClose, regularTolerance, deepCallTolerance } from './assertions.js';

it('V-BSP-8.1 root ESM preserves pricing and adds the Greek function without exposing helpers', async () => {
  expect(Object.keys(core).sort()).toEqual(['ACADEMIC_POLICY_C05', 'ACADEMIC_POLICY_C05_ID', 'ACADEMIC_POLICY_C05_VERSION', 'CoreRegistry', 'INDICADORES_DEFAULT_PARAMETERS', 'MAX_GENERATED_SCENARIOS', 'QUANT_CORE_CAPABILITIES', 'USER_MODIFIED_POLICY_SUFFIX', 'calculateConfluenceScore', 'calculateEuropeanImpliedVolatility', 'calculateEuropeanOptionGreeks', 'checkUnderlyingCoverage', 'coreRegistry', 'dominantIndicadoresHistoryParameter', 'evaluateEuropeanMarkToMarketScenarioSweep', 'evaluateEuropeanMarkToMarketScenarios', 'evaluateExpiryPayoffScenarios', 'evaluateExpiryScenarioSweep', 'evaluateSingleLegStrategy', 'evaluateUnderlyingComboStrategy', 'fundamentalCore', 'indicadoresPlugin', 'institucionalCore', 'isMonthlyExpiration', 'listEntryContracts', 'monteCarloPlugin', 'noticiasPlugin', 'observeCcTrend', 'observeCspSupport', 'observeFundamentalEligibility', 'priceEuropeanOption', 'priceOptionBinomialCrr', 'requiredIndicadoresBars', 'requiredWarmupSessions', 'runAutomaticBacktest', 'simulateHistoricalPosition', 'strategyPropiaCore', 'technicalCore', 'validateFundamentalPolicy', 'validateIndicadoresParameters', 'validateInstitutionalPolicy']);
  expect(Object.isFrozen(core.QUANT_CORE_CAPABILITIES)).toBe(true);
  const privateSpecifier = '@sixseven/quant-core/math/normalCdf';
  await expect(import(privateSpecifier)).rejects.toThrow();
});
it.each(pricingReferences)('V-BSP-8.1 emitted public API prices fixed Call/Put $id', fixture => {
  for (const type of ['CALL', 'PUT'] as const) {
    const price = computed(core.priceEuropeanOption(requestFor(fixture, type))).pricePerUnit;
    expectClose(price, type === 'CALL' ? fixture.call : fixture.put,
      type === 'CALL' && fixture.id === 'Call de cola profunda' ? deepCallTolerance : regularTolerance);
  }
});
it('V-BSP-8.1 public consumer receives derived normalized time', () => {
  const raw = rawRequest(); const { timeToExpiryYears: _time, ...valuation } = raw.valuation;
  const request = PricingRequestSchema.parse({ ...raw, valuation });
  expect(request.valuation.timeToExpiryYears).toBe(1);
  expectClose(computed(core.priceEuropeanOption(request)).pricePerUnit, pricingReferences[0].call);
});
it('V-BSP-8.2 only Black-Scholes European pricing and Greeks are declared implemented', () => {
  expect(core.QUANT_CORE_CAPABILITIES).toEqual({ pricing: 'IMPLEMENTED', greeks: 'IMPLEMENTED', impliedVolatility: 'IMPLEMENTED', binomial: 'IMPLEMENTED', pnl: 'NOT_IMPLEMENTED', expiryPayoffScenarios:'IMPLEMENTED', europeanMarkToMarketScenarios:'IMPLEMENTED', underlyingComboStrategies:'IMPLEMENTED', singleLegStrategies:'IMPLEMENTED', europeanScenarioSweeps:'IMPLEMENTED' });
  expect(STRATEGY_CATALOG.every(x => x.status === 'IMPLEMENTED' && x.financialEvaluation === 'IMPLEMENTED')).toBe(true);
});
