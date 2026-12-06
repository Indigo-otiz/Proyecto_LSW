import {RuntimeSettings,EMPTY_RUNTIME_SETTINGS} from '../../config/runtimeSettings.js';
import type { Request, Response, NextFunction } from 'express';
import { CreateOrderIntentInputSchema } from '@sixseven/contracts';
import { effectiveDatastore, verifyAccessToken } from '../../security/accessToken.js';
import { issueConfirmationToken, verifyConfirmationToken } from '../../security/confirmationToken.js';
// OJP-13: la clase base entra como TIPO y los errores como VALORES desde el núcleo (sin el gestor heredado); el servicio
// legado `OrderIntentService` extiende el núcleo, así que sigue siendo aceptado aquí.
import type { OrderIntentCore } from '../../services/f2a/orderIntentCore.js';
import {
  ClientOrderIdConflictError,
  InsufficientFundsError,
  AccountNotFoundError,
} from '../../services/f2a/orderIntentCore.js';
import { OptionIntentRuleError } from '../../services/f2a/optionOrderRules.js';
import { OPTIONS_ENABLED_BROKERS, OptionsOrderPreflight } from '../../services/f2a/optionsOrderPreflight.js';
import type { SupportedBroker } from '@sixseven/contracts';
import type { OrderExecutionService } from '../../services/f2a/orderExecutionService.js';
import {
  OrderIntentNotFoundError,
  AccountLockedUnknownOrderError,
  BrokerAdapterNotFoundError,
  InvalidOrderStateTransitionError,
} from '../../services/f2a/orderExecutionService.js';

/**
 * Acceso estricto para transmitir (P-1): el usuario se identifica con su token, las credenciales las resuelve el
 * backend de la CUENTA de la intención (nunca del cuerpo de la petición) y cada envío exige una confirmación
 * explícita ligada a los datos de la orden. Sin `strict` rige el modo local anterior (solo pruebas locales).
 */
export interface StrictAccess {
  /** Modo aislado: solo se aceptan sesiones `v2` (un `v1` responde 401 `SESSION_V2_REQUIRED` antes de cualquier I/O). */
  requireV2?: boolean;
  /** Clave de firma de sesiones/confirmaciones; sin clave nadie puede identificarse y no se transmite. */
  signingKey: string | undefined;
  resolveCredentials(p: { email: string; accountId: string; datastore: 'POSTGRES_SUPABASE' | 'MONGODB' }): Promise<
    | { ok: true; accountId?: string; accountNumber?: string; broker?: string; credentials: { apiKey: string; secretKey: string } }
    | { ok: false; reason: 'ACCOUNT_NOT_OWNED' | 'CREDENTIALS_NOT_STORED' | 'VAULT_UNAVAILABLE' | 'STORE_UNAVAILABLE' }
  >;
}

const REASON_STATUS = { ACCOUNT_NOT_OWNED: 404, CREDENTIALS_NOT_STORED: 409, VAULT_UNAVAILABLE: 503, STORE_UNAVAILABLE: 503 } as const;

/**
 * v2-ordenes-paper-desde-modos · D1. Política de órdenes de opción del controlador (común a los dos modos de journal):
 * preflight de solo lectura ([BRK-07], [BRK-08], [BRK-10]) en `/confirm` y `/submit`, y lista de brokers habilitados
 * para transmitir ([BRK-11]). Sin preflight inyectado, una CC/CSP de apertura no se confirma ni se transmite (fallo
 * cerrado). La lista por omisión es `OPTIONS_ENABLED_BROKERS`, vacía en producción; solo las pruebas de la tubería con
 * dobles inyectan otra lista, sin modificar esa constante.
 */
export interface OptionsOrderPolicy {
  preflight?: OptionsOrderPreflight | undefined;
  enabledBrokers?: ReadonlySet<SupportedBroker> | undefined;
  /** Con P-1 cerrada: submit/reconcile/cancel solo para CC/CSP de apertura de ALPACA PAPER (ver `isAlpacaPaperOptionsScopeEnabled`). */
  scopedToAlpacaPaperOptions?: boolean | undefined;
}

