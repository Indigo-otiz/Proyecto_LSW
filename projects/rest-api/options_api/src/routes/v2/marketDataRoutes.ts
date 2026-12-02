import { Router } from 'express';
import type { MarketDataController } from '../../controllers/marketDataController.js';

export function createMarketDataRouter(controller: MarketDataController): Router {
  const router = Router();
  router.get('/candles', controller.getCandles);
  return router;
}
