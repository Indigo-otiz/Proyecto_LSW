import express from 'express';
import type {AppConfig} from './config/configuration.js';
import {createSafeLogger,type SafeLogger} from './config/logger.js';
import type {HealthService} from './services/healthService.js';
import {createHealthController} from './controllers/healthController.js';
import {createHealthRouter} from './routes/healthRoutes.js';
import {createRequestContext} from './middleware/requestContext.js';
import {createJsonParser} from './middleware/jsonParser.js';
import {createNotFound} from './middleware/notFound.js';
import {createErrorHandler} from './middleware/errorHandler.js';
export interface AppDependencies {
  healthService: HealthService;
  v2Router?: express.Router;
  clock?: () => string;
  idGenerator?: () => string;
  logger?: SafeLogger;
}
export function createApp(config: AppConfig, dependencies: AppDependencies) {
  const clock = dependencies.clock ?? (() => new Date().toISOString());
  const logger = dependencies.logger ?? createSafeLogger();
  const app = express();
  app.disable('x-powered-by');
  app.use((_req, res, next) => {
    res.setHeader('Access-Control-Allow-Origin', '*');
    res.setHeader('Access-Control-Allow-Methods', 'GET, POST, PUT, PATCH, DELETE, OPTIONS');
    res.setHeader('Access-Control-Allow-Headers', '*');
    if (_req.method === 'OPTIONS') {
      res.sendStatus(204);
      return;
    }
    next();
  });
  app.use(createRequestContext(dependencies.idGenerator));
  app.use(createJsonParser(config.jsonPayloadMaxBytes));
  app.use('/api/v1', createHealthRouter(createHealthController(dependencies.healthService, clock)));
  if (dependencies.v2Router) {
    app.use('/api/v2', dependencies.v2Router);
  }
  app.use(createNotFound(clock));
  app.use(createErrorHandler(clock, logger));
  return app;
}
