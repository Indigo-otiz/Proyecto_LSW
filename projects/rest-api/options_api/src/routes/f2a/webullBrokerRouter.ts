import { Router } from 'express';
import type { WebullBrokerController } from '../../controllers/f2a/webullBrokerController.js';

export function createWebullBrokerRouter(controller: WebullBrokerController): Router {
  const router = Router();

  router.post('/orders', controller.submitOrder);
  router.post('/orders/:intentId/reconcile', controller.reconcileOrder);
  router.post('/detect-account', controller.detectAccount);

  return router;
}