export class OrderIntentController {
  constructor(
    private readonly service: OrderIntentCore & { listCombinedIntents?: (accountId?: string) => Promise<unknown[]>; listCombinedIntentsScoped?: (accountId: string, scope: { ownerRef: string; datastore: 'POSTGRES_SUPABASE' | 'MONGODB' }) => Promise<{ items: unknown[]; persistence: 'OK' | 'UNAVAILABLE' }> },
    private readonly executionService?: OrderExecutionService,
    _runtimeSettings: RuntimeSettings = EMPTY_RUNTIME_SETTINGS,
    private readonly strict?: StrictAccess,
    private readonly optionsPolicy: OptionsOrderPolicy = {}
  ) {}

  /** [BRK-07/08/10] Preflight de solo lectura de una CC/CSP de apertura; null si la orden no es de ese tipo. */
  private async optionsPreflight(intent: Parameters<OptionsOrderPreflight['check']>[0], credentials: { apiKey: string; secretKey: string; accountNumber?: string } | null) {
    if (!OptionsOrderPreflight.applies(intent)) return null;
    const at = new Date().toISOString();
    if (!this.optionsPolicy.preflight || !credentials) {
      return { passed: false, code: 'CAPACITY_NOT_VERIFIABLE' as const, observedAt: at, checks: [],
        message: !credentials ? 'No hay credenciales de la cuenta para verificar la capacidad con el broker.' : 'El preflight de opciones no está configurado en este servidor.' };
    }
    // IBKR/Webull leen la cuenta vinculada por su número (en TWS `apiKey` es el host, no la cuenta); Alpaca no lo necesita.
    const linked = intent.broker !== 'ALPACA' && credentials.accountNumber ? { accountNumber: credentials.accountNumber } : {};
    return this.optionsPolicy.preflight.check(intent, { apiKey: credentials.apiKey, secretKey: credentials.secretKey, paper: true, ...linked } as any, credentials.accountNumber);
  }

  /** Alcance acotado: una intención fuera de «CC/CSP de apertura en ALPACA» no se transmite, concilia ni cancela por esta vía. */
  private outsideScope(intent: Parameters<OptionsOrderPreflight['check']>[0]): boolean {
    // Con alcance acotado solo se permite CC/CSP de apertura de los brokers habilitados (por omisión, solo Alpaca).
    return this.optionsPolicy.scopedToAlpacaPaperOptions === true
      && !(OptionsOrderPreflight.applies(intent) && (this.optionsPolicy.enabledBrokers ?? new Set(['ALPACA'])).has(intent.broker));
  }

  private caller(req: Request): ReturnType<typeof verifyAccessToken> {
    const key = this.strict?.signingKey;
    const bearer = /^Bearer (.+)$/i.exec(String(req.headers.authorization ?? ''))?.[1];
    return key && bearer ? verifyAccessToken(bearer, key) : null;
  }

  /**
   * Sesión de la petición: correo y almacén efectivo (STV-04). Para un v2 el almacén es el `ds` firmado y un
   * encabezado contradictorio es 409 ANTES de cualquier consulta; un v1 conserva el legado (almacén por encabezado,
   * PostgreSQL por omisión; no existe el modo aislado). Responde y devuelve null si no procede.
   */
  private session(req: Request, res: Response): { email: string; datastore: 'POSTGRES_SUPABASE' | 'MONGODB' } | null {
    const access = this.caller(req);
    if (!access) { res.status(401).json({ success: false, error: { code: 'AUTH_REQUIRED', message: 'Sesión requerida o expirada.' } }); return null; }
    if (this.strict?.requireV2 && access.version !== 'v2') { res.status(401).json({ success: false, error: { code: 'SESSION_V2_REQUIRED', message: 'Inicie sesión de nuevo para operar órdenes.' } }); return null; }
    const store = effectiveDatastore(access, req.headers['x-datastore-mode']);
    if (store.conflict) { res.status(409).json({ success: false, error: { code: 'DATASTORE_MISMATCH', message: 'El almacén indicado no corresponde al de la sesión.' } }); return null; }
    return { email: access.email, datastore: store.datastore ?? (String(req.headers['x-datastore-mode']) === 'MONGODB' ? 'MONGODB' : 'POSTGRES_SUPABASE') };
  }

  /**
   * Modo estricto: identifica al llamador por su token y comprueba que la cuenta le pertenece (D0-01, D0-02).
   * Responde y devuelve null si no procede; 404 sin revelar la existencia de cuentas u órdenes ajenas.
   */
  private async strictOwner(req: Request, res: Response, accountId: string | undefined): Promise<string | null> {
    const session = this.session(req, res);
    if (!session) return null;
    const { email } = session;
    if (!accountId) return email;
    const owned = await this.strict!.resolveCredentials({ email, accountId, datastore: session.datastore });
    if (!owned.ok && owned.reason === 'ACCOUNT_NOT_OWNED') { res.status(404).json({ success: false, error: { code: 'ACCOUNT_NOT_FOUND', message: 'Cuenta no encontrada' } }); return null; }
    return email;
  }

