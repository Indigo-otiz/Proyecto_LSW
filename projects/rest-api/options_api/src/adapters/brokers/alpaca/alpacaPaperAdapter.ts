import type {
  BrokerAdapterPort,
  BrokerCredentials,
  BrokerAccountSnapshot,
  BrokerPreflightResult,
  BrokerOrderSubmissionResult,
  BrokerOrderStatusResult,
  BrokerOrderIntent,
  BrokerListedOrder,
  BrokerPosition,
  BrokerReadPort,
} from '@sixseven/contracts';
import { decimalStringToCents } from '@sixseven/contracts';
import { assertPaperDestination, readJson, classifySubmission, type DestinationOptions } from '../transmissionPolicy.js';

export type FetchFunction = typeof fetch;

export interface AlpacaPaperAdapterOptions {
  fetchFn?: FetchFunction;
  defaultBaseUrl?: string;
  destination?: DestinationOptions;
}

/** Lectura inválida o no confiable: quien llama la trata como «sin lectura» (nunca como cero acciones). */
export class AlpacaReadError extends Error {
  constructor(message: string) { super(message); this.name = 'AlpacaReadError'; }
}

export class AlpacaPaperBrokerAdapter implements BrokerAdapterPort, BrokerReadPort {
  readonly brokerId = 'ALPACA' as const;
  private readonly fetchFn: FetchFunction;
  private readonly defaultBaseUrl: string;
  private readonly destination: DestinationOptions;

  constructor(options: AlpacaPaperAdapterOptions = {}) {
    this.fetchFn = options.fetchFn ?? fetch;
    this.defaultBaseUrl = options.defaultBaseUrl ?? 'https://paper-api.alpaca.markets';
    this.destination = options.destination ?? {};
    assertPaperDestination('ALPACA', this.defaultBaseUrl, this.destination);
  }

  private getHeaders(credentials: BrokerCredentials): Record<string, string> {
    return {
      'APCA-API-KEY-ID': credentials.apiKey,
      'APCA-API-SECRET-KEY': credentials.secretKey,
      'Content-Type': 'application/json',
      Accept: 'application/json',
    };
  }

  /** Destino acotado por lista PAPER (H-11): `credentials.baseUrl` solo se acepta si su host está permitido. */
  private resolveBaseUrl(credentials: BrokerCredentials): string {
    const url = credentials.baseUrl || this.defaultBaseUrl;
    assertPaperDestination('ALPACA', url, this.destination);
    return url;
  }

  /** Fixed PAPER GET allowlist for analytical evidence; never an order preflight. */
  async readAnalysisResource(credentials: BrokerCredentials, resource: 'account' | 'positions' | 'orders?status=open&limit=500&nested=true' | 'clock'): Promise<Response> {
    if (!['account', 'positions', 'orders?status=open&limit=500&nested=true', 'clock'].includes(resource)) throw new Error('ANALYSIS_RESOURCE_NOT_ALLOWED');
    return this.fetchFn('https://paper-api.alpaca.markets/v2/' + resource, {
      method: 'GET', redirect: 'error', signal: AbortSignal.timeout(15_000), headers: this.getHeaders(credentials),
    });
  }

  /**
   * [BRK-10] (v2-ordenes-paper-desde-modos, D1): consulta de solo lectura de UN contrato de opción en el API PAPER
   * (`GET /v2/options/contracts/{símbolo}`), para comprobar en el preflight que existe, está activo y es negociable.
   * Host PAPER fijo y símbolo OCC validado: nunca escribe ni acepta otro recurso.
   */
  async readOptionContract(credentials: BrokerCredentials, occSymbol: string): Promise<Response> {
    if (!/^[A-Z]{1,6}\d{6}[CP]\d{8}$/.test(occSymbol)) throw new Error('OPTION_CONTRACT_SYMBOL_NOT_ALLOWED');
    return this.fetchFn('https://paper-api.alpaca.markets/v2/options/contracts/' + occSymbol, {
      method: 'GET', redirect: 'error', signal: AbortSignal.timeout(15_000), headers: this.getHeaders(credentials),
    });
  }

