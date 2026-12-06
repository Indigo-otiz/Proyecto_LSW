// RAÍZ DE COMPOSICIÓN del modo aislado de órdenes (S3, OJP-13). Su grafo de importaciones NO alcanza el gestor heredado
// (`persistence/dualDatabaseManager`) ni `saveOrderIntent`/`listOrderIntents`: lo verifica `tests/f2a/isolatedRootGraph.test.ts`
// con el script de C. Las dependencias que sí viven en el gestor (credenciales y custodia) llegan como FUNCIONES inyectadas
// desde la raíz heredada (`bootstrapV2`); aquí no se importa ningún módulo de persistencia.
import { Router } from 'express';
import type { NextFunction, Request, RequestHandler, Response } from 'express';
import type { BrokerAdapterPort, SupportedBroker } from '@sixseven/contracts';
import type { F2AAccountRepositoryPort, F2ACashRepositoryPort } from '../../../repositories/f2a/ports.js';
import { EMPTY_RUNTIME_SETTINGS } from '../../../config/runtimeSettings.js';
import type { RuntimeSettings } from '../../../config/runtimeSettings.js';
import { effectiveDatastore, verifyAccessToken, verifyOperationalSession } from '../../../security/accessToken.js';
import { isJournalError } from '../../../journal/errors.js';
import { resolveOrderIntentRepository } from '../../../journal/orderIntentRepositoryAdapter.js';
import type { OrderJournalRouter } from '../../../journal/orderJournalRouter.js';
import type { Datastore } from '../../../journal/types.js';
import { OrderIntentController } from '../../../controllers/f2a/orderIntentController.js';
import type { StrictAccess } from '../../../controllers/f2a/orderIntentController.js';
import type { OptionsOrderPolicy } from '../../../controllers/f2a/orderIntentController.js';
import { createOrderIntentRouter } from '../../../routes/f2a/orderIntentRoutes.js';
import { OrderExecutionService, OrderOutcomeUncertainError, TransmissionClosedError } from '../orderExecutionService.js';
import type { CoveredShareReader, TransmissionGuard } from '../orderExecutionService.js';
import { FinancialEffectsDisabledError, createFailClosedCashPort } from './failClosedCashPort.js';
import { IsolatedOrderIntentService } from './isolatedOrderIntentService.js';

export interface IsolatedOrdersDeps {
  journalRouter: OrderJournalRouter;
  adapters: Map<SupportedBroker, BrokerAdapterPort>;
  /** Solo lectura de caja: el camino aislado nunca muta caja ni ledger. */
  cashReads: Pick<F2ACashRepositoryPort, 'getAccountCash' | 'listLedgerEntries'>;
  accountRepo: F2AAccountRepositoryPort;
  signingKey: string | undefined;
  resolveCredentials: StrictAccess['resolveCredentials'];
  runtimeSettings?: RuntimeSettings;
  shareReader?: CoveredShareReader;
  clock?: () => string;
  idGenerator?: () => string;
  /** D1 (v2-ordenes-paper-desde-modos): política de órdenes de opción; sin ella, fallo cerrado y lista vacía. */
  optionsOrderPolicy?: OptionsOrderPolicy;
  accountLookup?: (accountId: string, options?: { datastore?: Datastore | undefined; ownerId?: string | undefined } | undefined) => Promise<{ id: string; cashSource?: string | undefined; totalCashUSD?: number | undefined; broker: string; accountNumber: string; userId?: string | undefined; ownerEmail?: string | undefined; environment?: string | undefined; isActive?: boolean | undefined; reservedCollateralUSD?: number | undefined } | null> | undefined;
}

/** `revision` es INTERNA del journal: se elimina de toda respuesta de órdenes (también anidada y en errores). */
export function toClientIntent<T>(value: T): T {
  if (Array.isArray(value)) return value.map((v) => toClientIntent(v)) as unknown as T;
  if (value !== null && typeof value === 'object' && Object.getPrototypeOf(value) === Object.prototype) {
    const out: Record<string, unknown> = {};
    for (const [k, v] of Object.entries(value as Record<string, unknown>)) if (k !== 'revision') out[k] = toClientIntent(v);
    return out as T;
  }
  return value;
}

/** Rutas heredadas que invocan los mismos servicios sin sesión ni almacén: cerradas (lecturas y escrituras) en modo aislado. */
const LEGACY_FAMILIES: readonly RegExp[] = [
  /^\/brokers\/[^/]+\/orders(\/|$)/,
  /^\/orders\/csp(\/|$)/,
  /^\/orders\/cc(\/|$)/,
  /^\/trading(\/|$)/,
];

export function createIsolatedLegacyBlock(): RequestHandler {
  return (req, res, next) => {
    // Express enruta SIN distinguir mayúsculas: se compara igual (VERIFY de #101, CRITICAL-1).
    const path = req.path.toLowerCase();
    if (LEGACY_FAMILIES.some((re) => re.test(path))) {
      res.status(503).json({ success: false, error: { code: 'ISOLATED_MODE_LEGACY_ROUTE', message: 'Ruta no disponible en el modo aislado.' } });
      return;
    }
    next();
  };
}

