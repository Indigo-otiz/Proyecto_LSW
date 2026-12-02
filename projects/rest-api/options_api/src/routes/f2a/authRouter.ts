import type { AccountVerificationController } from '../../controllers/f2a/accountVerificationController.js';
import { createCallerGuard } from '../../security/callerGuard.js';
import { Router } from 'express';
import type { BilateralAuthController } from '../../controllers/f2a/bilateralAuthController.js';

export function createAuthRouter(controller: BilateralAuthController, sessionSigningKey?: string | undefined, verification?: AccountVerificationController): Router {
  const router = Router();
  const caller = createCallerGuard(sessionSigningKey);

  router.post('/bilateral', controller.createSession);
  router.post('/register', controller.register);
  router.post('/login', controller.login);
  router.get('/accounts', caller, controller.getBrokerAccounts);
  router.post('/accounts', caller, controller.addBrokerAccount);
  router.post('/accounts/clear-defaults', caller, controller.clearDefaultAccounts);
  router.post('/seed-demo-accounts', caller, controller.seedDemoAccounts);
  router.delete('/accounts/:accountId', caller, controller.deleteBrokerAccount);
  if (verification) {
    router.post('/accounts/:accountId/verify', caller, verification.verify);
    router.get('/accounts/:accountId/verification', caller, verification.last);
  }
  router.post('/verify', controller.verifySession);
  router.get('/sessions/:id', controller.getSession);
  router.delete('/sessions/:id', controller.revokeSession);

  return router;
}
