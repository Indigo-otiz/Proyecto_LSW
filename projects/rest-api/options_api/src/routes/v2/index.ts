import { Router } from 'express';
import type { RequestHandler, Request, Response, NextFunction } from 'express';
import { createOrderIntentRouter } from '../f2a/orderIntentRoutes.js';
import { createCashRouter } from '../f2a/cashRoutes.js';
import { createSimulationRouter } from '../f2a/simulationRoutes.js';
import type { AccountVerificationController } from '../../controllers/f2a/accountVerificationController.js';
import type { CoreFeedController } from '../../controllers/f2a/coreFeedController.js';
import { createAuthRouter } from '../f2a/authRouter.js';
import { createLifecycleRouter } from '../f2a/lifecycleRouter.js';
import { createWebullBrokerRouter } from '../f2a/webullBrokerRouter.js';
import { createCspRouter } from '../f2a/cspRouter.js';
import { createMarketRouter } from '../f2a/marketRouter.js';
import { createCcRouter } from '../f2a/ccRouter.js';
import { createPortfolioRouter } from '../f2a/portfolioRouter.js';
import { createAlpacaBrokerRouter } from '../f2a/alpacaBrokerRouter.js';
import { createCspOrderRouter } from '../f2a/cspOrderRouter.js';
import { createIbkrBrokerRouter } from '../f2a/ibkrBrokerRouter.js';
import { createTradingRouter } from '../f2a/tradingRouter.js';
import { createMarketDataRouter } from './marketDataRoutes.js';
import { createBacktestRouter } from './backtestRoutes.js';
import type { BacktestController } from '../../controllers/backtestController.js';
import { createMultibrokerExecutionRouter } from './multibrokerExecutionRoutes.js';
import { createTransmissionGate } from './transmissionGate.js';
import type { MarketDataController } from '../../controllers/marketDataController.js';
import type { MultibrokerExecutionController } from '../../controllers/multibrokerExecutionController.js';
import type { OrderIntentController } from '../../controllers/f2a/orderIntentController.js';
import type { CashController } from '../../controllers/f2a/cashController.js';
import type { SimulationController } from '../../controllers/f2a/simulationController.js';
import type { BilateralAuthController } from '../../controllers/f2a/bilateralAuthController.js';
import type { OptionLifecycleController } from '../../controllers/f2a/optionLifecycleController.js';
import type { WebullBrokerController } from '../../controllers/f2a/webullBrokerController.js';
import type { CspMarketController } from '../../controllers/f2a/cspMarketController.js';
import type { CcPortfolioController } from '../../controllers/f2a/ccPortfolioController.js';
import type { AlpacaBrokerController } from '../../controllers/f2a/alpacaBrokerController.js';
import type { TradingReconciliationController } from '../../controllers/f2a/tradingReconciliationController.js';
import { IaCoreController, iaCoreController } from '../../controllers/f2a/iaCoreController.js';

export interface V2Dependencies {
  orderIntentController: OrderIntentController;
  cashController: CashController;
  simulationController?: SimulationController;
  authController?: BilateralAuthController;
  /** Clave de firma de sesiones (SESSION_SIGNING_KEY); sin ella, modo local no verificado. */
  sessionSigningKey?: string | undefined;
  accountVerificationController?: AccountVerificationController;
  coreFeedController?: CoreFeedController;
  lifecycleController?: OptionLifecycleController;
  webullController?: WebullBrokerController;
  cspController?: CspMarketController;
  ccPortfolioController?: CcPortfolioController;
  alpacaController?: AlpacaBrokerController;
  tradingController?: TradingReconciliationController;
  marketDataController?: MarketDataController;
  /** Simulación histórica de solo cálculo (historical-backtesting); no transmite órdenes. */
  backtestController?: BacktestController;
  multibrokerExecutionController?: MultibrokerExecutionController;
  iaCoreController?: IaCoreController;
  /** Modo aislado de órdenes (S3): sustituye `/orders` y cierra con 503 las rutas heredadas (lecturas y escrituras). */
  isolatedOrders?: { router: Router; legacyBlock: RequestHandler };
  /** Compuerta P-1: si se informa, las rutas que transmiten solo atienden cuando devuelve true. */
  transmissionGate?: () => boolean;
  /** Habilitación acotada de intenciones (ver `createTransmissionGate`). */
  scopedIntentRoutes?: boolean;
}

