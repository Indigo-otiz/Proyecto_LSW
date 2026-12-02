import { Router } from 'express';
import type { AlpacaBrokerController } from '../../controllers/f2a/alpacaBrokerController.js';

export function createAlpacaBrokerRouter(controller: AlpacaBrokerController): Router {
  const router = Router();

  router.post('/orders', controller.submitOrder);
  router.post('/orders/:intentId/reconcile', controller.reconcileOrder);
  router.get('/account', controller.getAccount);

  return router;
}