  /** Orden visible solo para su dueño (el `ownerRef` sale del token, nunca de la petición). */
  private isOwnIntent(intent: { ownerRef?: string | null | undefined }, email: string): boolean {
    return String(intent.ownerRef ?? '').toLowerCase() === email.toLowerCase();
  }

  /** Paso 2 de 3 (preparar → confirmar → transmitir): devuelve el token que acredita lo que el usuario vio. */
  confirmIntent = async (req: Request, res: Response, next: NextFunction): Promise<void> => {
    try {
      if (!this.strict) { res.status(501).json({ success: false, error: { code: 'NOT_IMPLEMENTED', message: 'Confirmación no disponible en modo local' } }); return; }
      const session = this.session(req, res);
      if (!session) return;
      const { email } = session;
      const intent = await this.service.getIntentById(String(req.params.intentId));
      if (!intent) { res.status(404).json({ success: false, error: { code: 'ORDER_NOT_FOUND', message: 'Orden no encontrada' } }); return; }
      const owned = await this.strict.resolveCredentials({ email, accountId: intent.accountId, datastore: session.datastore });
      if (!owned.ok && owned.reason === 'ACCOUNT_NOT_OWNED') { res.status(404).json({ success: false, error: { code: 'ORDER_NOT_FOUND', message: 'Orden no encontrada' } }); return; }
      if (intent.status !== 'CREATED') { res.status(409).json({ success: false, error: { code: 'INVALID_STATE', message: `La orden está en estado ${intent.status}` } }); return; }
      // D1: una CC/CSP de apertura solo se confirma si el preflight de solo lectura la aprueba; nunca transmite.
      const preflight = await this.optionsPreflight(intent, owned.ok ? { ...owned.credentials, ...(owned.accountNumber ? { accountNumber: owned.accountNumber } : {}) } : null);
      if (preflight && !preflight.passed) {
        res.status(422).json({ success: false, error: { code: preflight.code, message: preflight.message }, data: { preflight } });
        return;
      }
      const token = issueConfirmationToken(intent, email, this.strict.signingKey!);
      res.status(200).json({ success: true, data: { confirmationToken: token, expiresInSeconds: 300, summary: {
        broker: intent.broker, accountId: intent.accountId, optionSymbol: intent.optionSymbol, orderAction: intent.orderAction,
        contractsCount: intent.contractsCount, limitPriceCents: intent.limitPriceCents, requiredCollateralCents: intent.requiredCollateralCents,
        requiredShares: intent.requiredShares, strikeCents: intent.strikeCents, strategyType: intent.strategyType, multiplier: 100,
      }, ...(preflight ? { preflight } : {}) } });
    } catch (err) { next(err); }
  };

