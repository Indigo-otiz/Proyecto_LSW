import { AccountAnalysisEvidenceController } from './controllers/f2a/accountAnalysisEvidenceController.js';
import { AlpacaAnalysisEvidenceService } from './services/brokers/alpacaAnalysisEvidence.js';
import { createCallerGuard } from './security/callerGuard.js';
import type {SharedPersistencePort} from './services/f2a/sharedPersistencePort.js';
import { AccountVerificationController } from './controllers/f2a/accountVerificationController.js';
import { AccountVerificationService } from './services/brokers/accountVerificationService.js';
import { IbkrUnifiedBrokerAdapter } from './adapters/brokers/ibkr/ibkrUnifiedBrokerAdapter.js';
import { IbkrTwsBrokerAdapter } from './adapters/brokers/ibkr/ibkrTwsBrokerAdapter.js';
import { CoreFeedController } from './controllers/f2a/coreFeedController.js';
import { CoreFeedService } from './services/f2a/coreFeeds.js';
import { getYahooCrumb } from './services/f2a/cspMarketService.js';
import { createCatalogFeedResolver } from './services/f2a/feedProviderResolver.js';
import {parseConfiguration,getRuntimeSettings,type AppConfig} from './config/configuration.js';
import {DualDatabaseManager} from './persistence/dualDatabaseManager.js';
import {MarketCredentialsRepository} from './persistence/marketCredentialsRepository.js';
import {WebullSandboxService} from './adapters/brokers/webull/webullSandboxService.js';
import { InMemoryF2ARepository } from './repositories/f2a/inMemoryF2aRepository.js';
import { OrderIntentService } from './services/f2a/orderIntentService.js';
import { OrderExecutionService } from './services/f2a/orderExecutionService.js';
import { CashService } from './services/f2a/cashService.js';
import { SimulationService } from './services/f2a/simulationService.js';
import { BilateralAuthService } from './services/f2a/bilateralAuthService.js';
import { OptionLifecycleService } from './services/f2a/optionLifecycleService.js';
import { CspMarketService } from './services/f2a/cspMarketService.js';
import { CcPortfolioService } from './services/f2a/ccPortfolioService.js';
import { OrderIntentController } from './controllers/f2a/orderIntentController.js';
import { CashController } from './controllers/f2a/cashController.js';
import { SimulationController } from './controllers/f2a/simulationController.js';
import { BilateralAuthController } from './controllers/f2a/bilateralAuthController.js';
import { OptionLifecycleController } from './controllers/f2a/optionLifecycleController.js';
import { WebullBrokerController } from './controllers/f2a/webullBrokerController.js';
import { CspMarketController } from './controllers/f2a/cspMarketController.js';
import { CcPortfolioController } from './controllers/f2a/ccPortfolioController.js';
import { AlpacaBrokerController } from './controllers/f2a/alpacaBrokerController.js';
import { TradingReconciliationController } from './controllers/f2a/tradingReconciliationController.js';
import { AlpacaPaperBrokerAdapter } from './adapters/brokers/alpaca/alpacaPaperAdapter.js';
import { BrokerReadService } from './services/brokers/brokerReadService.js';
import { WebullPaperBrokerAdapter } from './adapters/brokers/webull/webullPaperAdapter.js';
import { IbkrGatewayBrokerAdapter } from './adapters/brokers/ibkr/ibkrGatewayAdapter.js';
import { AlpacaOHLCVAdapter } from './adapters/market/alpaca/ohlcvAdapter.js';
import { AlpacaCandleService } from './services/market/alpacaCandleService.js';
import { MarketDataController } from './controllers/marketDataController.js';
import { BacktestController } from './controllers/backtestController.js';
import { BacktestService } from './services/backtest/backtestService.js';
import { createV2Router } from './routes/v2/index.js';
import type { BrokerAdapterPort, SupportedBroker } from '@sixseven/contracts';
import type { Router } from 'express';
import { getLocalOptionsBrokers, getOrderJournalMode, isAlpacaPaperOptionsScopeEnabled, isOrderTransmissionEnabled } from './config/envLoader.js';
import { createIbkrAnalysisReader, createIbkrPreflightReader, createWebullAnalysisReader, createWebullPreflightReader } from './services/f2a/brokerPreflightReaders.js';
import { createOrderJournalRouter, parseJournalMode } from './journal/orderJournalRouter.js';
import type { Datastore, OrderJournalPort } from './journal/types.js';
import { createIsolatedLegacyBlock, createIsolatedOrdersRouter } from './services/f2a/isolated/isolatedOrdersRoot.js';
import { OptionsOrderPreflight, createAlpacaPreflightReader } from './services/f2a/optionsOrderPreflight.js';
import type { OptionsOrderPolicy } from './controllers/f2a/orderIntentController.js';
import { composeJournalPorts } from './composition/composeJournalPorts.js';
import type { LifecycleResource } from './config/lifecycle.js';

