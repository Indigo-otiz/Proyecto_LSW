import { z } from 'zod';
import { MoneyCentsSchema, SignedMoneyCentsSchema } from './money.js';

export const LedgerMovementTypeSchema = z.enum([
  'CREDIT_PREMIUM',
  'RESERVE_COLLATERAL',
  'RELEASE_COLLATERAL',
  'BUY_SHARES_ASSIGNMENT',
  'SELL_SHARES_ASSIGNMENT',
  'DEPOSIT_CASH',
  'WITHDRAW_CASH',
]);
export type LedgerMovementType = z.infer<typeof LedgerMovementTypeSchema>;

export const LedgerReferenceTypeSchema = z.enum([
  'ORDER_INTENT',
  'BROKER_FILL',
  'ASSIGNMENT',
  'EXPIRATION',
  'MANUAL_DEPOSIT',
]);
export type LedgerReferenceType = z.infer<typeof LedgerReferenceTypeSchema>;

export const CashLedgerEntrySchema = z.strictObject({
  id: z.string().uuid(),
  accountId: z.string().uuid(),
  ownerRef: z.string().min(1),
  movementType: LedgerMovementTypeSchema,
  amountCents: SignedMoneyCentsSchema,
  balanceAfterCents: MoneyCentsSchema,
  reservedAfterCents: MoneyCentsSchema,
  referenceType: LedgerReferenceTypeSchema,
  referenceId: z.string().min(1),
  description: z.string().max(255),
  createdAt: z.string().datetime(),
});
export type CashLedgerEntry = z.infer<typeof CashLedgerEntrySchema>;