const HANDLERS = ['createIntent', 'getIntent', 'getIntentById', 'listIntents', 'confirmIntent', 'submitOrder', 'reconcileOrder', 'cancelOrder'] as const;

function sanitizedError(err: unknown, res: Response): void {
  const send = (status: number, code: string, message: string) => res.status(status).json({ success: false, error: { code, message } });
  if (isJournalError(err)) {
    if (err.code === 'JOURNAL_CONFLICT') return void send(409, 'ORDER_STATE_CONFLICT', 'La orden cambió mientras se procesaba; consulte su estado y reintente.');
    if (err.code === 'JOURNAL_UNAVAILABLE' || err.code === 'JOURNAL_NOT_READY') return void send(503, 'ORDER_JOURNAL_UNAVAILABLE', 'El registro de órdenes no está disponible.');
    return void send(500, 'ORDER_JOURNAL_CONTRACT', 'Error interno del registro de órdenes.');
  }
  if (err instanceof FinancialEffectsDisabledError) return void send(503, 'ORDER_FINANCIAL_EFFECTS_DISABLED', 'Esta operación requiere movimientos de caja, deshabilitados en el modo aislado.');
  if (err instanceof TransmissionClosedError) return void send(503, 'TRANSMISSION_CLOSED', 'La transmisión está cerrada tras un resultado ambiguo; concilie la orden.');
  if (err instanceof OrderOutcomeUncertainError) return void send(503, 'ORDER_OUTCOME_UNCERTAIN', 'La orden pudo enviarse pero su desenlace no se registró; concilie la orden antes de continuar.');
  return void send(500, 'INTERNAL_ERROR', 'Error interno.');
}

export function createIsolatedOrdersRouter(deps: IsolatedOrdersDeps): Router {
  const key = deps.signingKey;
  const clock = deps.clock;
  const idGenerator = deps.idGenerator;
  // Cierre de transmisión por almacén, en el proceso: defensa adicional (la garantía real es el CAS y el bloqueo leído del almacén).
  const closed = new Set<Datastore>();
  const guardFor = (ds: Datastore): TransmissionGuard => ({ isClosed: () => closed.has(ds), close: () => { closed.add(ds); } });

  const dispatch = (name: (typeof HANDLERS)[number]): RequestHandler => async (req: Request, res: Response, next: NextFunction) => {
    try {
      // 1. Sesión v2 y almacén firmado: se resuelven ANTES de cualquier I/O.
      const bearer = /^Bearer (.+)$/i.exec(String(req.headers.authorization ?? ''))?.[1];
      const access = key && bearer ? verifyAccessToken(bearer, key) : null;
      if (!access) return void res.status(401).json({ success: false, error: { code: 'AUTH_REQUIRED', message: 'Sesión requerida o expirada.' } });
      if (access.version !== 'v2') return void res.status(401).json({ success: false, error: { code: 'SESSION_V2_REQUIRED', message: 'Inicie sesión de nuevo para operar órdenes.' } });
      const header = req.headers['x-datastore-mode'];
      if (effectiveDatastore(access, header).conflict) return void res.status(409).json({ success: false, error: { code: 'DATASTORE_MISMATCH', message: 'El almacén indicado no corresponde al de la sesión.' } });
      const principal = verifyOperationalSession(bearer!, key!);
      if (!principal) return void res.status(401).json({ success: false, error: { code: 'AUTH_REQUIRED', message: 'Sesión requerida o expirada.' } });

      // 2. Repositorio ligado al almacén y al dueño de la sesión (o fallo cerrado clasificado).
      const { repository } = await resolveOrderIntentRepository(deps.journalRouter, principal, { requestedDatastore: typeof header === 'string' ? header : undefined });

      // 3. Servicios POR PETICIÓN sobre ese repositorio; caja en solo lectura.
      const cash = createFailClosedCashPort(deps.cashReads);
      const intents = new IsolatedOrderIntentService(repository, cash, deps.accountRepo, clock, idGenerator);
      const execution = new OrderExecutionService(
        repository,
        cash,
        deps.accountRepo,
        deps.adapters,
        clock,
        idGenerator,
        undefined,
        deps.shareReader,
        guardFor(principal.datastore),
        deps.accountLookup
          ? (accId, opts) =>
              deps.accountLookup!(accId, {
                datastore: opts?.datastore ?? principal.datastore,
                ownerId: opts?.ownerId ?? principal.email,
              })
          : undefined
      );
      const controller = new OrderIntentController(intents, execution, deps.runtimeSettings ?? EMPTY_RUNTIME_SETTINGS, { requireV2: true, signingKey: key, resolveCredentials: deps.resolveCredentials }, deps.optionsOrderPolicy ?? {});

      // 4. La revisión nunca sale al cliente.
      const json = res.json.bind(res);
      res.json = ((body: unknown) => json(toClientIntent(body))) as Response['json'];
      await controller[name](req, res, next);
    } catch (err) { next(err); }
  };

  const dispatcher = Object.fromEntries(HANDLERS.map((h) => [h, dispatch(h)])) as unknown as OrderIntentController;
  const router = Router();
  router.use(createOrderIntentRouter(dispatcher));
  router.use((err: unknown, _req: Request, res: Response, _next: NextFunction) => sanitizedError(err, res));
  return router;
}
