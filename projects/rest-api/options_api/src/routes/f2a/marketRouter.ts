import { Router } from 'express';
import type { CspMarketController } from '../../controllers/f2a/cspMarketController.js';

export function createMarketRouter(controller: CspMarketController): Router {
  const router = Router();

  router.get('/chain/:underlying', controller.getOptionChain);
  router.get('/quotes/:symbol', controller.getQuote);
  router.get('/spot/:symbol', controller.getQuote);
  router.get('/providers', controller.getMarketDataProviders);
  router.get('/capabilities', controller.getMarketCapabilities);
  router.post('/capabilities/active', controller.setActiveCapabilityProvider);
  router.post('/providers/:code/credentials', controller.updateProviderCredentials);
  router.get('/catalogs', controller.getCatalogs);
  router.get('/catalogs/:key', controller.getCatalogs);

  return router;
}
