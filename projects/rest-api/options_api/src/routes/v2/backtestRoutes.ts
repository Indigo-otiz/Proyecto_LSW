import { Router } from 'express';
import type { BacktestController } from '../../controllers/backtestController.js';

/** Simulación histórica de solo cálculo (historical-backtesting, BKT-16). */
export function createBacktestRouter(controller: BacktestController): Router {
  const router = Router();
  router.get('/contracts', controller.getContracts);
  router.post('/run', controller.run);
  router.post('/auto', controller.auto);
  return router;
}
