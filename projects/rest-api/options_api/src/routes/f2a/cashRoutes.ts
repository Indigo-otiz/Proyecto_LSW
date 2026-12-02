import { Router } from 'express';
import type { CashController } from '../../controllers/f2a/cashController.js';

export function createCashRouter(controller: CashController): Router {
  const router = Router();

  router.get('/:accountId/cash', controller.getAccountCash);
  router.get('/:accountId/balances', controller.getAccountCash);
  router.get('/:accountId/ledger', controller.listLedger);

  return router;
}
