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

export class OrderIntentController {
  constructor(
    private readonly service: OrderIntentCore & { listCombinedIntents?: (accountId?: string) => Promise<unknown[]> },
    private readonly executionService?: OrderExecutionService,
    _runtimeSettings: RuntimeSettings = EMPTY_RUNTIME_SETTINGS,
    private readonly strict?: StrictAccess
  ) {}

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
      const token = issueConfirmationToken(intent, email, this.strict.signingKey!);
      res.status(200).json({ success: true, data: { confirmationToken: token, expiresInSeconds: 300, summary: {
        broker: intent.broker, accountId: intent.accountId, optionSymbol: intent.optionSymbol, orderAction: intent.orderAction,
        contractsCount: intent.contractsCount, limitPriceCents: intent.limitPriceCents, requiredCollateralCents: intent.requiredCollateralCents,
      } } });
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

      // Normalize broker
      let brokerStr: string = String(raw.broker || 'ALPACA').toUpperCase();
      if (brokerStr.includes('ALPACA')) brokerStr = 'ALPACA';
      else if (brokerStr.includes('WEBULL')) brokerStr = 'WEBULL';
      else if (brokerStr.includes('IBKR')) brokerStr = 'IBKR';

      // Sin cuenta sustituta (H-25): un accountId ausente o inválido lo rechaza la validación del esquema.
      const accountId = raw.accountId || raw.accountReference;

      const normalized = {
        clientOrderId: raw.clientOrderId || raw.clientIntentId || `ord-${Date.now()}-${Math.random().toString(36).substring(2, 7)}`,
        accountId,
        broker: brokerStr,
        strategyType: raw.strategyType || 'CASH_SECURED_PUT',
        symbol: String(raw.symbol || raw.underlyingSymbol || 'AAPL').toUpperCase().trim(),
        optionSymbol: String(raw.optionSymbol || raw.occSymbol || '').trim(),
        orderAction: raw.orderAction || raw.side || 'SELL_TO_OPEN',
        contractsCount: Number(raw.contractsCount || raw.quantity || 1),
        strikeCents: Number(raw.strikeCents ?? raw.strikePriceCents ?? Math.round((Number(raw.strikePriceUSD) || 0) * 100)),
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
      const accountId = req.query.accountId as string | undefined;
      if (this.strict) {
        // Estricto: solo las órdenes del dueño de la cuenta. La lectura persistida por almacén (K1, frente C) aún
        // no filtra por dueño, así que no se mezcla aquí: se prefiere no listar antes que filtrar mal.
        if (!accountId) { res.status(400).json({ success: false, error: { code: 'ACCOUNT_REQUIRED', message: 'accountId requerido' } }); return; }
        const email = await this.strictOwner(req, res, accountId);
        if (!email) return;
        const own = (await this.service.listIntents(accountId)).filter((i) => this.isOwnIntent(i, email));
        res.status(200).json({ success: true, data: own });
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
