import { z } from 'zod';
import { NonNegativeSafeIntegerSchema, PositiveSafeIntegerSchema, SafeIntegerSchema } from '../common/numbers.js';
import { MoneyCentsSchema } from './money.js';
import { availabilitySchema } from '../common/availability.js';

export const CspSimulationInputSchema = z.strictObject({
  strategyType: z.literal('CASH_SECURED_PUT').optional(),
  symbol: z.string().trim().min(1).toUpperCase(),
  underlyingPriceCents: MoneyCentsSchema,
  strikeCents: MoneyCentsSchema,
  premiumPerShareCents: MoneyCentsSchema,
  contractsCount: PositiveSafeIntegerSchema.default(1),
  daysToExpiration: PositiveSafeIntegerSchema,
});
export type CspSimulationInput = z.infer<typeof CspSimulationInputSchema>;


export const CspSimulationResultSchema = z.strictObject({
  strategyType: z.literal('CASH_SECURED_PUT'),
  symbol: z.string().trim().min(1).toUpperCase(),
  underlyingPriceCents: MoneyCentsSchema,
  strikeCents: MoneyCentsSchema,
  premiumPerShareCents: MoneyCentsSchema,
  contractsCount: PositiveSafeIntegerSchema,
  daysToExpiration: PositiveSafeIntegerSchema,
  requiredCollateralCents: MoneyCentsSchema,
  grossPremiumCents: MoneyCentsSchema,
  breakEvenPriceCents: MoneyCentsSchema,
  returnOnCollateralBasisPoints: NonNegativeSafeIntegerSchema,
  annualizedReturnBasisPoints: NonNegativeSafeIntegerSchema,
  bufferPercentageBasisPoints: SafeIntegerSchema,
  estimatedProbabilityOfProfitPct: z.number().min(0).max(100).nullable(),
  probabilityOfProfit: availabilitySchema(z.number().min(0).max(100)),
  probabilityOfProfitSource: z.string().min(1),
});
export type CspSimulationResult = z.infer<typeof CspSimulationResultSchema>;

export const CoveredCallSimulationInputSchema = z.strictObject({
  strategyType: z.literal('COVERED_CALL').optional(),
  symbol: z.string().trim().min(1).toUpperCase(),
  underlyingPriceCents: MoneyCentsSchema,
  strikeCents: MoneyCentsSchema,
  premiumPerShareCents: MoneyCentsSchema,
  contractsCount: PositiveSafeIntegerSchema.default(1),
  daysToExpiration: PositiveSafeIntegerSchema,
  sharesCostBasisCents: MoneyCentsSchema,
});

export type CoveredCallSimulationInput = z.infer<typeof CoveredCallSimulationInputSchema>;

export const CoveredCallSimulationResultSchema = z.strictObject({
  strategyType: z.literal('COVERED_CALL'),
  symbol: z.string().trim().min(1).toUpperCase(),
  underlyingPriceCents: MoneyCentsSchema,
  strikeCents: MoneyCentsSchema,
  premiumPerShareCents: MoneyCentsSchema,
  contractsCount: PositiveSafeIntegerSchema,
  daysToExpiration: PositiveSafeIntegerSchema,
  requiredShares: PositiveSafeIntegerSchema,
  grossPremiumCents: MoneyCentsSchema,
  breakEvenPriceCents: MoneyCentsSchema,
  flatReturnBasisPoints: SafeIntegerSchema,
  maxReturnIfAssignedBasisPoints: SafeIntegerSchema,
  annualizedMaxReturnBasisPoints: SafeIntegerSchema,
});
export type CoveredCallSimulationResult = z.infer<typeof CoveredCallSimulationResultSchema>;

export const SimulationSnapshotSchema = z.strictObject({
  id: z.string().uuid(),
  ownerRef: z.string().min(1),
  strategyType: z.enum(['CASH_SECURED_PUT', 'COVERED_CALL']),
  symbol: z.string().trim().min(1).toUpperCase(),
  input: z.record(z.string(), z.unknown()),
  result: z.record(z.string(), z.unknown()),
  note: z.string().optional(),
  createdAt: z.string().datetime(),
});
export type SimulationSnapshot = z.infer<typeof SimulationSnapshotSchema>;
