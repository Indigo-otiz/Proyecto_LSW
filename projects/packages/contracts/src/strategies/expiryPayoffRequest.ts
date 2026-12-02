import { z } from 'zod';
import { PnlRequestSchema } from './pnlRequest.js';

/** Specializes the shared request without changing readiness or mark-to-market. */
export const ExpiryPayoffRequestSchema = PnlRequestSchema.superRefine((input, ctx) => {
  const issue = (path: (string | number)[], message: string) => ctx.addIssue({ code: 'custom', path, message });
  const expiry = input.composition.legs[0]?.contract.expirationAt;
  if (!expiry) issue(['composition', 'legs'], 'At least one option leg is required');
  input.composition.legs.forEach((leg, index) => {
    if (leg.contract.expirationAt !== expiry)
      issue(['composition', 'legs', index, 'contract', 'expirationAt'], 'A common UTC expiration is required');
  });
  if (expiry && Date.parse(input.valuationAt) > Date.parse(expiry))
    issue(['valuationAt'], 'Valuation cannot follow expiration');
  if (input.fees.currency !== input.composition.currency) issue(['fees', 'currency'], 'Currency mismatch');
  const ids = new Set<string>();
  input.scenarios.forEach((scenario, index) => {
    if (ids.has(scenario.scenarioId)) issue(['scenarios', index, 'scenarioId'], 'Duplicate scenarioId');
    ids.add(scenario.scenarioId);
    if (scenario.valuationMode !== 'EXPIRY_PAYOFF') issue(['scenarios', index, 'valuationMode'], 'EXPIRY_PAYOFF required');
    if (scenario.expirationAt !== expiry) issue(['scenarios', index, 'expirationAt'], 'Expiration mismatch');
    if (scenario.assumptions.availability !== 'UNAVAILABLE' || scenario.assumptions.reason.code !== 'NOT_APPLICABLE')
      issue(['scenarios', index, 'assumptions'], 'Terminal scenarios require NOT_APPLICABLE assumptions');
  });
});
export type ExpiryPayoffRequest = z.infer<typeof ExpiryPayoffRequestSchema>;
