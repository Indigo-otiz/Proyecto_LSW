import { Router } from 'express';
import type { CcPortfolioController } from '../../controllers/f2a/ccPortfolioController.js';

export function createPortfolioRouter(controller: CcPortfolioController): Router {
  const router = Router();

  router.get('/summary/:accountId', controller.getSummary);
  router.get('/positions/:accountId', controller.getPositions);
  router.post('/deposit', controller.depositCash);
  router.get('/ledger/:accountId', controller.getLedger);

  return router;
}
