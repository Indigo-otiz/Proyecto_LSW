import {RuntimeSettings,EMPTY_RUNTIME_SETTINGS} from '../../../config/runtimeSettings.js';
import type {
  BrokerAdapterPort,
  BrokerCredentials,
  BrokerAccountSnapshot,
  BrokerPreflightResult,
  BrokerOrderSubmissionResult,
  BrokerOrderStatusResult,
  BrokerOrderIntent,
  BrokerPosition,
  BrokerListedOrder,
  BrokerReadPort,
} from '@sixseven/contracts';
import { decimalStringToCents, parseOccSymbol } from '@sixseven/contracts';
import { classifySubmission } from '../transmissionPolicy.js';
import { PythonIbkrReadTransport, type IbkrTransport } from './trading/pythonWorkerTransport.js';

export interface IbkrTwsBrokerAdapterOptions {
  runtimeSettings?: RuntimeSettings;
  transport?: IbkrTransport | undefined;
  defaultHost?: string | undefined;
  defaultPort?: number | undefined;
  defaultClientId?: number | undefined;
}

export class TwsConfigError extends Error {
  readonly code = 'CONFIGURATION_INCOMPLETE';
}

export class IbkrTwsBrokerAdapter implements BrokerAdapterPort, BrokerReadPort {
  private readonly runtimeSettings: RuntimeSettings;
  readonly brokerId = 'IBKR' as const;
  private readonly injectedTransport?: IbkrTransport | undefined;
  private readonly defaultHost: string;
  private readonly defaultPort: number;
  private readonly defaultClientId: number;

  constructor(options: IbkrTwsBrokerAdapterOptions = {}) {
    this.runtimeSettings = options.runtimeSettings ?? EMPTY_RUNTIME_SETTINGS;
    this.injectedTransport = options.transport;
    this.defaultHost = options.defaultHost ?? this.runtimeSettings.get('IBKR_TWS_HOST') ?? '127.0.0.1';
    this.defaultPort = options.defaultPort ?? parseInt(this.runtimeSettings.get('IBKR_TWS_PORT') ?? '7497', 10);
    this.defaultClientId = options.defaultClientId ?? parseInt(this.runtimeSettings.get('IBKR_CLIENT_ID') ?? '1', 10);
  }

  /** Sin cuenta por defecto (H-06/H-20): debe venir de la cuenta registrada o de la configuración (o 'AUTO' explícito para detección). */
  private resolveAccountId(credentials: BrokerCredentials): string {
    // El formulario de Conexiones guarda en `apiKey` el host (p. ej. 127.0.0.1:7497), no la cuenta: solo se usa `apiKey` si
    // tiene forma de cuenta PAPER (DU…) o 'AUTO'. Sin cuenta explícita ni configuración no hay cuenta por defecto (H-06/H-20); la
    // cuenta vinculada llega en `accountNumber` y la configuración solo aplica sin ella.
    const accountLike = (v: unknown): v is string => typeof v === 'string' && /^(DU[A-Z0-9_]+|AUTO)$/i.test(v.trim());
    const explicit = (credentials as any).accountNumber;
    const id = accountLike(explicit) ? explicit.trim().toUpperCase()
      : accountLike(credentials.apiKey) ? credentials.apiKey.trim().toUpperCase()
        : this.runtimeSettings.get('IBKR_PAPER_ACCOUNT_ID');
    if (!id) throw new TwsConfigError('Cuenta IBKR PAPER no configurada');
    return id;
  }

  private resolveTransport(credentials: BrokerCredentials): IbkrTransport {
    if (this.injectedTransport) {
      return this.injectedTransport;
    }
    const host = credentials.baseUrl?.split(':')[0] || this.defaultHost;
    const port = credentials.baseUrl?.includes(':')
      ? parseInt(credentials.baseUrl.split(':')[1] || String(this.defaultPort), 10)
      : this.defaultPort;
    const accountId = this.resolveAccountId(credentials);

    return new PythonIbkrReadTransport({
      host,
      port,
      clientId: this.defaultClientId,
      accountId,
    });
  }

