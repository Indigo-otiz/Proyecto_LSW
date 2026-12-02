import { z } from 'zod';
import { MoneyCentsSchema } from './money.js';
import { NonNegativeSafeIntegerSchema, PositiveSafeIntegerSchema } from '../common/numbers.js';

export const CspCollateralRequirementSchema = z.strictObject({
  strikeCents: MoneyCentsSchema,
  contractsCount: PositiveSafeIntegerSchema,
  multiplier: PositiveSafeIntegerSchema.default(100),
  requiredCollateralCents: MoneyCentsSchema,
});
export type CspCollateralRequirement = z.infer<typeof CspCollateralRequirementSchema>;

export const CspAdequacyCheckSchema = z.strictObject({
  totalCashCents: MoneyCentsSchema,
  reservedCollateralCents: MoneyCentsSchema,
  availableFreeCashCents: MoneyCentsSchema,
  requiredCollateralCents: MoneyCentsSchema,
  isAdequate: z.boolean(),
  deficitCents: MoneyCentsSchema,
});
export type CspAdequacyCheck = z.infer<typeof CspAdequacyCheckSchema>;

export const CoveredCallCoverageRequirementSchema = z.strictObject({
  contractsCount: PositiveSafeIntegerSchema,
  multiplier: PositiveSafeIntegerSchema.default(100),
  requiredShares: PositiveSafeIntegerSchema,
});
export type CoveredCallCoverageRequirement = z.infer<typeof CoveredCallCoverageRequirementSchema>;

export const CoveredCallAdequacyCheckSchema = z.strictObject({
  heldShares: NonNegativeSafeIntegerSchema,
  committedShares: NonNegativeSafeIntegerSchema,
  availableShares: NonNegativeSafeIntegerSchema,
  requiredShares: PositiveSafeIntegerSchema,
  isAdequate: z.boolean(),
  deficitShares: NonNegativeSafeIntegerSchema,
});
export type CoveredCallAdequacyCheck = z.infer<typeof CoveredCallAdequacyCheckSchema>;
