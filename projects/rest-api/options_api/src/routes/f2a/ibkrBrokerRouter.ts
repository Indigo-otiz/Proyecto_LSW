import { Router } from 'express';
import type { TradingReconciliationController } from '../../controllers/f2a/tradingReconciliationController.js';

export function createIbkrBrokerRouter(controller: TradingReconciliationController): Router {
  const router = Router();

  router.post('/orders', controller.submitIbkrOrder);
  router.post('/orders/:intentId/reconcile', controller.reconcileIbkrOrder);
  router.get('/status', controller.getIbkrGatewayStatus);
  router.post('/detect-account', controller.detectIbkrAccount);

  return router;
}