  /** Lectura cruda de SOLO LECTURA (account, positions, orders, contract) por el transporte Python/TWS. Sin escritura. */
  async readRaw(credentials: BrokerCredentials, action: 'account' | 'positions' | 'orders' | 'contract', params?: Readonly<Record<string, string>>): Promise<unknown> {
    return this.resolveTransport(credentials).read(action, params);
  }

  async getAccount(credentials: BrokerCredentials): Promise<BrokerAccountSnapshot> {
    const accountId = this.resolveAccountId(credentials);
    const transport = this.resolveTransport(credentials);
    const raw = (await transport.read('account', undefined)) as any;

    // Sin valores por defecto (H-06/H-23): un saldo ausente no se sustituye por cero ni por un monto.
    const cash = raw?.TotalCashValue; // Net liquidation includes positions and is not available cash.
    if (cash == null || raw?.BuyingPower == null) {
      throw new Error('IBKR TWS getAccount: respuesta incompleta, la cuenta no se considera verificada');
    }
    const level = parseInt(String(raw.optionsLevel ?? ''), 10);

    return {
      accountId: raw.accountId || accountId,
      accountNumber: raw.accountId || accountId,
      status: 'ACTIVE', // inferido: el worker devolvió valores de la cuenta
      currency: raw.currency || 'USD',
      cashCents: decimalStringToCents(String(cash)),
      buyingPowerCents: decimalStringToCents(String(raw.BuyingPower)),
      // El worker no informa el nivel de opciones; 0 = no informado (ya no se fabrica un 4).
      optionsTradingLevel: Number.isSafeInteger(level) && level >= 0 ? level : 0,
      tradingBlocked: false,
      transfersBlocked: false,
    };
  }

  async preflightOrder(
    intent: BrokerOrderIntent,
    credentials: BrokerCredentials
  ): Promise<BrokerPreflightResult> {
    try {
      const snapshot = await this.getAccount(credentials);

      if (snapshot.tradingBlocked || snapshot.status !== 'ACTIVE') {
        return {
          passed: false,
          reasonCode: 'ACCOUNT_BLOCKED',
          details: `La cuenta TWS de IBKR se encuentra bloqueada (status: ${snapshot.status})`,
          accountSnapshot: snapshot,
        };
      }

      if (intent.strategyType === 'CASH_SECURED_PUT' && intent.orderAction === 'SELL_TO_OPEN') {
        if (snapshot.buyingPowerCents < intent.requiredCollateralCents) {
          return {
            passed: false,
            reasonCode: 'INSUFFICIENT_BUYING_POWER',
            details: `Poder de compra TWS insuficiente ($${(snapshot.buyingPowerCents / 100).toFixed(2)}) para colateral de CSP ($${(intent.requiredCollateralCents / 100).toFixed(2)})`,
            accountSnapshot: snapshot,
          };
        }
      }

      if (
        (intent.strategyType === 'SPOT_STOCK' && intent.orderAction === 'BUY') ||
        (!intent.optionSymbol && intent.orderAction === 'BUY')
      ) {
        if (snapshot.buyingPowerCents < intent.requiredCollateralCents) {
          return {
            passed: false,
            reasonCode: 'INSUFFICIENT_BUYING_POWER',
            details: `Poder de compra TWS insuficiente ($${(snapshot.buyingPowerCents / 100).toFixed(2)}) para compra de acciones ($${(intent.requiredCollateralCents / 100).toFixed(2)})`,
            accountSnapshot: snapshot,
          };
        }
      }

      return {
        passed: true,
        provenance: 'BROKER_RESPONSE' as const, // el snapshot se leyó del broker (1.6)
        accountSnapshot: snapshot,
      };
    } catch (err: any) {
      return {
        passed: false,
        reasonCode: 'PREFLIGHT_ERROR',
        details: err?.message ?? 'Error durante el preflight en TWS IBKR',
      };
    }
  }

