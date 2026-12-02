import { Router } from 'express';
import type { TradingReconciliationController } from '../../controllers/f2a/tradingReconciliationController.js';

export function createTradingRouter(controller: TradingReconciliationController): Router {
  const router = Router();

  router.post('/reconcile/:accountId', controller.reconcileAllAccountOrders);
  router.get('/summary/:accountId', controller.getTradingSummary);

  return router;
}