/** Opciones de arranque. `orderJournalMode`/`journalPorts` se inyectan en pruebas (tienen prioridad); en modo aislado se construyen los puertos reales por almacén (ISO-12). */
export interface V2BootstrapOptions {
  orderJournalMode?: string | undefined;
  journalPorts?: Partial<Record<Datastore, OrderJournalPort>>;
  allowNonDurableJournal?: boolean;
  /** Recibe los recursos que deben cerrarse en el apagado (p. ej. el cliente Mongo del journal). */
  registerResource?: (resource: LifecycleResource) => void;
  transmissionGate?: () => boolean;
  /**
   * D1 (v2-ordenes-paper-desde-modos): política de órdenes de opción. Por omisión, preflight de solo lectura de Alpaca
   * PAPER y lista de brokers habilitados VACÍA (`OPTIONS_ENABLED_BROKERS`). Solo las pruebas con dobles la sustituyen.
   */
  optionsOrderPolicy?: OptionsOrderPolicy;
}

export function createDefaultV2Router(config: AppConfig = parseConfiguration({}), options: V2BootstrapOptions = {}): Router {
  // D1: preflight real de solo lectura (Alpaca PAPER); sin `enabledBrokers` rige la lista vacía de producción.
  // Habilitación acotada (local): solo con P-1 cerrada y la variable de PROCESO `LOCAL_PAPER_OPTIONS_SCOPE=ALPACA_PAPER`.
  // No modifica `OPTIONS_ENABLED_BROKERS` (sigue vacía y es la lista por omisión); inyecta una lista propia de un único broker.
  const localOptionsBrokers = getLocalOptionsBrokers();
  const scopedPaperOptions = options.transmissionGate === undefined && !isOrderTransmissionEnabled() && isAlpacaPaperOptionsScopeEnabled();
  const optionsOrderPolicy: OptionsOrderPolicy = options.optionsOrderPolicy ?? {
    preflight: new OptionsOrderPreflight({ ALPACA: createAlpacaPreflightReader(), IBKR: createIbkrPreflightReader(new IbkrTwsBrokerAdapter({ runtimeSettings: getRuntimeSettings(config) })), WEBULL: createWebullPreflightReader() }),
    // Con la compuerta cerrada y el alcance PAPER, el alcance acotado se conserva también con LOCAL_OPTIONS_BROKERS: solo CC/CSP de
    // apertura de esos brokers (nunca acciones u otras órdenes).
    ...(localOptionsBrokers.size > 0 || scopedPaperOptions
      ? { enabledBrokers: localOptionsBrokers.size > 0 ? localOptionsBrokers : new Set<SupportedBroker>(['ALPACA']), ...(scopedPaperOptions ? { scopedToAlpacaPaperOptions: true } : {}) }
      : {}),
  };
  const runtimeSettings=getRuntimeSettings(config);
  DualDatabaseManager.configure(runtimeSettings);
  MarketCredentialsRepository.configure(runtimeSettings);
  WebullSandboxService.configure(runtimeSettings);
  const persistence = {
    registerBilateral: (...args: Parameters<SharedPersistencePort['registerBilateral']>) => DualDatabaseManager.getInstance().registerBilateral(...args),
    loginUser: (...args: Parameters<SharedPersistencePort['loginUser']>) => DualDatabaseManager.getInstance().loginUser(...args),
    getUserBrokerAccounts: (...args: Parameters<SharedPersistencePort['getUserBrokerAccounts']>) => DualDatabaseManager.getInstance().getUserBrokerAccounts(...args),
    addBrokerAccount: (...args: Parameters<SharedPersistencePort['addBrokerAccount']>) => DualDatabaseManager.getInstance().addBrokerAccount(...args),
    deleteBrokerAccount: (...args: Parameters<SharedPersistencePort['deleteBrokerAccount']>) => DualDatabaseManager.getInstance().deleteBrokerAccount(...args),
    clearDefaultBrokerAccounts: (...args: Parameters<SharedPersistencePort['clearDefaultBrokerAccounts']>) => DualDatabaseManager.getInstance().clearDefaultBrokerAccounts(...args),
    seedDemoBrokerAccounts: (...args: Parameters<SharedPersistencePort['seedDemoBrokerAccounts']>) => DualDatabaseManager.getInstance().seedDemoBrokerAccounts(...args),
    getMarketDataProviders: (...args: Parameters<SharedPersistencePort['getMarketDataProviders']>) => DualDatabaseManager.getInstance().getMarketDataProviders(...args),
    getMarketCapabilities: (...args: Parameters<SharedPersistencePort['getMarketCapabilities']>) => DualDatabaseManager.getInstance().getMarketCapabilities(...args),
    setActiveMarketProvider: (...args: Parameters<SharedPersistencePort['setActiveMarketProvider']>) => DualDatabaseManager.getInstance().setActiveMarketProvider(...args),
    getCatalogByKey: (...args: Parameters<SharedPersistencePort['getCatalogByKey']>) => DualDatabaseManager.getInstance().getCatalogByKey(...args),
    getAllCatalogs: (...args: Parameters<SharedPersistencePort['getAllCatalogs']>) => DualDatabaseManager.getInstance().getAllCatalogs(...args),
    listOrderIntents: (...args: Parameters<SharedPersistencePort['listOrderIntents']>) => DualDatabaseManager.getInstance().listOrderIntents(...args),
  } satisfies SharedPersistencePort;
  const repo = new InMemoryF2ARepository();

  // Seed default PAPER accounts
  void repo.save({
    id: 'a0eebc99-9c0b-4ef8-bb6d-6bb9bd380a11',
    userId: 'demo-user-labserviciosweb',
    broker: 'ALPACA',
    accountNumber: 'PA99887766',
    environment: 'PAPER',
    totalCashCents: 5000000, // $50,000.00
    reservedCollateralCents: 0,
    availableFreeCashCents: 5000000,
    isActive: true,
    cashSource: 'DEFAULT', // semilla de demostración, no efectivo verificado
  });

  void repo.save({
    id: 'b0eebc99-9c0b-4ef8-bb6d-6bb9bd380a22',
    userId: 'demo-user-labserviciosweb',
    broker: 'WEBULL',
    accountNumber: 'WB1009819148',
    environment: 'PAPER',
    totalCashCents: 5000000, // $50,000.00
    reservedCollateralCents: 0,
    availableFreeCashCents: 5000000,
    isActive: true,
    cashSource: 'DEFAULT', // semilla de demostración, no efectivo verificado
  });

  void repo.save({
    id: 'c0eebc99-9c0b-4ef8-bb6d-6bb9bd380a33',
    userId: 'demo-user-labserviciosweb',
    broker: 'IBKR',
    accountNumber: 'DU1234567',
    environment: 'PAPER',
    totalCashCents: 5000000, // $50,000.00
    reservedCollateralCents: 0,
    availableFreeCashCents: 5000000,
    isActive: true,
    cashSource: 'DEFAULT', // semilla de demostración, no efectivo verificado
  });

  const alpacaAdapter = new AlpacaPaperBrokerAdapter();
  const webullAdapter = new WebullPaperBrokerAdapter({runtimeSettings});
  // Sin URL pública por defecto (H-20): si IBKR_GATEWAY_URL falta, el adaptador responde CONFIGURATION_INCOMPLETE.
  const ibkrGatewayUrl = runtimeSettings.get('IBKR_GATEWAY_URL');
  const ibkrAdapter = new IbkrGatewayBrokerAdapter({
    defaultBaseUrl: ibkrGatewayUrl,
    runtimeSettings,
  });

  const ibkrUnifiedAdapter = new IbkrUnifiedBrokerAdapter({ gatewayAdapter: ibkrAdapter, twsAdapter: new IbkrTwsBrokerAdapter({ runtimeSettings }) });
  const adapters = new Map<any, BrokerAdapterPort>([
    ['ALPACA', alpacaAdapter],
    ['WEBULL', webullAdapter],
    // Ejecución por canal explícito (5.1): TWS y Gateway se resuelven por `ibkrChannel`; sin canal no se transmite.
    ['IBKR', ibkrUnifiedAdapter],
  ]);

  const shareReader = new BrokerReadService(
    new Map<any, any>([
      ['ALPACA', alpacaAdapter],
      ['WEBULL', webullAdapter],
      ['IBKR', ibkrUnifiedAdapter],
    ]),
    repo
  );
  const intentService = new OrderIntentService(repo, repo, repo, undefined, undefined, persistence);
  const executionService = new OrderExecutionService(
    repo,
    repo,
    repo,
    adapters,
    undefined,
    undefined,
    (i) => DualDatabaseManager.getInstance().saveOrderIntent(i).then((r) => r.durable),
    shareReader,
    undefined,
    (id, opts) => DualDatabaseManager.getInstance().getBrokerAccountById(id, opts?.datastore, opts?.ownerId)
  );
  const cashService = new CashService(repo, repo);
  const simulationService = new SimulationService(repo);
  const bilateralAuthService = new BilateralAuthService(repo, persistence);
  const lifecycleService = new OptionLifecycleService(repo);
  const cspMarketService = new CspMarketService(repo, runtimeSettings, persistence, undefined, MarketCredentialsRepository.getInstance());
  const ccPortfolioService = new CcPortfolioService(repo, repo, repo, repo);

  const orderIntentController = new OrderIntentController(intentService, executionService, runtimeSettings, {
    // Acceso estricto: token de usuario + credenciales de la cuenta de la intención + confirmación explícita.
    signingKey: runtimeSettings.get('SESSION_SIGNING_KEY'),
    resolveCredentials: (a) => DualDatabaseManager.getInstance().resolveEligibleAccountCredentials(a),
  }, optionsOrderPolicy);
  const cashController = new CashController(cashService);
  const simulationController = new SimulationController(simulationService);
  const coreFeedController = new CoreFeedController(new CoreFeedService({
    providers: createCatalogFeedResolver(
      DualDatabaseManager.getInstance(),
      runtimeSettings,
      MarketCredentialsRepository.getInstance()
    ),
    yahooSession: getYahooCrumb,
  }));
  const accountVerificationController = new AccountVerificationController(new AccountVerificationService({
    persistence: {
      resolveAccountCredentials: (a) => DualDatabaseManager.getInstance().resolveEligibleAccountCredentials(a),
      saveAccountVerification: (a) => DualDatabaseManager.getInstance().saveAccountVerification(a),
      getAccountVerification: (a) => DualDatabaseManager.getInstance().getAccountVerification(a),
    },
    adapters: { ALPACA: alpacaAdapter, WEBULL: webullAdapter, IBKR: ibkrUnifiedAdapter },
    // Un saldo leído del broker (solo lectura) es la única vía a cashSource BROKER (#67): hidratar y promover.
    onVerified: async (r) => {
      if (!r.balances) return;
      await cashService.getAccountCashSummary(r.accountId);
      await cashService.applyVerifiedBalance(r.accountId, r.balances.cashCents);
    },
  }));
  const authController = new BilateralAuthController(bilateralAuthService, runtimeSettings.get('SESSION_SIGNING_KEY'));
  const lifecycleController = new OptionLifecycleController(lifecycleService);
  const webullController = new WebullBrokerController(executionService);
  const cspController = new CspMarketController(cspMarketService, config.nodeEnv);
  const ccPortfolioController = new CcPortfolioController(ccPortfolioService);
  const alpacaController = new AlpacaBrokerController(executionService, intentService);
  const tradingController = new TradingReconciliationController(executionService, intentService);

  // MDS-04: las velas se sirven solo si el proveedor activo de BARS del almacén seleccionado tiene adaptador; sin proveedor implícito.
  const marketDataController = new MarketDataController(
    new AlpacaCandleService(new AlpacaOHLCVAdapter({ runtimeSettings, credentialsRepo: MarketCredentialsRepository.getInstance() })),
    persistence.getMarketCapabilities
  );
  // historical-backtesting: solo lectura con credenciales generales del catálogo de la base activa (sin variables de entorno).
  const backtestController = new BacktestController(new BacktestService({
    providers: createCatalogFeedResolver(DualDatabaseManager.getInstance(), runtimeSettings, MarketCredentialsRepository.getInstance()),
    stockFeed: runtimeSettings.get('ALPACA_STOCK_FEED') || 'iex',
  }));
  // TODO(seguridad): habilitar MultibrokerExecutionController (/execution) en una tarea posterior, con controles de acceso.

  // Modo aislado (ORDER_JOURNAL_MODE=isolated): requiere clave de firma (sin ella el arranque falla, no degrada a legado).
  // Sin puertos inyectados todo responde 503 (JOURNAL_NOT_READY): nunca hay respaldo en memoria ni en el otro almacén.
  const journalMode = parseJournalMode('orderJournalMode' in options ? options.orderJournalMode : getOrderJournalMode());
  let isolatedOrders: { router: Router; legacyBlock: ReturnType<typeof createIsolatedLegacyBlock> } | undefined;
  if (journalMode !== 'inactive') {
    const signingKey = runtimeSettings.get('SESSION_SIGNING_KEY');
    if (journalMode === 'isolated' && !signingKey) throw new Error('ORDER_JOURNAL_MODE=isolated requiere SESSION_SIGNING_KEY.');
    // ISO-12: puertos durables reales por almacén configurado (sin DDL; sin configuración → 503). Los inyectados en pruebas mandan.
    const composed = composeJournalPorts({ mode: journalMode, settings: runtimeSettings, skip: new Set(Object.keys(options.journalPorts ?? {}) as Datastore[]) });
    composed.resources.forEach((r) => options.registerResource?.(r));
    const journalPorts: Partial<Record<Datastore, OrderJournalPort>> = { ...composed.ports, ...(options.journalPorts ?? {}) };
    isolatedOrders = {
      legacyBlock: createIsolatedLegacyBlock(),
      router: createIsolatedOrdersRouter({
        journalRouter: createOrderJournalRouter({ mode: 'orderJournalMode' in options ? options.orderJournalMode : getOrderJournalMode(), ports: journalPorts, ...(options.allowNonDurableJournal ? { allowNonDurable: true } : {}) }),
        adapters,
        cashReads: repo,
        accountRepo: repo,
        // Acciones de Covered Call y ventas spot: lectura del broker para ALPACA, WEBULL e IBKR (unificado: TWS o Gateway).
        shareReader: new BrokerReadService(new Map<any, any>([['ALPACA', alpacaAdapter], ['WEBULL', webullAdapter], ['IBKR', ibkrUnifiedAdapter]]), repo),
        signingKey,
        resolveCredentials: (a) => DualDatabaseManager.getInstance().resolveEligibleAccountCredentials(a),
        runtimeSettings,
        accountLookup: (id, opts) => DualDatabaseManager.getInstance().getBrokerAccountById(id, opts?.datastore, opts?.ownerId),
        optionsOrderPolicy,
      }),
    };
  }

  const router = createV2Router({
    ...(isolatedOrders ? { isolatedOrders } : {}),
    sessionSigningKey: runtimeSettings.get('SESSION_SIGNING_KEY'),
    accountVerificationController,
    coreFeedController,
    orderIntentController,
    cashController,
    simulationController,
    authController,
    lifecycleController,
    webullController,
    cspController,
    ccPortfolioController,
    alpacaController,
    tradingController,
    marketDataController,
    backtestController,
    // Compuerta P-1: por omisión cerrada (transmissionGate: () => false).
    // Habilitada operativamente en vivo mediante ENABLE_ORDER_TRANSMISSION=true o inyección en options.
    transmissionGate: options.transmissionGate ?? (isOrderTransmissionEnabled() ? () => true : () => false),
    ...(scopedPaperOptions ? { scopedIntentRoutes: true } : {}),
  });
  const analysisEvidence = new AccountAnalysisEvidenceController(
    // Same owner + eligibility gate as account verification (#133): PAPER, active, non-demo account by exact id.
    new AlpacaAnalysisEvidenceService(p => DualDatabaseManager.getInstance().resolveEligibleAccountCredentials(p), fetch, () => new Date().toISOString(),
      { IBKR: createIbkrAnalysisReader(new IbkrTwsBrokerAdapter({ runtimeSettings })), WEBULL: createWebullAnalysisReader() }),
  );
  router.get('/auth/accounts/:accountId/analysis-evidence',
    createCallerGuard(runtimeSettings.get('SESSION_SIGNING_KEY')), analysisEvidence.read);
  return router;
}