  async submitOrder(
    intent: BrokerOrderIntent,
    credentials: BrokerCredentials
  ): Promise<BrokerOrderSubmissionResult> {
    const notSent = (reasonCode: string, errorMessage: string): BrokerOrderSubmissionResult => ({
      clientOrderId: intent.clientOrderId,
      status: 'REJECTED',
      reasonCode,
      errorMessage,
      provenance: 'LOCAL',
    });

    if (intent.limitPriceCents === null || intent.limitPriceCents === undefined) {
      return notSent('NOT_SENT_INVALID', 'Precio límite requerido; no se asume un precio por defecto');
    }

    const isSpotStock =
      intent.strategyType === 'SPOT_STOCK' ||
      (!intent.optionSymbol && (intent.orderAction === 'BUY' || intent.orderAction === 'SELL'));

    let orderParams: Record<string, string>;

    if (isSpotStock) {
      const symbol = (intent.symbol || '').toUpperCase().trim();
      if (!symbol || !/^[A-Z]{1,6}(?:\.[A-Z]{1,2})?$/.test(symbol)) {
        return notSent('NOT_SENT_INVALID', `Símbolo de acción inválido: ${intent.symbol}`);
      }
      if (!intent.contractsCount || intent.contractsCount <= 0) {
        return notSent('NOT_SENT_INVALID', `Cantidad de acciones inválida: ${intent.contractsCount}`);
      }
      orderParams = {
        instrument: 'EQUITY',
        symbol,
        quantity: String(intent.contractsCount),
        limitPrice: (intent.limitPriceCents / 100).toFixed(2),
        side: intent.orderAction?.startsWith('SELL') ? 'SELL' : 'BUY',
      };
    } else {
      const parsed = parseOccSymbol(intent.optionSymbol);
      if (!parsed) return notSent('NOT_SENT_INVALID', `Símbolo de opción OCC inválido: ${intent.optionSymbol}`);
      orderParams = {
        instrument: 'OPTION',
        symbol: parsed.underlyingSymbol,
        expiry: parsed.expirationDate.replace(/-/g, ''),
        strike: String(parsed.strikePrice),
        right: parsed.optionType === 'CALL' ? 'C' : 'P',
        quantity: String(intent.contractsCount),
        limitPrice: (intent.limitPriceCents / 100).toFixed(2),
        ...(intent.orderAction?.startsWith('BUY') ? { side: 'BUY' } : {}),
      };
    }

    let transport: IbkrTransport;
    try {
      transport = this.resolveTransport(credentials);
    } catch (err: any) {
      return notSent('NOT_SENT_CONFIG', err.message);
    }

    try {
      const raw = (await transport.read('placeOrder', orderParams)) as any;
      // ACCEPTED solo con identificador real del broker; sin él, resultado incierto (jamás se fabrica uno).
      return classifySubmission({
        clientOrderId: intent.clientOrderId,
        httpStatus: 200,
        body: { id: raw?.permId || raw?.orderId, status: raw?.status },
      });
    } catch (err) {
      // El worker pudo haber transmitido antes de fallar: UNKNOWN, sin reenvío (D2).
      return classifySubmission({ clientOrderId: intent.clientOrderId, error: err });
    }
  }