  /** Autoriza una transmisión/conciliación estricta y devuelve las credenciales de LA cuenta; responde y devuelve null si no procede. */
  private async authorizeForBroker(req: Request, res: Response, intentId: string, needsConfirmation: boolean): Promise<{ apiKey: string; secretKey: string; paper: true; ibkrChannel?: 'TWS' | 'GATEWAY' } | null> {
    const strict = this.strict!;
    const session = this.session(req, res);
    if (!session) return null;
    const { email } = session;
    const intent = await this.service.getIntentById(intentId);
    if (!intent) { res.status(404).json({ success: false, error: { code: 'ORDER_NOT_FOUND', message: 'Orden no encontrada' } }); return null; }
    const resolved = await strict.resolveCredentials({ email, accountId: intent.accountId, datastore: session.datastore });
    if (!resolved.ok) {
      res.status(REASON_STATUS[resolved.reason]).json({ success: false, error: { code: resolved.reason, message: resolved.reason === 'ACCOUNT_NOT_OWNED' ? 'Orden no encontrada' : 'No hay credenciales utilizables para la cuenta de la orden' } });
      return null;
    }
    if (this.outsideScope(intent)) {
      res.status(403).json({ success: false, error: { code: 'TRANSMISSION_DISABLED', message: 'Transmisión de órdenes deshabilitada (compuerta P-1): solo CC/CSP de apertura en Alpaca PAPER están habilitadas.' } });
      return null;
    }
    // IBKR (5.1, H-07): el canal lo declara el cliente en cada paso y nunca se deduce; sin canal válido no hay
    // transmisión, conciliación ni cancelación, y TWS y Gateway no se mezclan.
    let ibkrChannel: 'TWS' | 'GATEWAY' | undefined;
    if (intent.broker === 'IBKR') {
      const declared = req.body?.ibkrChannel;
      if (declared !== 'TWS' && declared !== 'GATEWAY') {
        res.status(400).json({ success: false, error: { code: 'IBKR_CHANNEL_REQUIRED', message: 'Indique el canal de IBKR (TWS o GATEWAY).' } });
        return null;
      }
      ibkrChannel = declared;
    }
    if (needsConfirmation && !verifyConfirmationToken(req.body?.confirmationToken, intent, email, strict.signingKey!)) {
      res.status(409).json({ success: false, error: { code: 'CONFIRMATION_REQUIRED', message: 'Confirme la orden (vista previa) antes de transmitir; el token falta, caducó o no corresponde a esta orden.' } });
      return null;
    }
    return {
      apiKey: resolved.credentials.apiKey,
      secretKey: resolved.credentials.secretKey,
      paper: true,
      ...(resolved.accountNumber ? { accountNumber: resolved.accountNumber } : {}),
      ...(ibkrChannel ? { ibkrChannel } : {}),
    };
  }

  /** Sin valores de respaldo ficticios (H-08): solo credenciales explícitas; si faltan, no hay envío. */
  private resolveCredentials(req: Request): { apiKey: string; secretKey: string; paper: true; accountNumber?: string; ibkrChannel?: 'TWS' | 'GATEWAY' } | null {
    const body = req.body?.credentials;
    const apiKey = body?.apiKey || (req.headers['x-broker-key'] as string | undefined);
    const secretKey = body?.secretKey || (req.headers['x-broker-secret'] as string | undefined);
    const accountNumber = body?.accountNumber || (req.headers['x-broker-account-number'] as string | undefined) || req.body?.accountNumber;
    const ibkrChannel = req.body?.ibkrChannel || body?.ibkrChannel;
    if (!apiKey || !secretKey) return null;
    return {
      apiKey,
      secretKey,
      paper: true,
      ...(accountNumber ? { accountNumber } : {}),
      ...(ibkrChannel ? { ibkrChannel } : {}),
    };
  }

