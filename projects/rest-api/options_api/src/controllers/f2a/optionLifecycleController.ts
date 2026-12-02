import type { Request, Response } from 'express';
import { z } from 'zod';
import type { OptionLifecycleService } from '../../services/f2a/optionLifecycleService.js';

const EvaluateLifecycleInputSchema = z.strictObject({
  strategyType: z.enum(['CASH_SECURED_PUT', 'COVERED_CALL']),
  occSymbol: z.string().min(1),
  strikePriceCents: z.number().int().positive(),
  spotPriceCents: z.number().int().nonnegative(),
  contractsCount: z.number().int().positive(),
  netPremiumReceivedCents: z.number().int().nonnegative(),
  stockInitialCostBasisCents: z.number().int().positive().optional(),
  orderIntentId: z.string().optional(),
});

export class OptionLifecycleController {
  constructor(private readonly lifecycleService: OptionLifecycleService) {}

  evaluateExpiration = async (req: Request, res: Response): Promise<void> => {
    try {
      const parsed = EvaluateLifecycleInputSchema.safeParse(req.body);
      if (!parsed.success) {
        res.status(400).json({
          status: 'error',
          error: { code: 'INVALID_INPUT', issues: parsed.error.issues },
        });
        return;
      }

      const evaluation = this.lifecycleService.evaluateExpiration(parsed.data);
      res.status(200).json({ status: 'success', data: evaluation });
    } catch (err: any) {
      res.status(500).json({ status: 'error', error: { message: err.message } });
    }
  };

  processAssignment = async (req: Request, res: Response): Promise<void> => {
    try {
      const parsed = EvaluateLifecycleInputSchema.safeParse(req.body);
      if (!parsed.success) {
        res.status(400).json({
          status: 'error',
          error: { code: 'INVALID_INPUT', issues: parsed.error.issues },
        });
        return;
      }

      const event = await this.lifecycleService.processAssignment({
        strategyType: parsed.data.strategyType,
        occSymbol: parsed.data.occSymbol,
        strikePriceCents: parsed.data.strikePriceCents,
        spotPriceCents: parsed.data.spotPriceCents,
        contractsCount: parsed.data.contractsCount,
        netPremiumReceivedCents: parsed.data.netPremiumReceivedCents,
        stockInitialCostBasisCents: parsed.data.stockInitialCostBasisCents,
        orderIntentId: typeof req.body.orderIntentId === 'string' ? req.body.orderIntentId : undefined,
      });

      res.status(201).json({ status: 'success', data: event });
    } catch (err: any) {
      res.status(500).json({ status: 'error', error: { message: err.message } });
    }
  };

  listEvents = async (req: Request, res: Response): Promise<void> => {
    try {
      const orderIntentId = req.query.orderIntentId as string | undefined;
      const events = await this.lifecycleService.listEvents(orderIntentId);
      res.status(200).json({ status: 'success', data: events });
    } catch (err: any) {
      res.status(500).json({ status: 'error', error: { message: err.message } });
    }
  };
}
