import { Router } from 'express';
import type { CcPortfolioController } from '../../controllers/f2a/ccPortfolioController.js';

export function createCcRouter(controller: CcPortfolioController): Router {
  const router = Router();

  router.post('/calculate', controller.calculateCoveredCall);
  router.post('/snapshots', controller.createSnapshot);
  router.get('/snapshots/:id', controller.getSnapshot);
  router.get('/snapshots/owner/:ownerRef', controller.listOwnerSnapshots);

  return router;
}