  createIntent = async (req: Request, res: Response, next: NextFunction): Promise<void> => {
    try {
      const raw = req.body || {};

      // [BRK-06] (D1): broker, estrategia, símbolo, acción y cantidad son explícitos; nada se completa por omisión.
      // Solo se normalizan alias y mayúsculas; un campo ausente queda undefined y lo rechaza el esquema con su ruta.
      const present = (v: unknown) => v !== undefined && v !== null && String(v).trim() !== '';
      let brokerStr: string | undefined = present(raw.broker) ? String(raw.broker).toUpperCase() : undefined;
      if (brokerStr?.includes('ALPACA')) brokerStr = 'ALPACA';
      else if (brokerStr?.includes('WEBULL')) brokerStr = 'WEBULL';
      else if (brokerStr?.includes('IBKR')) brokerStr = 'IBKR';
      const symbolRaw = present(raw.symbol) ? raw.symbol : raw.underlyingSymbol;
      const quantityRaw = present(raw.contractsCount) ? raw.contractsCount : raw.quantity;
      const strikeRaw = raw.strikeCents ?? raw.strikePriceCents ?? (raw.strikePriceUSD != null ? Math.round(Number(raw.strikePriceUSD) * 100) : undefined);

      // Sin cuenta sustituta (H-25): un accountId ausente o inválido lo rechaza la validación del esquema.
      const accountId = raw.accountId || raw.accountReference;

      const normalized = {
        clientOrderId: raw.clientOrderId || raw.clientIntentId || `ord-${Date.now()}-${Math.random().toString(36).substring(2, 7)}`,
        accountId,
        broker: brokerStr,
        strategyType: present(raw.strategyType) ? raw.strategyType : undefined,
        symbol: present(symbolRaw) ? String(symbolRaw).toUpperCase().trim() : undefined,
        optionSymbol: String(raw.optionSymbol || raw.occSymbol || '').trim().toUpperCase(),
        orderAction: present(raw.orderAction) ? raw.orderAction : present(raw.side) ? raw.side : undefined,
        contractsCount: present(quantityRaw) ? Number(quantityRaw) : undefined,
        ...(strikeRaw !== undefined && strikeRaw !== null ? { strikeCents: Number(strikeRaw) } : {}),
        limitPriceCents: raw.limitPriceCents != null ? Number(raw.limitPriceCents) : raw.limitPriceUSD != null ? Math.round(Number(raw.limitPriceUSD) * 100) : null,
        orderType: raw.orderType || 'LIMIT',
      };

      const parsed = CreateOrderIntentInputSchema.safeParse(normalized);
      if (!parsed.success) {
        res.status(400).json({
          success: false,
          error: {
            code: 'VALIDATION_ERROR',
            message: 'Parámetros de orden inválidos',
            details: parsed.error.issues,
          },
        });
        return;
      }

      let ownerRef: string = (req as any).context?.ownerRef ?? 'default-user';
      if (this.strict) {
        const email = await this.strictOwner(req, res, parsed.data.accountId);
        if (!email) return; // ya respondió: 401 sin sesión, 404 con cuenta ajena; no se guarda nada
        ownerRef = email;
      }
      const result = await this.service.createIntent(parsed.data, ownerRef);

      // Crear una intención nunca transmite (H-09, D3): la transmisión es un paso explícito y separado.
      res.status(result.isExisting ? 200 : 201).json({
        success: true,
        data: result.intent,
      });
    } catch (err) {
      if (err instanceof ClientOrderIdConflictError) {
        res.status(409).json({
          success: false,
          error: {
            code: 'CLIENT_ORDER_ID_REUSED',
            message: err.message,
          },
        });
        return;
      }
      if (err instanceof InsufficientFundsError) {
        res.status(422).json({
          success: false,
          error: {
            code: 'INSUFFICIENT_FUNDS',
            message: err.message,
            deficitCents: err.deficitCents,
            requiredCollateralCents: err.requiredCollateralCents,
            availableFreeCashCents: err.availableFreeCashCents,
          },
        });
        return;
      }
      if (err instanceof AccountNotFoundError) {
        res.status(404).json({
          success: false,
          error: {
            code: 'ACCOUNT_NOT_FOUND',
            message: err.message,
          },
        });
        return;
      }
      // [BRK-05], [BRK-06] (D1): contrato inválido, vencido o sin precio límite. No se crea la intención.
      if (err instanceof OptionIntentRuleError) {
        res.status(400).json({ success: false, error: { code: err.code, message: err.message } });
        return;
      }
      next(err);
    }
  };

  getIntent = async (req: Request, res: Response, next: NextFunction): Promise<void> => {
    try {
      const param = req.params.clientOrderId;
      const clientOrderId = Array.isArray(param) ? param[0] : param;
      if (!clientOrderId) {
        res.status(400).json({
          success: false,
          error: { code: 'INVALID_CLIENT_ORDER_ID', message: 'clientOrderId requerido' },
        });
        return;
      }

      const reader = this.strict ? await this.strictOwner(req, res, undefined) : undefined;
      if (this.strict && !reader) return;
      const intent = await this.service.getIntentByClientId(clientOrderId);
      if (!intent || (reader && !this.isOwnIntent(intent, reader))) {
        res.status(404).json({
          success: false,
          error: { code: 'ORDER_NOT_FOUND', message: `Orden con clientOrderId '${clientOrderId}' no encontrada` },
        });
        return;
      }

      res.status(200).json({
        success: true,
        data: intent,
      });
    } catch (err) {
      next(err);
    }
  };

  getIntentById = async (req: Request, res: Response, next: NextFunction): Promise<void> => {
    try {
      const param = req.params.intentId;
      const intentId = Array.isArray(param) ? param[0] : param;
      if (!intentId) {
        res.status(400).json({
          success: false,
          error: { code: 'INVALID_INTENT_ID', message: 'intentId requerido' },
        });
        return;
      }

      const reader = this.strict ? await this.strictOwner(req, res, undefined) : undefined;
      if (this.strict && !reader) return;
      const intent = await this.service.getIntentById(intentId);
      if (!intent || (reader && !this.isOwnIntent(intent, reader))) {
        res.status(404).json({
          success: false,
          error: { code: 'ORDER_NOT_FOUND', message: `Orden con id '${intentId}' no encontrada` },
        });
        return;
      }

      res.status(200).json({
        success: true,
        data: intent,
      });
    } catch (err) {
      next(err);
    }
  };