  async getOrderStatus(
    clientOrderId: string,
    credentials: BrokerCredentials,
    brokerOrderId?: string | null
  ): Promise<BrokerOrderStatusResult> {
    try {
      const transport = this.resolveTransport(credentials);
      const orders = (await transport.read('orders', undefined)) as any;
      // La orden se identifica por su identificador REAL del broker (permId/orderId); el clientOrderId de SIXSEVEN
      // nunca coincide con el de TWS (H-06). Sin identificador no se adivina: la consulta queda sin resultado.
      const wanted = brokerOrderId ?? null;
      const found = wanted && Array.isArray(orders?.items)
        ? orders.items.find((o: any) => String(o.permId) === wanted || String(o.orderId) === wanted)
        : null;

      if (!found) {
        return { clientOrderId, status: 'UNKNOWN', provenance: 'BROKER_RESPONSE', filledQuantity: 0, errorMessage: wanted ? 'Orden no encontrada en TWS por su identificador' : 'Sin identificador del broker para consultar la orden' };
      }

      const filled = Number.isSafeInteger(Number(found.filled)) && Number(found.filled) >= 0 ? Number(found.filled) : 0;
      const total = Number(found.totalQuantity ?? found.quantity ?? NaN);
      const avg = found.avgFillPrice ?? found.avgPrice;
      const avgCents = avg != null && avg !== '' && Number.isFinite(Number(avg)) && Number(avg) > 0 ? Math.round(Number(avg) * 100) : null;
      const raw = String(found.status ?? '');
      // Solo estados reconocidos; cualquier otro (p. ej. `Inactive`) es incierto y NUNCA se trata como aceptado.
      let status: BrokerOrderStatusResult['status'];
      if (raw === 'Filled') status = 'FILLED';
      else if (raw === 'Cancelled' || raw === 'ApiCancelled') status = 'CANCELLED';
      else if (['Submitted', 'PreSubmitted', 'PendingSubmit', 'PendingCancel'].includes(raw)) {
        status = filled > 0 && Number.isFinite(total) && filled < total ? 'PARTIALLY_FILLED' : 'ACCEPTED';
      } else status = 'UNKNOWN';

      return {
        clientOrderId,
        brokerOrderId: String(found.permId || found.orderId),
        status,
        provenance: 'BROKER_RESPONSE',
        filledQuantity: filled,
        ...(avgCents !== null ? { filledAvgPriceCents: avgCents } : {}),
        rawStatus: raw,
      };
    } catch (err: any) {
      return {
        clientOrderId,
        status: 'UNKNOWN',
        filledQuantity: 0,
        errorMessage: err?.message,
      };
    }
  }

  async cancelOrder(
    brokerOrderId: string,
    credentials: BrokerCredentials
  ): Promise<boolean> {
    try {
      const transport = this.resolveTransport(credentials);
      const raw = (await transport.read('cancelOrder', { id: brokerOrderId })) as any;
      return Boolean(raw?.status === 'Cancelled' || raw?.permId || raw?.orderId);
    } catch {
      return false;
    }
  }

  /** Posiciones de acciones del subyacente para validación de Covered Calls y ventas spot vía TWS. */
  async getPositions(credentials: BrokerCredentials): Promise<{ provenance: 'BROKER_RESPONSE'; positions: BrokerPosition[] }> {
    const transport = this.resolveTransport(credentials);
    const raw = (await transport.read('positions', undefined)) as any;
    const list = Array.isArray(raw) ? raw : Array.isArray(raw?.items) ? raw.items : [];
    const positions: BrokerPosition[] = [];
    for (const item of list) {
      // Exigir explícitamente STK (acciones físicas); descartar vacío, ausente o contratos de opciones
      const secType = String(item.secType || '').toUpperCase();
      if (secType !== 'STK') {
        continue;
      }
      const sym = item.symbol;
      const qty = Number(item.position ?? 0);
      if (typeof sym === 'string' && sym && Number.isFinite(qty) && qty > 0) {
        positions.push({ symbol: sym.toUpperCase(), quantity: Math.floor(qty) });
      }
    }
    return { provenance: 'BROKER_RESPONSE', positions };
  }

  async listOrders(credentials: BrokerCredentials): Promise<{ provenance: 'BROKER_RESPONSE'; orders: BrokerListedOrder[] }> {
    const transport = this.resolveTransport(credentials);
    const raw = (await transport.read('orders', undefined)) as any;
    const list = Array.isArray(raw) ? raw : Array.isArray(raw?.items) ? raw.items : [];
    const orders: BrokerListedOrder[] = [];
    for (const item of list) {
      if (item.orderId || item.permId) {
        orders.push({
          brokerOrderId: String(item.orderId || item.permId),
          symbol: item.symbol,
          status: String(item.status || 'UNKNOWN'),
          filledQuantity: Number(item.filled ?? item.filledQuantity ?? 0),
        });
      }
    }
    return { provenance: 'BROKER_RESPONSE', orders };
  }
}
