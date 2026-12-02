import { Router } from 'express';
import type { SimulationController } from '../../controllers/f2a/simulationController.js';

export function createSimulationRouter(controller: SimulationController): Router {
  const router = Router();

  router.post('/calculate', controller.calculate);
  router.post('/', controller.saveSnapshot);
  router.get('/:id', controller.getSnapshot);
  router.get('/', controller.listSnapshots);

  return router;
}