export function createIaRateLimiter(options: { maxRequestsPerWindow?: number; windowMs?: number } = {}): RequestHandler {
  const maxRequests = options.maxRequestsPerWindow ?? 60;
  const windowMs = options.windowMs ?? 60_000;
  const clients = new Map<string, { count: number; resetAt: number }>();

  const cleanup = (now: number): void => {
    for (const [ip, entry] of clients.entries()) {
      if (entry.resetAt <= now) {
        clients.delete(ip);
      }
    }
  };

  const timer = setInterval(() => cleanup(Date.now()), windowMs);
  if (timer.unref) {
    timer.unref();
  }

  return (req: Request, res: Response, next: NextFunction): void => {
    const now = Date.now();
    cleanup(now);

    const ip = req.ip || req.socket.remoteAddress || 'unknown';
    const entry = clients.get(ip);

    if (!entry || entry.resetAt <= now) {
      clients.set(ip, { count: 1, resetAt: now + windowMs });
      next();
      return;
    }

    if (entry.count >= maxRequests) {
      const retryAfter = Math.ceil((entry.resetAt - now) / 1000);
      res.set('Retry-After', String(retryAfter));
      res.status(429).json({
        status: 'error',
        error: {
          code: 'RATE_LIMIT_EXCEEDED',
          message: `Límite de solicitudes para evaluación de IA excedido (${maxRequests} req/min). Reintente en ${retryAfter} segundos.`,
        },
      });
      return;
    }

    entry.count += 1;
    next();
  };
}

export function createV2Router(deps: V2Dependencies): Router {
  const router = Router();

  router.get('/health', (_req, res) => {
    res.json({
      status: 'HEALTHY',
      apiVersion: 'v2',
      timestamp: new Date().toISOString(),
    });
  });

  if (deps.isolatedOrders) router.use(deps.isolatedOrders.legacyBlock);
  if (deps.transmissionGate) router.use(createTransmissionGate(deps.transmissionGate, deps.scopedIntentRoutes ? { scopedIntentRoutes: true } : {}));

  router.use('/orders', deps.isolatedOrders ? deps.isolatedOrders.router : createOrderIntentRouter(deps.orderIntentController));
  if (deps.marketDataController) {
    router.use('/market-data', createMarketDataRouter(deps.marketDataController));
  }
  if (deps.backtestController) {
    router.use('/backtests', createBacktestRouter(deps.backtestController));
  }
  if (deps.multibrokerExecutionController) {
    router.use('/execution', createMultibrokerExecutionRouter(deps.multibrokerExecutionController));
  }
  router.use('/accounts', createCashRouter(deps.cashController));
  if (deps.simulationController) {
    router.use('/simulations', createSimulationRouter(deps.simulationController));
  }
  if (deps.coreFeedController) {
    router.get('/core-feeds/:symbol', deps.coreFeedController.getFeeds);
    router.get('/market/core-feeds/:symbol', deps.coreFeedController.getFeeds);
  }
  const effectiveIaController = deps.iaCoreController ?? iaCoreController;
  const iaLimiter = createIaRateLimiter();
  router.post('/cores/evaluate/ia', iaLimiter, effectiveIaController.evaluate);
  router.post('/cores/ia/evaluate', iaLimiter, effectiveIaController.evaluate);
  router.post('/cores/ia/ask', iaLimiter, effectiveIaController.ask);
  if (deps.authController) {
    router.use('/auth', createAuthRouter(deps.authController, deps.sessionSigningKey, deps.accountVerificationController));
  }
  if (deps.lifecycleController) {
    router.use('/lifecycle', createLifecycleRouter(deps.lifecycleController));
  }
  if (deps.webullController) {
    router.use('/brokers/webull', createWebullBrokerRouter(deps.webullController));
    router.use('/orders/cc', createWebullBrokerRouter(deps.webullController));
  }
  if (deps.cspController) {
    router.use('/csp', createCspRouter(deps.cspController));
    router.use('/market', createMarketRouter(deps.cspController));
    router.get('/catalogs', deps.cspController.getCatalogs);
    router.get('/catalogs/:key', deps.cspController.getCatalogs);
  }
  if (deps.ccPortfolioController) {
    router.use('/cc', createCcRouter(deps.ccPortfolioController));
    router.use('/portfolio', createPortfolioRouter(deps.ccPortfolioController));
  }
  if (deps.alpacaController) {
    router.use('/brokers/alpaca', createAlpacaBrokerRouter(deps.alpacaController));
    router.use('/orders/csp', createCspOrderRouter(deps.alpacaController));
  }
  if (deps.tradingController) {
    router.use('/brokers/ibkr', createIbkrBrokerRouter(deps.tradingController));
    router.use('/trading', createTradingRouter(deps.tradingController));
  }

  return router;
}