  async getAccount(credentials: BrokerCredentials): Promise<BrokerAccountSnapshot> {
    const url = `${this.resolveBaseUrl(credentials)}/v2/account`;
    const res = await this.fetchFn(url, {
      method: 'GET',
      headers: this.getHeaders(credentials),
    });

    if (!res.ok) {
      const errorText = await res.text().catch(() => '');
      throw new Error(`Alpaca getAccount error (${res.status}): ${errorText}`);
    }

    const data = (await res.json()) as any;
    if (!data.id || !data.account_number || data.cash == null || data.buying_power == null) {
      throw new Error('Alpaca getAccount: respuesta incompleta, la cuenta no se considera verificada');
    }
    const cashCents = decimalStringToCents(data.cash);
    const buyingPowerCents = decimalStringToCents(data.buying_power);
    const optionsLevel = parseInt(
      data.options_trading_level ?? data.options_approved_level ?? '0',
      10
    );

    return {
      accountId: data.id,
      accountNumber: data.account_number,
      status: data.status ?? 'UNKNOWN',
      currency: data.currency ?? 'USD',
      cashCents,
      buyingPowerCents,
      optionsTradingLevel: Number.isSafeInteger(optionsLevel) && optionsLevel >= 0 ? optionsLevel : 0,
      tradingBlocked: Boolean(data.trading_blocked || data.account_blocked),
      transfersBlocked: Boolean(data.transfers_blocked),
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
          details: `La cuenta de trading se encuentra inactiva o bloqueada (status: ${snapshot.status})`,
          accountSnapshot: snapshot,
        };
      }

      if (
        (intent.strategyType === 'CASH_SECURED_PUT' && intent.orderAction === 'SELL_TO_OPEN') ||
        (intent.strategyType === 'SPOT_STOCK' && intent.orderAction === 'BUY')
      ) {
        // Cash-Secured Put requiere aprobación de opciones nivel 2 o superior
        if (intent.strategyType === 'CASH_SECURED_PUT' && snapshot.optionsTradingLevel < 2) {
          return {
            passed: false,
            reasonCode: 'OPTIONS_LEVEL_INSUFFICIENT',
            details: `La estrategia CSP requiere nivel de opciones >= 2. Nivel actual de la cuenta: ${snapshot.optionsTradingLevel}`,
            accountSnapshot: snapshot,
          };
        }

        // Chequeo de poder de compra en el broker
        if (snapshot.buyingPowerCents < intent.requiredCollateralCents) {
          return {
            passed: false,
            reasonCode: 'INSUFFICIENT_BUYING_POWER',
            details: `Poder de compra en broker insuficiente ($${(
              snapshot.buyingPowerCents / 100
            ).toFixed(2)}) para colateral o costo ($${(
              intent.requiredCollateralCents / 100
            ).toFixed(2)})`,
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
        details: err?.message ?? 'Error desconocido durante el preflight en Alpaca',
      };
    }
  }

  async submitOrder(
    intent: BrokerOrderIntent,
    credentials: BrokerCredentials
  ): Promise<BrokerOrderSubmissionResult> {
    const url = `${this.resolveBaseUrl(credentials)}/v2/orders`;
    const isOption = /^[A-Z]{1,6}\d{6}[CP]\d{8}$/.test(intent.optionSymbol);
    const payload: Record<string, unknown> = {
      symbol: isOption ? intent.optionSymbol : intent.symbol,
      qty: String(intent.contractsCount),
      side: intent.orderAction.startsWith('SELL') ? 'sell' : 'buy',
      type: intent.orderType.toLowerCase(),
      time_in_force: 'day',
      client_order_id: intent.clientOrderId,
    };

    if (isOption) {
      payload.position_intent = intent.orderAction === 'SELL_TO_OPEN' ? 'sell_to_open' : 'buy_to_close';
    }

    if (intent.limitPriceCents !== null && intent.limitPriceCents !== undefined) {
      payload.limit_price = (intent.limitPriceCents / 100).toFixed(2);
    }

    // Extended hours en Alpaca: compatible en acciones (equity leg de Covered Call o spot) con orden LIMIT
    if (!isOption && intent.orderType === 'LIMIT') {
      payload.extended_hours = true;
    }

    let res: Response;
    try {
      res = await this.fetchFn(url, {
        method: 'POST',
        headers: this.getHeaders(credentials),
        body: JSON.stringify(payload),
      });
    } catch (err) {
      // Sin reintento del POST (D2): conexión rechazada = no enviada; el resto, UNKNOWN.
      return classifySubmission({ clientOrderId: intent.clientOrderId, error: err });
    }
    const body = await readJson(res);
    return classifySubmission({ clientOrderId: intent.clientOrderId, httpStatus: res.status, body });
  }

