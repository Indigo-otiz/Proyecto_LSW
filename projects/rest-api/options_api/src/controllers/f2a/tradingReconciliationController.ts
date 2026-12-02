import type { Request, Response } from 'express';
import { z } from 'zod';
import type { OrderIntentService } from '../../services/f2a/orderIntentService.js';
import {
  OrderExecutionService,
  OrderIntentNotFoundError,
  AccountLockedUnknownOrderError,
  BrokerAdapterNotFoundError,
  InvalidOrderStateTransitionError,
} from '../../services/f2a/orderExecutionService.js';

const SubmitIbkrOrderBodySchema = z.strictObject({
  intentId: z.string().uuid(),
  apiKey: z.string().min(1),
  secretKey: z.string().min(1),
});

export class TradingReconciliationController {
  constructor(
    private readonly executionService: OrderExecutionService,
    private readonly intentService?: OrderIntentService
  ) {}

  submitIbkrOrder = async (req: Request, res: Response): Promise<void> => {
    try {
      const parsed = SubmitIbkrOrderBodySchema.safeParse(req.body);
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
            code: 'IBKR_SUBMISSION_UNKNOWN',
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
        error: { message: err?.message ?? 'Error interno al procesar orden en IBKR' },
      });
    }
  };

  reconcileIbkrOrder = async (req: Request, res: Response): Promise<void> => {
    try {
      const intentId = String(req.params.intentId);
      const apiKey = req.body?.apiKey;
      const secretKey = req.body?.secretKey;
      if (!apiKey || !secretKey) {
        res.status(503).json({
          status: 'error',
          error: { code: 'CONFIGURATION_INCOMPLETE', message: 'Credenciales de IBKR no configuradas' },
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
        error: { message: err?.message ?? 'Error interno al reconciliar orden en IBKR' },
      });
    }
  };

  getIbkrGatewayStatus = async (_req: Request, res: Response): Promise<void> => {
    try {
      res.status(200).json({
        status: 'success',
        data: {
          broker: 'IBKR',
          environment: 'PAPER',
          // Sin sondeo real no se declara conectividad (H-19).
          status: 'NOT_VERIFIED',
          reason: 'No se ha realizado ningún sondeo del Gateway; use la verificación de cuenta',
        },
      });
    } catch (err: any) {
      res.status(500).json({
        status: 'error',
        error: { message: err?.message ?? 'Error consultando gateway IBKR' },
      });
    }
  };

  reconcileAllAccountOrders = async (req: Request, res: Response): Promise<void> => {
    try {
      const accountId = String(req.params.accountId);
      if (!this.intentService) {
        res.status(501).json({
          status: 'error',
          error: { message: 'OrderIntentService no disponible' },
        });
        return;
      }

      const allIntents = await this.intentService.listIntents(accountId);
      const pendingIntents = allIntents.filter(
        (i) => i.status === 'SUBMITTED' || i.status === 'ACCEPTED' || i.status === 'UNKNOWN'
      );

      const reconciled: any[] = [];
      for (const intent of pendingIntents) {
        try {
          const credentials = {
            apiKey: String(req.body.apiKey ?? 'reconcile-key'),
            secretKey: String(req.body.secretKey ?? 'reconcile-secret'),
            paper: true,
          };
          const result = await this.executionService.reconcileOrder(intent.id, credentials);
          reconciled.push({
            intentId: intent.id,
            clientOrderId: intent.clientOrderId,
            previousStatus: intent.status,
            currentStatus: result.intent.status,
            broker: intent.broker,
          });
        } catch (err: any) {
          reconciled.push({
            intentId: intent.id,
            clientOrderId: intent.clientOrderId,
            status: 'ERROR',
            error: err.message,
          });
        }
      }

      res.status(200).json({
        status: 'success',
        data: {
          accountId,
          totalPending: pendingIntents.length,
          reconciledCount: reconciled.length,
          results: reconciled,
        },
      });
    } catch (err: any) {
      res.status(500).json({ status: 'error', error: { message: err.message } });
    }
  };

  getTradingSummary = async (req: Request, res: Response): Promise<void> => {
    try {
      const accountId = String(req.params.accountId);
      if (!this.intentService) {
        res.status(501).json({
          status: 'error',
          error: { message: 'OrderIntentService no disponible' },
        });
        return;
      }

      const intents = await this.intentService.listIntents(accountId);
      const activeIntents = intents.filter(
        (i) => i.status === 'CREATED' || i.status === 'SUBMITTED' || i.status === 'ACCEPTED'
      );
      const filledIntents = intents.filter((i) => i.status === 'FILLED');
      const unknownIntents = intents.filter((i) => i.status === 'UNKNOWN');

      const totalFilledPremiumCents = filledIntents.reduce(
        (acc, i) => acc + (i.filledAvgPriceCents ?? 0) * i.contractsCount * 100,
        0
      );

      const totalActiveCollateralCents = activeIntents.reduce(
        (acc, i) => acc + (i.requiredCollateralCents ?? 0),
        0
      );

      res.status(200).json({
        status: 'success',
        data: {
          accountId,
          totalOrdersCount: intents.length,
          activeOrdersCount: activeIntents.length,
          filledOrdersCount: filledIntents.length,
          unknownOrdersCount: unknownIntents.length,
          totalFilledPremiumCents,
          totalActiveCollateralCents,
          isCircuitBreakerTripped: unknownIntents.length > 0,
        },
      });
    } catch (err: any) {
      res.status(500).json({ status: 'error', error: { message: err.message } });
    }
  };

  detectIbkrAccount = async (req: Request, res: Response): Promise<void> => {
    try {
      const channel = req.body?.channel === 'GATEWAY' ? 'GATEWAY' : 'TWS';
      const accountNumber = req.body?.accountNumber ? String(req.body.accountNumber).trim() : undefined;
      const host = req.body?.host ? String(req.body.host).trim() : undefined;
      const port = req.body?.port ? Number(req.body.port) : undefined;
      const gatewayUrl = req.body?.gatewayUrl ? String(req.body.gatewayUrl).trim() : undefined;
      const apiKey = req.body?.apiKey ? String(req.body.apiKey).trim() : undefined;
      const secretKey = req.body?.secretKey ? String(req.body.secretKey).trim() : undefined;

      const result = await this.executionService.detectIbkrAccount({
        channel,
        accountNumber,
        host,
        port,
        gatewayUrl,
        apiKey,
        secretKey,
      });

      res.status(200).json({
        status: 'success',
        data: result,
      });
    } catch (err: any) {
      res.status(422).json({
        status: 'error',
        error: { message: err?.message || 'Error detectando cuenta en Interactive Brokers' },
      });
    }
  };
}
