import type { Request, Response } from 'express';
import { z } from 'zod';
import type { OrderExecutionService } from '../../services/f2a/orderExecutionService.js';
import {
  AccountLockedUnknownOrderError,
  BrokerAdapterNotFoundError,
  OrderIntentNotFoundError,
  InvalidOrderStateTransitionError,
} from '../../services/f2a/orderExecutionService.js';

const SubmitWebullOrderBodySchema = z.strictObject({
  intentId: z.string().uuid(),
  apiKey: z.string().min(1),
  secretKey: z.string().min(1),
  accountNumber: z.string().optional(),
});

export class WebullBrokerController {
  constructor(private readonly executionService: OrderExecutionService) {}

  submitOrder = async (req: Request, res: Response): Promise<void> => {
    try {
      const parsed = SubmitWebullOrderBodySchema.safeParse(req.body);
      if (!parsed.success) {
        res.status(400).json({
          status: 'error',
          error: { code: 'INVALID_INPUT', issues: parsed.error.issues },
        });
        return;
      }

      const { intentId, apiKey, secretKey, accountNumber } = parsed.data;
      const result = await this.executionService.submitOrder(intentId, {
        apiKey,
        secretKey,
        paper: true,
        ...(accountNumber ? { accountNumber } : {}),
      });

      if (!result.preflight.passed) {
        res.status(422).json({
          status: 'error',
          error: {
            code: 'PREFLIGHT_FAILED',
            reasonCode: result.preflight.reasonCode,
            details: result.preflight.details,
          },
          data: result,
        });
        return;
      }

      if (result.submission.status === 'UNKNOWN') {
        res.status(502).json({
          status: 'error',
          error: {
            code: 'WEBULL_SUBMISSION_UNKNOWN',
            message: result.submission.errorMessage,
          },
          data: result,
        });
        return;
      }

      res.status(200).json({
        status: 'success',
        data: result,
      });
    } catch (err: any) {
      if (err instanceof AccountLockedUnknownOrderError) {
        res.status(423).json({
          status: 'error',
          error: { code: 'ACCOUNT_LOCKED_UNKNOWN_ORDER', message: err.message },
        });
        return;
      }
      if (err instanceof OrderIntentNotFoundError) {
        res.status(404).json({
          status: 'error',
          error: { code: 'ORDER_INTENT_NOT_FOUND', message: err.message },
        });
        return;
      }
      if (err instanceof InvalidOrderStateTransitionError) {
        res.status(409).json({
          status: 'error',
          error: { code: 'INVALID_ORDER_STATE_TRANSITION', message: err.message },
        });
        return;
      }
      if (err instanceof BrokerAdapterNotFoundError) {
        res.status(501).json({
          status: 'error',
          error: { code: 'BROKER_ADAPTER_NOT_FOUND', message: err.message },
        });
        return;
      }

      res.status(500).json({
        status: 'error',
        error: { message: err?.message ?? 'Error interno al procesar orden en Webull' },
      });
    }
  };

  reconcileOrder = async (req: Request, res: Response): Promise<void> => {
    try {
      const intentId = String(req.params.intentId);
      const apiKey = req.body?.apiKey;
      const secretKey = req.body?.secretKey;
      if (!apiKey || !secretKey) {
        res.status(503).json({
          status: 'error',
          error: { code: 'CONFIGURATION_INCOMPLETE', message: 'Credenciales de Webull no configuradas' },
        });
        return;
      }

      const accountNumber = req.body?.accountNumber;
      const result = await this.executionService.reconcileOrder(intentId, {
        apiKey,
        secretKey,
        paper: true,
        ...(accountNumber ? { accountNumber } : {}),
      });

      res.status(200).json({
        status: 'success',
        data: result,
      });
    } catch (err: any) {
      if (err instanceof OrderIntentNotFoundError) {
        res.status(404).json({
          status: 'error',
          error: { code: 'ORDER_INTENT_NOT_FOUND', message: err.message },
        });
        return;
      }
      res.status(500).json({
        status: 'error',
        error: { message: err?.message ?? 'Error interno al reconciliar orden en Webull' },
      });
    }
  };

  detectAccount = async (req: Request, res: Response): Promise<void> => {
    try {
      const appKey = String(req.body.appKey || req.body.apiKey || '').trim();
      const appSecret = String(req.body.appSecret || req.body.secretKey || '').trim();

      if (!appKey || !appSecret) {
        res.status(400).json({
          status: 'error',
          error: { message: 'App Key y App Secret son obligatorios para consultar Webull Sandbox' },
        });
        return;
      }

      const result = await this.executionService.detectWebullAccount(appKey, appSecret);
      res.status(200).json({
        status: 'success',
        data: result,
      });
    } catch (err: any) {
      res.status(422).json({
        status: 'error',
        error: { message: err.message || 'Error validando credenciales en Webull Sandbox' },
      });
    }
  };
}
