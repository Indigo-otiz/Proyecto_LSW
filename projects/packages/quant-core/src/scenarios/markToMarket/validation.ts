import { CONTRACT_VERSION, type DomainFailure } from '@sixseven/contracts/common';
import { EuropeanMarkToMarketRequestSchema, type EuropeanMarkToMarketRequest } from '@sixseven/contracts/strategies';

export function validateRequest(input: unknown): EuropeanMarkToMarketRequest | DomainFailure {
  const parsed = EuropeanMarkToMarketRequestSchema.safeParse(input);
  if (!parsed.success) return { category: 'VALIDATION', reasonCode: 'INVALID_INPUT' };
  if (parsed.data.contractVersion !== CONTRACT_VERSION) return { category: 'VALIDATION', reasonCode: 'UNSUPPORTED_CONTRACT_VERSION' };
  // Normalize echoed assumptions before delegating; parsing already cloned the input.
  for (const scenario of parsed.data.scenarios) if (scenario.assumptions.availability === 'AVAILABLE') {
    const assumptions = scenario.assumptions.value;
    for (const key of ['volatilityAnnual', 'riskFreeRateAnnual', 'dividendYieldAnnual', 'timeToExpiryYears'] as const)
      if (assumptions[key] === 0) assumptions[key] = 0;
  }
  return parsed.data;
}
