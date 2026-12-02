import { z } from 'zod';

export const BilateralSessionSchema = z.strictObject({
  sessionId: z.string().uuid(),
  traderId: z.string().min(1),
  bilateralToken: z.string().min(16),
  allowedBrokers: z.array(z.enum(['ALPACA_PAPER', 'WEBULL_PAPER', 'IBKR_GATEWAY'])),
  createdAt: z.string().datetime(),
  expiresAt: z.string().datetime(),
  isActive: z.boolean(),
});
export type BilateralSession = z.infer<typeof BilateralSessionSchema>;

export const CreateBilateralSessionInputSchema = z.strictObject({
  traderId: z.string().min(1),
  secretPassphrase: z.string().min(6),
  preferredBroker: z.enum(['ALPACA_PAPER', 'WEBULL_PAPER', 'IBKR_GATEWAY']).optional(),
});
export type CreateBilateralSessionInput = z.infer<typeof CreateBilateralSessionInputSchema>;

export const VerifyBilateralSessionInputSchema = z.strictObject({
  sessionId: z.string().uuid(),
  token: z.string().min(16),
});
export type VerifyBilateralSessionInput = z.infer<typeof VerifyBilateralSessionInputSchema>;
