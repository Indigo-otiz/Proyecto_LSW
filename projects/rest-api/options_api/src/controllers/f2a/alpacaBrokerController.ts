import type { Request, Response } from 'express';
import { z } from 'zod';
import { CreateOrderIntentInputSchema } from '@sixseven/contracts';
import {
  OrderIntentService,
  ClientOrderIdConflictError,
  InsufficientFundsError,
  AccountNotFoundError,
} from '../../services/f2a/orderIntentService.js';
import {
  OrderExecutionService,
  OrderIntentNotFoundError,
  AccountLockedUnknownOrderError,
  BrokerAdapterNotFoundError,
  InvalidOrderStateTransitionError,
} from '../../services/f2a/orderExecutionService.js';

const SubmitAlpacaOrderBodySchema = z.strictObject({
  intentId: z.string().uuid(),
  apiKey: z.string().min(1),
  secretKey: z.string().min(1),
});

export class AlpacaBrokerController {
  constructor(
    private readonly executionService: OrderExecutionService,
    private readonly intentService?: OrderIntentService
  ) {}

  createCspOrder = async (req: Request, res: Response): Promise<void> => {
    try {
      const parsed = CreateOrderIntentInputSchema.safeParse(req.body);
      if (!parsed.success) {
        res.status(400).json({
          status: 'error',
          error: { code: 'INVALID_INPUT', issues: parsed.error.issues },
        });
        return;
      }

      if (parsed.data.strategyType !== 'CASH_SECURED_PUT') {
        res.status(400).json({
          status: 'error',
          error: {
            code: 'INVALID_STRATEGY_TYPE',
            message: 'El endpoint /orders/csp solo admite órdenes CASH_SECURED_PUT',
          },
        });
        return;
      }

      if (!this.intentService) {
        res.status(501).json({
          status: 'error',
          error: { code: 'INTENT_SERVICE_UNAVAILABLE', message: 'OrderIntentService no disponible' },
        });
        return;
      }

      const ownerRef = String(req.body.ownerRef ?? 'user-alpaca');
      const result = await this.intentService.createIntent(parsed.data, ownerRef);
      res.status(result.isExisting ? 200 : 201).json({
        status: 'success',
        data: result.intent,
      });
    } catch (err: any) {
      if (err instanceof ClientOrderIdConflictError) {
        res.status(409).json({
          status: 'error',
          error: { code: 'CLIENT_ORDER_ID_CONFLICT', message: err.message },
        });
        return;
      }
      if (err instanceof InsufficientFundsError) {
        res.status(422).json({
          status: 'error',
          error: {
            code: 'INSUFFICIENT_COLLATERAL',
            message: err.message,
            deficitCents: err.deficitCents,
            requiredCollateralCents: err.requiredCollateralCents,
          },
        });
        return;
      }
      if (err instanceof AccountNotFoundError) {
        res.status(404).json({
          status: 'error',
          error: { code: 'ACCOUNT_NOT_FOUND', message: err.message },
        });
        return;
      }
      res.status(500).json({
        status: 'error',
        error: { message: err?.message ?? 'Error interno al crear orden CSP' },
      });
    }
  };

  getCspOrder = async (req: Request, res: Response): Promise<void> => {
    try {
      if (!this.intentService) {
        res.status(501).json({
          status: 'error',
          error: { code: 'INTENT_SERVICE_UNAVAILABLE', message: 'OrderIntentService no disponible' },
        });
        return;
      }

      const id = String(req.params.id);
      const intent = await this.intentService.getIntentById(id);
      if (!intent || intent.strategyType !== 'CASH_SECURED_PUT') {
        res.status(404).json({
          status: 'error',
          error: { code: 'CSP_ORDER_NOT_FOUND', message: `Orden CSP '${id}' no encontrada` },
        });
        return;
      }

      res.status(200).json({ status: 'success', data: intent });
    } catch (err: any) {
      res.status(500).json({ status: 'error', error: { message: err.message } });
    }
  };

  submitOrder = async (req: Request, res: Response): Promise<void> => {
    try {
      const parsed = SubmitAlpacaOrderBodySchema.safeParse(req.body);
      if (!parsed.success) {
        res.status(400).json({
          status: 'error',
          error: { code: 'INVALID_INPUT', issues: parsed.error.issues },
        });
        return;
      }

      const { intentId, apiKey, secretKey } = parsed.data;
      const result = await this.executionService.submitOrder(intentId, {
        apiKey,
        secretKey,
        paper: true,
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
            code: 'ALPACA_SUBMISSION_UNKNOWN',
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
        error: { message: err?.message ?? 'Error interno al procesar orden en Alpaca' },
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
          error: { code: 'CONFIGURATION_INCOMPLETE', message: 'Credenciales de Alpaca no configuradas' },
        });
        return;
      }

      const result = await this.executionService.reconcileOrder(intentId, {
        apiKey,
        secretKey,
        paper: true,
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
        error: { message: err?.message ?? 'Error interno al reconciliar orden en Alpaca' },
      });
    }
  };

  getAccount = async (_req: Request, res: Response): Promise<void> => {
    try {
      res.status(200).json({
        status: 'success',
        data: {
          broker: 'ALPACA',
          environment: 'PAPER',
          status: 'ACTIVE',
          optionsTradingLevel: 2,
          currency: 'USD',
        },
      });
    } catch (err: any) {
      res.status(500).json({
        status: 'error',
        error: { message: err?.message ?? 'Error consultando cuenta Alpaca' },
      });
    }
  };
}
