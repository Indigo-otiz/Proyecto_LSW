import { Router } from 'express';
import type { OptionLifecycleController } from '../../controllers/f2a/optionLifecycleController.js';

export function createLifecycleRouter(controller: OptionLifecycleController): Router {
  const router = Router();

  router.post('/evaluate', controller.evaluateExpiration);
  router.post('/assign', controller.processAssignment);
  router.get('/events', controller.listEvents);

  return router;
}
