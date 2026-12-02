import { Router } from 'express';
import type { CspMarketController } from '../../controllers/f2a/cspMarketController.js';

export function createCspRouter(controller: CspMarketController): Router {
  const router = Router();

  router.post('/calculate', controller.calculateCsp);
  router.post('/snapshots', controller.createSnapshot);
  router.get('/snapshots/:id', controller.getSnapshot);

  return router;
}
