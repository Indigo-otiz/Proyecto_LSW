import { z } from 'zod';
import { MoneyCentsSchema } from './money.js';
import { NonNegativeSafeIntegerSchema, PositiveSafeIntegerSchema } from '../common/numbers.js';

export const SupportedBrokerSchema = z.enum(['ALPACA', 'WEBULL', 'IBKR']);
export type SupportedBroker = z.infer<typeof SupportedBrokerSchema>;

export const OrderActionSchema = z.enum(['SELL_TO_OPEN', 'BUY_TO_CLOSE', 'BUY', 'SELL']);
export type OrderAction = z.infer<typeof OrderActionSchema>;

export const OrderIntentStatusSchema = z.enum([
  'CREATED',
  'SUBMITTED',
  'ACCEPTED',
  'FILLED',
  'UNKNOWN',
  'REJECTED',
  'CANCELLED',
]);
export type OrderIntentStatus = z.infer<typeof OrderIntentStatusSchema>;

export const OrderTypeSchema = z.enum(['LIMIT', 'MARKET']);
export type OrderType = z.infer<typeof OrderTypeSchema>;

export const OrderStrategyTypeSchema = z.enum(['CASH_SECURED_PUT', 'COVERED_CALL', 'SPOT_STOCK']);
export type OrderStrategyType = z.infer<typeof OrderStrategyTypeSchema>;

export const BrokerOrderIntentSchema = z.strictObject({
  id: z.string().uuid(),
  clientOrderId: z.string().min(8).max(64),
  accountId: z.string().uuid(),
  ownerRef: z.string().min(1),
  broker: SupportedBrokerSchema,
  strategyType: OrderStrategyTypeSchema,
  symbol: z.string().trim().min(1).toUpperCase(),
  optionSymbol: z.string().trim().default(''),
  orderAction: OrderActionSchema,
  contractsCount: PositiveSafeIntegerSchema,
  strikeCents: MoneyCentsSchema.default(0),
  limitPriceCents: MoneyCentsSchema.nullable().optional(),
  orderType: OrderTypeSchema.default('LIMIT'),
  requiredCollateralCents: MoneyCentsSchema,
  requiredShares: NonNegativeSafeIntegerSchema,
  status: OrderIntentStatusSchema,
  brokerOrderId: z.string().nullable().optional(),
  filledQuantity: NonNegativeSafeIntegerSchema.default(0),
  filledAvgPriceCents: MoneyCentsSchema.nullable().optional(),
  lastErrorMessage: z.string().nullable().optional(),
  createdAt: z.string().datetime(),
  updatedAt: z.string().datetime(),
});
export type BrokerOrderIntent = z.infer<typeof BrokerOrderIntentSchema>;

export const CreateOrderIntentInputSchema = z.strictObject({
  clientOrderId: z.string().min(8).max(64),
  accountId: z.string().uuid(),
  broker: SupportedBrokerSchema,
  strategyType: OrderStrategyTypeSchema,
  symbol: z.string().trim().min(1).toUpperCase(),
  optionSymbol: z.string().trim().optional().default(''),
  orderAction: OrderActionSchema,
  contractsCount: PositiveSafeIntegerSchema,
  strikeCents: MoneyCentsSchema.optional().default(0),
  limitPriceCents: MoneyCentsSchema.nullable().optional(),
  orderType: OrderTypeSchema.default('LIMIT'),
});
export type CreateOrderIntentInput = z.infer<typeof CreateOrderIntentInputSchema>;
