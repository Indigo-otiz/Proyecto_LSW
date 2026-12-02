import { Router } from 'express';
import type { MultibrokerExecutionController } from '../../controllers/multibrokerExecutionController.js';

export function createMultibrokerExecutionRouter(controller: MultibrokerExecutionController): Router {
  const router = Router();
  router.post('/preflight', controller.preflight);
  router.post('/execute', controller.execute);
  return router;
}
