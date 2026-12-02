import type { Request, Response } from 'express';
import { z } from 'zod';
import { MultibrokerExecutionService } from '../services/brokers/multibrokerExecutionService.js';

const PreflightBodySchema = z.strictObject({
  userId: z.string().optional(),
  accountId: z.string().uuid(),
  broker: z.enum(['ALPACA', 'WEBULL', 'IBKR']),
  strategyType: z.enum(['COVERED_CALL', 'CASH_SECURED_PUT']),
  underlyingSymbol: z.string().trim().min(1).toUpperCase(),
  strikePrice: z.number().positive(),
  expirationDate: z.string().regex(/^\d{4}-\d{2}-\d{2}$/),
  optionType: z.enum(['CALL', 'PUT']),
  contractsCount: z.number().int().positive(),
  availableCashCents: z.number().int().nonnegative().optional(),
  ownedSharesCount: z.number().int().nonnegative().optional(),
});

const ExecuteOrderBodySchema = PreflightBodySchema.extend({
  orderAction: z.enum(['SELL_TO_OPEN', 'BUY_TO_CLOSE']).default('SELL_TO_OPEN'),
  limitPrice: z.number().positive().optional(),
  credentials: z.strictObject({
    apiKey: z.string().default(''),
    secretKey: z.string().default(''),
    baseUrl: z.string().optional(),
    ibkrChannel: z.enum(['TWS', 'GATEWAY']).optional(),
  }),
});

export class MultibrokerExecutionController {
  constructor(private readonly service: MultibrokerExecutionService) {}

  public preflight = async (req: Request, res: Response): Promise<void> => {
    try {
      const parsed = PreflightBodySchema.safeParse(req.body);
      if (!parsed.success) {
        res.status(400).json({
          status: 'ERROR',
          error: 'INVALID_PREFLIGHT_INPUT',
          details: parsed.error.issues,
        });
        return;
      }

      const result = this.service.validatePreflight(parsed.data as any);
      if (!result.passed) {
        res.status(422).json({
          status: 'REJECTED',
          reasonCode: result.reasonCode,
          details: result.details,
        });
        return;
      }

      res.status(200).json({
        status: 'APPROVED',
        preflight: result,
      });
    } catch (err: any) {
      res.status(500).json({ status: 'ERROR', message: err.message });
    }
  };

  public execute = async (req: Request, res: Response): Promise<void> => {
    try {
      const parsed = ExecuteOrderBodySchema.safeParse(req.body);
      if (!parsed.success) {
        res.status(400).json({
          status: 'ERROR',
          error: 'INVALID_ORDER_INPUT',
          details: parsed.error.issues,
        });
        return;
      }

      const result = await this.service.executeOrder(parsed.data as any);
      res.status(result.submission.status === 'ACCEPTED' ? 200 : 400).json(result);
    } catch (err: any) {
      res.status(500).json({ status: 'ERROR', message: err.message });
    }
  };
}
