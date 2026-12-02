import { z } from 'zod';
import { NonNegativeSafeIntegerSchema, PositiveSafeIntegerSchema } from '../common/numbers.js';
import { MoneyCentsSchema } from './money.js';
import type { BrokerOrderIntent } from './orderIntent.js';

export const BrokerCredentialsSchema = z.strictObject({
  apiKey: z.string().min(1),
  secretKey: z.string().min(1),
  paper: z.boolean().default(true),
  baseUrl: z.string().url().optional(),
  /** Canal IBKR explícito (H-07): TWS (socket/Python) o Client Portal Gateway (REST). Sin heurística. */
  ibkrChannel: z.enum(['TWS', 'GATEWAY']).optional(),
});
export type BrokerCredentials = z.infer<typeof BrokerCredentialsSchema>;

export const BrokerAccountSnapshotSchema = z.strictObject({
  accountId: z.string(),
  accountNumber: z.string(),
  status: z.string(),
  currency: z.string().default('USD'),
  cashCents: NonNegativeSafeIntegerSchema,
  buyingPowerCents: NonNegativeSafeIntegerSchema,
  optionsTradingLevel: NonNegativeSafeIntegerSchema,
  tradingBlocked: z.boolean(),
  transfersBlocked: z.boolean(),
});
export type BrokerAccountSnapshot = z.infer<typeof BrokerAccountSnapshotSchema>;

export const BrokerProvenanceSchema = z.enum(['BROKER_RESPONSE', 'LOCAL', 'TEST_DOUBLE']);
export type BrokerProvenance = z.infer<typeof BrokerProvenanceSchema>;

export const BrokerPreflightResultSchema = z.strictObject({
  passed: z.boolean(),
  /** Aditivo (1.6): BROKER_RESPONSE solo si el resultado se derivó de una lectura real del broker. */
  provenance: BrokerProvenanceSchema.optional(),
  reasonCode: z.string().optional(),
  details: z.string().optional(),
  accountSnapshot: BrokerAccountSnapshotSchema.optional(),
});
export type BrokerPreflightResult = z.infer<typeof BrokerPreflightResultSchema>;

export const BrokerOrderSubmissionResultSchema = z.strictObject({
  status: z.enum(['ACCEPTED', 'REJECTED', 'UNKNOWN']),
  /** Solo las categorías D2 1 (NOT_SENT_*) y 2 (BROKER_REJECTED_*) llevan reasonCode. */
  reasonCode: z.string().optional(),
  provenance: BrokerProvenanceSchema.optional(),
  brokerOrderId: z.string().nullable().optional(),
  clientOrderId: z.string(),
  errorMessage: z.string().nullable().optional(),
  rawStatus: z.string().optional(),
});
export type BrokerOrderSubmissionResult = z.infer<typeof BrokerOrderSubmissionResultSchema>;

export const BrokerOrderStatusResultSchema = z.strictObject({
  clientOrderId: z.string(),
  brokerOrderId: z.string().nullable().optional(),
  status: z.enum(['PENDING', 'ACCEPTED', 'FILLED', 'PARTIALLY_FILLED', 'CANCELLED', 'REJECTED', 'UNKNOWN']),
  provenance: BrokerProvenanceSchema.optional(),
  filledQuantity: NonNegativeSafeIntegerSchema,
  filledAvgPriceCents: MoneyCentsSchema.nullable().optional(),
  rawStatus: z.string().optional(),
  errorMessage: z.string().nullable().optional(),
});
export type BrokerOrderStatusResult = z.infer<typeof BrokerOrderStatusResultSchema>;

/** Posición leída del broker (solo lectura). */
export const BrokerPositionSchema = z.strictObject({
  symbol: z.string().min(1),
  quantity: NonNegativeSafeIntegerSchema,
});
export type BrokerPosition = z.infer<typeof BrokerPositionSchema>;

/** Orden leída del broker, originada o no en SIXSEVEN (solo lectura). */
export const BrokerListedOrderSchema = z.strictObject({
  brokerOrderId: z.string().min(1),
  symbol: z.string().optional(),
  status: z.string(),
  filledQuantity: NonNegativeSafeIntegerSchema.optional(),
});
export type BrokerListedOrder = z.infer<typeof BrokerListedOrderSchema>;

/**
 * Puerto de LECTURA por broker (4.11): órdenes y posiciones, credenciales por llamada, jamás transmite.
 * La procedencia la fija la frontera del transporte; un doble solo produce TEST_DOUBLE.
 */
export interface BrokerReadPort {
  readonly brokerId: 'ALPACA' | 'WEBULL' | 'IBKR';
  getPositions(credentials: BrokerCredentials): Promise<{ provenance: BrokerProvenance; positions: BrokerPosition[] }>;
  listOrders(credentials: BrokerCredentials): Promise<{ provenance: BrokerProvenance; orders: BrokerListedOrder[] }>;
}

export interface BrokerAdapterPort {
  readonly brokerId: 'ALPACA' | 'WEBULL' | 'IBKR';
  getAccount(credentials: BrokerCredentials): Promise<BrokerAccountSnapshot>;
  preflightOrder(intent: BrokerOrderIntent, credentials: BrokerCredentials): Promise<BrokerPreflightResult>;
  submitOrder(intent: BrokerOrderIntent, credentials: BrokerCredentials): Promise<BrokerOrderSubmissionResult>;
  /** `brokerOrderId` (si se conoce) es el identificador real del broker: se prefiere para conciliar (H-06, D0-08/09). */
  getOrderStatus(clientOrderId: string, credentials: BrokerCredentials, brokerOrderId?: string | null): Promise<BrokerOrderStatusResult>;
  cancelOrder(brokerOrderId: string, credentials: BrokerCredentials): Promise<boolean>;
}