  listIntents = async (req: Request, res: Response, next: NextFunction): Promise<void> => {
    try {
      const rawAccountId = req.query.accountId;
      if (rawAccountId !== undefined && typeof rawAccountId !== 'string') { res.status(400).json({ success: false, error: { code: 'INVALID_ACCOUNT_ID', message: 'accountId debe ser una cadena' } }); return; }
      const accountId = rawAccountId;
      if (this.strict) {
        // Estricto: solo las órdenes del dueño, leídas de la memoria del proceso y del almacén seleccionado en la sesión
        // (Supabase o MongoDB, nunca del otro), filtradas por `ownerRef` = email del token.
        if (!accountId) { res.status(400).json({ success: false, error: { code: 'ACCOUNT_REQUIRED', message: 'accountId requerido' } }); return; }
        const email = await this.strictOwner(req, res, accountId);
        if (!email) return;
        const datastore = this.session(req, res)?.datastore;
        if (!datastore) return;
        let persistence: 'OK' | 'UNAVAILABLE' = 'OK';
        let rows: unknown[];
        if (this.service.listCombinedIntentsScoped) {
          const r = await this.service.listCombinedIntentsScoped(accountId, { ownerRef: email, datastore });
          rows = r.items; persistence = r.persistence;
        } else {
          rows = await this.service.listIntents(accountId);
        }
        const own = (rows as Array<{ ownerRef?: string | null }>).filter((i) => this.isOwnIntent(i, email));
        // `persistence: 'UNAVAILABLE'` avisa de que el almacén no respondió y la lista solo trae lo que hay en memoria.
        res.status(200).json({ success: true, data: own, ...(persistence === 'UNAVAILABLE' ? { persistence } : {}) });
        return;
      }
      const combined = this.service.listCombinedIntents ? await this.service.listCombinedIntents(accountId) : await this.service.listIntents(accountId ?? '');

      res.status(200).json({
        success: true,
        data: combined,
      });
    } catch (err) {
      next(err);
    }
  };

  submitOrder = async (req: Request, res: Response, next: NextFunction): Promise<void> => {
    try {
      if (!this.executionService) {
        res.status(501).json({
          success: false,
          error: { code: 'NOT_IMPLEMENTED', message: 'OrderExecutionService no disponible' },
        });
        return;
      }

      const param = req.params.intentId;
      const intentId = Array.isArray(param) ? param[0] : param;
      if (!intentId) {
        res.status(400).json({
          success: false,
          error: { code: 'INVALID_INTENT_ID', message: 'intentId requerido' },
        });
        return;
      }

      if (this.optionsPolicy.scopedToAlpacaPaperOptions && !this.strict) { res.status(403).json({ success: false, error: { code: 'TRANSMISSION_DISABLED', message: 'Transmisión de órdenes deshabilitada (compuerta P-1).' } }); return; }
      const session = this.strict ? this.session(req, res) : null;
      const credentials = this.strict
        ? await this.authorizeForBroker(req, res, intentId, true)
        : this.resolveCredentials(req);
      if (this.strict && !credentials) return; // authorizeForBroker ya respondió
      if (!credentials) {
        res.status(503).json({
          success: false,
          error: { code: 'CONFIGURATION_INCOMPLETE', message: 'Credenciales del broker no configuradas' },
        });
        return;
      }

      // D1 · [BRK-11]: transmitir una CC/CSP exige un broker de la lista de habilitación (vacía en producción), sin
      // llamar al broker. [BRK-07/08/10]: el preflight de solo lectura se repite con lecturas frescas antes de enviar.
      const pending = await this.service.getIntentById(intentId);
      if (pending && OptionsOrderPreflight.applies(pending)) {
        const enabled = this.optionsPolicy.enabledBrokers ?? OPTIONS_ENABLED_BROKERS;
        if (!enabled.has(pending.broker)) {
          res.status(403).json({ success: false, error: { code: 'BROKER_NOT_ENABLED_FOR_OPTIONS',
            message: `La transmisión de CC/CSP en ${pending.broker} no está habilitada: falta la verificación PAPER real autorizada (D2).` } });
          return;
        }
        const preflight = await this.optionsPreflight(pending, credentials);
        if (preflight && !preflight.passed) {
          res.status(422).json({ success: false, error: { code: preflight.code, message: preflight.message }, data: { preflight } });
          return;
        }
      }

      const result = session?.datastore
        ? await this.executionService.submitOrder(intentId, credentials, { datastore: session.datastore })
        : await this.executionService.submitOrder(intentId, credentials);
      res.status(200).json({
        success: true,
        data: result,
      });
    } catch (err) {
      if (err instanceof OrderIntentNotFoundError) {
        res.status(404).json({
          success: false,
          error: { code: 'ORDER_NOT_FOUND', message: err.message },
        });
        return;
      }
      if (err instanceof AccountLockedUnknownOrderError) {
        res.status(423).json({
          success: false,
          error: { code: 'ACCOUNT_LOCKED_UNKNOWN_ORDER', message: err.message },
        });
        return;
      }
      if (err instanceof InvalidOrderStateTransitionError) {
        res.status(400).json({
          success: false,
          error: { code: 'INVALID_ORDER_STATE', message: err.message },
        });
        return;
      }
      if (err instanceof BrokerAdapterNotFoundError) {
        res.status(400).json({
          success: false,
          error: { code: 'BROKER_NOT_SUPPORTED', message: err.message },
        });
        return;
      }
      next(err);
    }
  };

