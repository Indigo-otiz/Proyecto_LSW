import { Router } from 'express';
import type { OrderIntentController } from '../../controllers/f2a/orderIntentController.js';

export function createOrderIntentRouter(controller: OrderIntentController): Router {
  const router = Router();

  router.post('/', controller.createIntent);
  router.get('/', controller.listIntents);
  router.post('/intents', controller.createIntent);
  router.get('/intents/:clientOrderId', controller.getIntent);
  router.get('/intents/by-id/:intentId', controller.getIntentById);
  router.get('/intents', controller.listIntents);
  router.post('/intents/:intentId/confirm', controller.confirmIntent);
  router.post('/intents/:intentId/submit', controller.submitOrder);
  router.post('/intents/:intentId/reconcile', controller.reconcileOrder);
  router.post('/intents/:intentId/cancel', controller.cancelOrder);

  return router;
}
