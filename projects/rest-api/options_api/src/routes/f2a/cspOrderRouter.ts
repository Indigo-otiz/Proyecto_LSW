import { Router } from 'express';
import type { AlpacaBrokerController } from '../../controllers/f2a/alpacaBrokerController.js';

export function createCspOrderRouter(controller: AlpacaBrokerController): Router {
  const router = Router();

  router.post('/', controller.createCspOrder);
  router.get('/:id', controller.getCspOrder);

  return router;
}