  reconcileOrder = async (req: Request, res: Response, next: NextFunction): Promise<void> => {
    try {
      if (!this.executionService) {
        res.status(501).json({
          success: false,
          error: { code: 'NOT_IMPLEMENTED', message: 'OrderExecutionService no disponible' },
        });
        return;
      }

      const param = req.params.intentId;
      const intentId = Array.isArray(param) ? param[0] : param;
      if (!intentId) {
        res.status(400).json({
          success: false,
          error: { code: 'INVALID_INTENT_ID', message: 'intentId requerido' },
        });
        return;
      }

      const credentials = this.strict
        ? await this.authorizeForBroker(req, res, intentId, false)
        : this.resolveCredentials(req);
      if (this.strict && !credentials) return; // authorizeForBroker ya respondió
      if (!credentials) {
        res.status(503).json({
          success: false,
          error: { code: 'CONFIGURATION_INCOMPLETE', message: 'Credenciales del broker no configuradas' },
        });
        return;
      }

      const result = await this.executionService.reconcileOrder(intentId, credentials);
      res.status(200).json({
        success: true,
        data: result,
      });
    } catch (err) {
      if (err instanceof OrderIntentNotFoundError) {
        res.status(404).json({
          success: false,
          error: { code: 'ORDER_NOT_FOUND', message: err.message },
        });
        return;
      }
      if (err instanceof BrokerAdapterNotFoundError) {
        res.status(400).json({
          success: false,
          error: { code: 'BROKER_NOT_SUPPORTED', message: err.message },
        });
        return;
      }
      next(err);
    }
  };

  /** Cancelación explícita del dueño (D0-06): autenticada, con las credenciales de su cuenta y sin confirmación previa. */
  cancelOrder = async (req: Request, res: Response, next: NextFunction): Promise<void> => {
    try {
      if (!this.executionService) { res.status(501).json({ success: false, error: { code: 'NOT_IMPLEMENTED', message: 'OrderExecutionService no disponible' } }); return; }
      const intentId = String(req.params.intentId ?? '');
      if (!intentId) { res.status(400).json({ success: false, error: { code: 'INVALID_INTENT_ID', message: 'intentId requerido' } }); return; }
      const credentials = this.strict ? await this.authorizeForBroker(req, res, intentId, false) : this.resolveCredentials(req);
      if (this.strict && !credentials) return; // authorizeForBroker ya respondió
      if (!credentials) { res.status(503).json({ success: false, error: { code: 'CONFIGURATION_INCOMPLETE', message: 'Credenciales del broker no configuradas' } }); return; }
      res.status(200).json({ success: true, data: await this.executionService.cancelOrder(intentId, credentials) });
    } catch (err) {
      if (err instanceof OrderIntentNotFoundError) { res.status(404).json({ success: false, error: { code: 'ORDER_NOT_FOUND', message: err.message } }); return; }
      if (err instanceof InvalidOrderStateTransitionError) { res.status(409).json({ success: false, error: { code: 'INVALID_ORDER_STATE', message: err.message } }); return; }
      if (err instanceof BrokerAdapterNotFoundError) { res.status(400).json({ success: false, error: { code: 'BROKER_NOT_SUPPORTED', message: err.message } }); return; }
      next(err);
    }
  };
}