  async getOrderStatus(
    clientOrderId: string,
    credentials: BrokerCredentials
  ): Promise<BrokerOrderStatusResult> {
    const url = `${this.resolveBaseUrl(
      credentials
    )}/v2/orders:by_client_order_id?client_order_id=${encodeURIComponent(clientOrderId)}`;

    try {
      const res = await this.fetchFn(url, {
        method: 'GET',
        headers: this.getHeaders(credentials),
      });

      if (res.status === 404) {
        return {
          clientOrderId,
          status: 'UNKNOWN',
          filledQuantity: 0,
          errorMessage: 'Orden no encontrada en Alpaca por clientOrderId',
          rawStatus: '404',
        };
      }

      if (!res.ok) {
        return {
          clientOrderId,
          status: 'UNKNOWN',
          filledQuantity: 0,
          errorMessage: `Fallo al consultar orden en Alpaca (HTTP ${res.status})`,
          rawStatus: String(res.status),
        };
      }

      const data = (await res.json()) as any;
      const rawStatus = (data.status ?? '').toLowerCase();

      let mappedStatus: BrokerOrderStatusResult['status'] = 'PENDING';
      if (rawStatus === 'filled') {
        mappedStatus = 'FILLED';
      } else if (rawStatus === 'partially_filled') {
        mappedStatus = 'PARTIALLY_FILLED';
      } else if (rawStatus === 'new' || rawStatus === 'pending_new' || rawStatus === 'accepted') {
        mappedStatus = 'ACCEPTED';
      } else if (rawStatus === 'canceled' || rawStatus === 'expired' || rawStatus === 'replaced') {
        mappedStatus = 'CANCELLED';
      } else if (rawStatus === 'rejected') {
        mappedStatus = 'REJECTED';
      }

      const filledQuantity = parseInt(data.filled_qty ?? '0', 10);
      const filledAvgPriceCents = data.filled_avg_price
        ? decimalStringToCents(data.filled_avg_price)
        : null;

      return {
        clientOrderId,
        brokerOrderId: data.id ?? null,
        status: mappedStatus,
        provenance: 'BROKER_RESPONSE',
        filledQuantity: Number.isSafeInteger(filledQuantity) && filledQuantity >= 0 ? filledQuantity : 0,
        filledAvgPriceCents,
        rawStatus: data.status,
      };
    } catch (err: any) {
      return {
        clientOrderId,
        status: 'UNKNOWN',
        filledQuantity: 0,
        errorMessage: err?.message ?? 'Error de red al consultar estado de orden en Alpaca',
      };
    }
  }

  /** Lectura (solo GET, mismo destino PAPER y cabeceras): `BROKER_RESPONSE` solo con HTTP 200 y cuerpo válido; si no, lanza. */
  private async readList(path: string, credentials: BrokerCredentials): Promise<unknown[]> {
    const res = await this.fetchFn(`${this.resolveBaseUrl(credentials)}${path}`, { method: 'GET', headers: this.getHeaders(credentials) });
    if (res.status !== 200) throw new AlpacaReadError(`Alpaca ${path}: HTTP ${res.status}`);
    const body: unknown = await res.json().catch(() => undefined);
    if (!Array.isArray(body)) throw new AlpacaReadError(`Alpaca ${path}: respuesta no válida`);
    return body;
  }

  /** Acciones del subyacente: solo `us_equity` largas y la cantidad DISPONIBLE (descontando lo comprometido en órdenes abiertas). */
  async getPositions(credentials: BrokerCredentials): Promise<{ provenance: 'BROKER_RESPONSE'; positions: BrokerPosition[] }> {
    const positions: BrokerPosition[] = [];
    for (const row of await this.readList('/v2/positions', credentials)) {
      const r = row as Record<string, unknown>;
      if (typeof r?.symbol !== 'string' || !r.symbol) throw new AlpacaReadError('Alpaca posiciones: símbolo ausente');
      if (r.asset_class !== 'us_equity' || r.side !== 'long') continue;
      const qty = Number(r.qty);
      const available = r.qty_available === undefined ? qty : Number(r.qty_available);
      if (!Number.isFinite(qty) || !Number.isFinite(available) || qty < 0 || available < 0) throw new AlpacaReadError('Alpaca posiciones: cantidad no válida');
      positions.push({ symbol: r.symbol, quantity: Math.floor(Math.min(qty, available)) });
    }
    return { provenance: 'BROKER_RESPONSE', positions };
  }

  async listOrders(credentials: BrokerCredentials): Promise<{ provenance: 'BROKER_RESPONSE'; orders: BrokerListedOrder[] }> {
    const orders: BrokerListedOrder[] = (await this.readList('/v2/orders?status=open&limit=500', credentials)).map((row) => {
      const r = row as Record<string, unknown>;
      if (typeof r?.id !== 'string' || !r.id || typeof r.status !== 'string') throw new AlpacaReadError('Alpaca órdenes: elemento no válido');
      const filled = Number(r.filled_qty ?? 0);
      return { brokerOrderId: r.id, ...(typeof r.symbol === 'string' ? { symbol: r.symbol } : {}), status: r.status, filledQuantity: Number.isSafeInteger(filled) && filled >= 0 ? filled : 0 };
    });
    return { provenance: 'BROKER_RESPONSE', orders };
  }

  async cancelOrder(
    brokerOrderId: string,
    credentials: BrokerCredentials
  ): Promise<boolean> {
    const url = `${this.resolveBaseUrl(credentials)}/v2/orders/${encodeURIComponent(
      brokerOrderId
    )}`;
    try {
      const res = await this.fetchFn(url, {
        method: 'DELETE',
        headers: this.getHeaders(credentials),
      });
      return res.status === 204 || res.status === 200;
    } catch {
      return false;
    }
  }
}
