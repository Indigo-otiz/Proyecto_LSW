import { z } from 'zod';
import { MoneyCentsSchema, SignedMoneyCentsSchema } from './money.js';
import { PositiveSafeIntegerSchema } from '../common/numbers.js';

export const StrategyTypeSchema = z.enum(['CASH_SECURED_PUT', 'COVERED_CALL']);
export type StrategyType = z.infer<typeof StrategyTypeSchema>;

export const PositionStatusSchema = z.enum(['OPEN', 'EXPIRED', 'ASSIGNED', 'CLOSED']);
export type PositionStatus = z.infer<typeof PositionStatusSchema>;

export const OptionStrategyPositionSchema = z.strictObject({
  id: z.string().uuid(),
  accountId: z.string().uuid(),
  ownerRef: z.string().min(1),
  strategyType: StrategyTypeSchema,
  underlyingSymbol: z.string().trim().min(1).toUpperCase(),
  strikeCents: MoneyCentsSchema,
  expirationDate: z.string().regex(/^\d{4}-\d{2}-\d{2}$/, 'Formato YYYY-MM-DD requerido'),
  contractsCount: PositiveSafeIntegerSchema,
  netPremiumReceivedCents: MoneyCentsSchema,
  status: PositionStatusSchema,
  openedAt: z.string().datetime(),
  closedAt: z.string().datetime().optional(),
});
export type OptionStrategyPosition = z.infer<typeof OptionStrategyPositionSchema>;

export const CspAssignmentResultSchema = z.strictObject({
  sharesAcquired: PositiveSafeIntegerSchema,
  strikeCents: MoneyCentsSchema,
  totalCashDisbursedCents: MoneyCentsSchema,
  netPremiumAmortizedCents: MoneyCentsSchema,
  effectiveCostBasisTotalCents: MoneyCentsSchema,
  effectiveCostBasisPerShareCents: MoneyCentsSchema,
});
export type CspAssignmentResult = z.infer<typeof CspAssignmentResultSchema>;

export const CoveredCallAssignmentResultSchema = z.strictObject({
  sharesSold: PositiveSafeIntegerSchema,
  strikeCents: MoneyCentsSchema,
  totalCashReceivedCents: MoneyCentsSchema,
  stockInitialCostBasisCents: MoneyCentsSchema,
  netPremiumReceivedCents: MoneyCentsSchema,
  realizedPnlCents: SignedMoneyCentsSchema,
});
export type CoveredCallAssignmentResult = z.infer<typeof CoveredCallAssignmentResultSchema>;
