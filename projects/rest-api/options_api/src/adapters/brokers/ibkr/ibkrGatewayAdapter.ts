import type { RuntimeSettings } from '../../../config/runtimeSettings.js';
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
import { decimalStringToCents } from '@sixseven/contracts';
import { assertPaperDestination, readJson, classifySubmission } from '../transmissionPolicy.js';

export type FetchFunction = typeof fetch;

export interface IbkrGatewayAdapterOptions {
  runtimeSettings?: RuntimeSettings;
  fetchFn?: FetchFunction;
  /** Configuración obligatoria del operador (H-20): sin URL no se opera ni se asume un gateway público. */
  defaultBaseUrl?: string | undefined;
}

export class GatewayConfigError extends Error {
  readonly code = 'CONFIGURATION_INCOMPLETE';
}

export class IbkrGatewayBrokerAdapter implements BrokerAdapterPort, BrokerReadPort {
  readonly brokerId = 'IBKR' as const;
  private readonly fetchFn: FetchFunction;
  private readonly configuredBaseUrl: string | undefined;

  constructor(options: IbkrGatewayAdapterOptions = {}) {
    this.fetchFn = options.fetchFn ?? fetch;
    this.configuredBaseUrl = options.defaultBaseUrl?.trim() || undefined;
  }

  private getHeaders(credentials: BrokerCredentials): Record<string, string> {
    const key = credentials.apiKey || 'session-probe';
    return {
      'User-Agent': 'SIXSEVEN-IBKR-Gateway/2.0',
      'X-IBKR-Paper-Key': key,
      'Content-Type': 'application/json',
      Accept: 'application/json',
    };
  }

  /** Destino configurado por el operador o provisto en la petición (bucle local o extraHosts permitidos). */
  private resolveBaseUrl(credentials: BrokerCredentials): string {
    const raw = this.configuredBaseUrl || (credentials.baseUrl?.startsWith('http') ? credentials.baseUrl : undefined);
    if (!raw) throw new GatewayConfigError('URL del Gateway IBKR no configurada');
    const guard = { extraHosts: [new URL(raw).hostname], allowLoopback: true };
    // Una URL llegada en la petición solo se admite si su host es el configurado o bucle local.
    if (credentials.baseUrl) assertPaperDestination('IBKR', credentials.baseUrl, guard);
    let url = raw.replace(/\/+$/, '');
    if (!url.endsWith('/v1/api')) url = `${url}/v1/api`;
    assertPaperDestination('IBKR', url, guard);
    return url;
  }

  async getAccount(credentials: BrokerCredentials): Promise<BrokerAccountSnapshot> {
    const baseUrl = this.resolveBaseUrl(credentials);
    // Sin sandbox ni respaldo (H-05): un fallo de conexión o una respuesta incompleta es un error.
    const res = await this.fetchFn(`${baseUrl}/iserver/account`, {
      method: 'GET',
      headers: this.getHeaders(credentials),
    });

    let data: any;
    if (res.ok) {
      data = (await res.json()) as any;
    } else if (res.status === 405 || res.status === 404) {
      // Compatibilidad con IBKR Client Portal Web API real: /iserver/accounts + /portfolio/{accountId}/summary
      const acctRes = await this.fetchFn(`${baseUrl}/iserver/accounts`, {
        method: 'GET',
        headers: this.getHeaders(credentials),
      });
      if (!acctRes.ok) {
        const errorText = await acctRes.text().catch(() => '');
        throw new Error(`IBKR getAccount error (${acctRes.status}): ${errorText}`);
      }
      const acctData = (await acctRes.json()) as any;
      const accountId = (credentials as any).accountNumber || acctData.selectedAccount || acctData.accounts?.[0];
      if (!accountId) {
        throw new Error('IBKR getAccount: no se encontraron cuentas activas en el Gateway');
      }

      const summaryRes = await this.fetchFn(`${baseUrl}/portfolio/${encodeURIComponent(accountId)}/summary`, {
        method: 'GET',
        headers: this.getHeaders(credentials),
      });
      if (!summaryRes.ok) {
        const errorText = await summaryRes.text().catch(() => '');
        throw new Error(`IBKR getAccount summary error (${summaryRes.status}): ${errorText}`);
      }
      const summaryData = (await summaryRes.json()) as any;
      const rawCash = summaryData.totalcashvalue?.amount ?? summaryData.totalcash?.amount ?? summaryData.cash?.amount;
      const rawBp = summaryData.buyingpower?.amount ?? summaryData.availablefunds?.amount;
      const tradingType = String(summaryData['tradingtype-s']?.value ?? '');
      const optLevel = tradingType.includes('OPT') ? 3 : 1;

      data = {
        accountId,
        accountNumber: accountId,
        totalCash: rawCash,
        buyingPower: rawBp,
        optionsLevel: optLevel,
        status: 'ACTIVE',
        currency: summaryData.totalcashvalue?.currency || 'USD',
      };
    } else {
      const errorText = await res.text().catch(() => '');
      throw new Error(`IBKR getAccount error (${res.status}): ${errorText}`);
    }
    const cash = data.totalCash ?? data.cash;
    const buyingPower = data.buyingPower ?? data.availableFunds;
    const optionsLevel = parseInt(String(data.optionsLevel ?? data.optionsTradingLevel ?? ''), 10);
    if (
      !data.accountId ||
      !data.accountNumber ||
      cash == null ||
      buyingPower == null ||
      !Number.isSafeInteger(optionsLevel) ||
      !data.status
    ) {
      throw new Error('IBKR getAccount: respuesta incompleta, la cuenta no se considera verificada');
    }
    return {
      accountId: String(data.accountId),
      accountNumber: String(data.accountNumber),
      status: data.status,
      currency: data.currency ?? 'USD',
      cashCents: decimalStringToCents(String(cash)),
      buyingPowerCents: decimalStringToCents(String(buyingPower)),
      optionsTradingLevel: Math.max(0, optionsLevel),
      tradingBlocked: Boolean(data.tradingBlocked),
      transfersBlocked: Boolean(data.transfersBlocked),
    };
  }

  async preflightOrder(
    intent: BrokerOrderIntent,
    credentials: BrokerCredentials
  ): Promise<BrokerPreflightResult> {
    try {
      const account = await this.getAccount(credentials);

      if (account.status !== 'ACTIVE' || account.tradingBlocked) {
        return {
          passed: false,
          reasonCode: 'ACCOUNT_NOT_ELIGIBLE',
          details: `La cuenta IBKR '${account.accountNumber}' está en estado '${account.status}' o el trading está bloqueado`,
          accountSnapshot: account,
        };
      }

      if (account.optionsTradingLevel < 2) {
        return {
          passed: false,
          reasonCode: 'INSUFFICIENT_OPTIONS_LEVEL',
          details: `Nivel de opciones IBKR insuficiente (actual: ${account.optionsTradingLevel}, requerido: 2+)`,
          accountSnapshot: account,
        };
      }

      if (intent.strategyType === 'CASH_SECURED_PUT' && intent.requiredCollateralCents > account.cashCents) {
        return {
          passed: false,
          reasonCode: 'INSUFFICIENT_FUNDS',
          details: `Saldo en efectivo insuficiente en IBKR. Requiere $${(intent.requiredCollateralCents / 100).toFixed(2)}, disponible $${(account.cashCents / 100).toFixed(2)}`,
          accountSnapshot: account,
        };
      }

      return { passed: true, provenance: 'BROKER_RESPONSE' as const, accountSnapshot: account }; // leído del broker (1.6)
    } catch (err: any) {
      return {
        passed: false,
        reasonCode: err instanceof GatewayConfigError ? 'CONFIGURATION_INCOMPLETE' : 'BROKER_UNREACHABLE',
        details: `No fue posible conectar con el Gateway de IBKR: ${err.message}`,
      };
    }
  }

  private async resolveOptionConid(
    baseUrl: string,
    headers: Record<string, string>,
    intent: BrokerOrderIntent
  ): Promise<number> {
    const match = intent.optionSymbol.match(/^([A-Z]{1,6})(\d{2})(\d{2})(\d{2})([CP])(\d{8})$/);
    if (!match) {
      throw new Error(`IBKR Gateway: formato de símbolo de opción OCC inválido: ${intent.optionSymbol}`);
    }

    const root = match[1]!;
    const yy = match[2]!;
    const mm = match[3]!;
    const dd = match[4]!;
    const right = match[5]!;
    const strike = parseInt(match[6]!, 10) / 1000;
    const maturityDate = `20${yy}${mm}${dd}`;

    const monthNames = ['JAN', 'FEB', 'MAR', 'APR', 'MAY', 'JUN', 'JUL', 'AUG', 'SEP', 'OCT', 'NOV', 'DEC'];
    const monthIndex = parseInt(mm, 10) - 1;
    const monthStr = `${monthNames[monthIndex] ?? ''}${yy}`;

    const secRes = await this.fetchFn(`${baseUrl}/iserver/secdef/search?symbol=${encodeURIComponent(root)}`, { headers });
    if (!secRes.ok) {
      throw new Error(`IBKR Gateway: error al buscar subyacente ${root} (HTTP ${secRes.status})`);
    }
    const secData = (await secRes.json()) as any;
    const underlying = Array.isArray(secData)
      ? secData.find((s: any) => s.symbol === root || s.sections?.some((sec: any) => sec.secType === 'STK')) || secData[0]
      : undefined;

    if (!underlying?.conid) {
      throw new Error(`IBKR Gateway: no se encontró conid para subyacente ${root}`);
    }
    const underlyingConid = underlying.conid;

    const infoUrls = [
      `${baseUrl}/iserver/secdef/info?conid=${underlyingConid}&sectype=OPT&month=${encodeURIComponent(monthStr)}&strike=${strike}&right=${right}`,
      `${baseUrl}/iserver/secdef/info?conid=${underlyingConid}&sectype=OPT&month=${maturityDate}&strike=${strike}&right=${right}`,
      `${baseUrl}/iserver/secdef/search?symbol=${encodeURIComponent(intent.optionSymbol)}`,
    ];

    for (const url of infoUrls) {
      try {
        const infoRes = await this.fetchFn(url, { headers });
        if (infoRes.ok) {
          const infoData = (await infoRes.json()) as any;
          if (Array.isArray(infoData)) {
            const matched = infoData.find((c: any) => {
              const cStrike = c.strike != null ? Number(c.strike) : undefined;
              const cRight = c.right ? String(c.right).toUpperCase() : undefined;
              const cMat = c.maturityDate ? String(c.maturityDate).replace(/[^0-9]/g, '') : undefined;
              return (
                Boolean(c.conid) &&
                cStrike != null &&
                Math.abs(cStrike - strike) < 0.01 &&
                cRight != null &&
                cRight === right &&
                Boolean(cMat) &&
                cMat === maturityDate
              );
            });
            if (matched?.conid) {
              return Number(matched.conid);
            }
          }
        }
      } catch {}
    }

    throw new Error(
      `IBKR Gateway: no se pudo verificar conid para el contrato de opción ${intent.optionSymbol} (strike: ${strike}, vencimiento: ${maturityDate}, right: ${right}). Rechazado para prevenir ejecución errónea.`
    );
  }

  private async resolveStockConid(
    baseUrl: string,
    headers: Record<string, string>,
    symbol: string
  ): Promise<number> {
    const secRes = await this.fetchFn(`${baseUrl}/iserver/secdef/search?symbol=${encodeURIComponent(symbol)}`, { headers });
    if (!secRes.ok) {
      throw new Error(`IBKR Gateway: error buscando acción ${symbol} (HTTP ${secRes.status})`);
    }
    const secData = (await secRes.json()) as any;
    const entry = Array.isArray(secData)
      ? secData.find((s: any) => s.symbol === symbol && (!s.secType || s.secType === 'STK')) || secData[0]
      : undefined;
    if (!entry?.conid) {
      throw new Error(`IBKR Gateway: no se encontró conid para la acción ${symbol}`);
    }
    return Number(entry.conid);
  }

  async submitOrder(
    intent: BrokerOrderIntent,
    credentials: BrokerCredentials
  ): Promise<BrokerOrderSubmissionResult> {
    let baseUrl: string;
    let headers: Record<string, string>;
    try {
      baseUrl = this.resolveBaseUrl(credentials);
      headers = this.getHeaders(credentials);
    } catch (err: any) {
      return {
        clientOrderId: intent.clientOrderId,
        status: 'REJECTED',
        reasonCode: err instanceof GatewayConfigError ? 'NOT_SENT_CONFIG' : 'BLOCKED_ENVIRONMENT',
        errorMessage: err.message,
        provenance: 'LOCAL',
      };
    }
    const body = {
      clientOrderId: intent.clientOrderId,
      symbol: intent.symbol,
      optionSymbol: intent.optionSymbol,
      side: intent.orderAction.startsWith('SELL') ? 'SELL' : 'BUY',
      quantity: intent.contractsCount,
      orderType: intent.orderType,
      price: intent.limitPriceCents ? (intent.limitPriceCents / 100).toFixed(2) : undefined,
      tif: 'DAY',
    };
    let res: Response;
    try {
      res = await this.fetchFn(`${baseUrl}/iserver/account/order`, { method: 'POST', headers, body: JSON.stringify(body) });
      if (res.status === 404) {
        // Compatibilidad con IBKR Client Portal Web API real: /iserver/account/{accountId}/orders
        const isOption = /^[A-Z]{1,6}\d{6}[CP]\d{8}$/.test(intent.optionSymbol);
        let conid = (intent as any).conid;

        if (!conid) {
          try {
            if (isOption) {
              conid = await this.resolveOptionConid(baseUrl, headers, intent);
            } else {
              conid = await this.resolveStockConid(baseUrl, headers, intent.symbol);
            }
          } catch (conidErr: any) {
            return {
              clientOrderId: intent.clientOrderId,
              status: 'REJECTED',
              reasonCode: 'CONTRACT_NOT_VERIFIED',
              errorMessage: conidErr?.message || 'No se pudo verificar el conid del contrato en IBKR',
              provenance: 'LOCAL',
            };
          }
        }

        let accountId: string;
        try {
          accountId = await this.resolveAccountId(credentials, baseUrl, headers);
        } catch (acctErr: any) {
          const acctNum = (credentials as any).accountNumber;
          if (acctNum) {
            accountId = acctNum;
          } else {
            return {
              clientOrderId: intent.clientOrderId,
              status: 'REJECTED',
              reasonCode: 'ACCOUNT_NOT_RESOLVED',
              errorMessage: acctErr?.message || 'No se pudo resolver el ID de cuenta en IBKR Gateway',
              provenance: 'LOCAL',
            };
          }
        }

        const cpOrder = {
          acctId: accountId,
          conid,
          secType: isOption ? 'OPT' : 'STK',
          cOID: intent.clientOrderId,
          orderType: intent.orderType === 'LIMIT' ? 'LMT' : 'MKT',
          price: intent.limitPriceCents ? Number((intent.limitPriceCents / 100).toFixed(2)) : undefined,
          side: intent.orderAction.startsWith('SELL') ? 'SELL' : 'BUY',
          quantity: intent.contractsCount,
          tif: 'DAY',
        };

        res = await this.fetchFn(`${baseUrl}/iserver/account/${encodeURIComponent(accountId)}/orders`, {
          method: 'POST',
          headers,
          body: JSON.stringify({ orders: [cpOrder] }),
        });
      }
    } catch (err) {
      // Sin reintento ni simulación (D2): conexión rechazada = no enviada; el resto, UNKNOWN.
      return classifySubmission({ clientOrderId: intent.clientOrderId, error: err });
    }
    const json = await readJson(res);
    return classifySubmission({ clientOrderId: intent.clientOrderId, httpStatus: res.status, body: json });
  }

  async getOrderStatus(
    clientOrderId: string,
    credentials: BrokerCredentials,
    brokerOrderId?: string | null
  ): Promise<BrokerOrderStatusResult> {
    const unknown = (errorMessage: string): BrokerOrderStatusResult => ({
      clientOrderId,
      brokerOrderId: null,
      status: 'UNKNOWN',
      filledQuantity: 0,
      errorMessage,
    });
    try {
      const url = `${this.resolveBaseUrl(credentials)}/iserver/account/order/${encodeURIComponent(brokerOrderId ?? clientOrderId)}`; // por el id del Gateway cuando se conoce (D0-09)
      const res = await this.fetchFn(url, { method: 'GET', headers: this.getHeaders(credentials) });
      if (!res.ok) return unknown(`Error consultando estado en IBKR (${res.status})`);

      const data = (await res.json()) as any;
      const rawStatus = (data.status ?? data.order_status ?? '').toLowerCase();
      const filledQty = parseInt(String(data.filled_quantity ?? data.filledQuantity ?? '0'), 10);
      const avgPriceStr = data.avg_fill_price ?? data.avgPrice ?? data.filledAvgPrice;
      const filledAvgPriceCents = avgPriceStr ? decimalStringToCents(String(avgPriceStr)) : null;

      let status: BrokerOrderStatusResult['status'] = 'UNKNOWN'; // un estado no reconocido nunca se trata como aceptado
      if (rawStatus === 'filled' || rawStatus === 'completed') status = 'FILLED';
      else if (rawStatus === 'submitted' || rawStatus === 'presubmitted' || rawStatus === 'accepted') status = 'ACCEPTED';
      else if (rawStatus === 'cancelled' || rawStatus === 'canceled') status = 'CANCELLED';
      else if (rawStatus === 'rejected') status = 'REJECTED';
      else if (rawStatus === 'partially_filled') status = 'PARTIALLY_FILLED';

      return {
        clientOrderId,
        brokerOrderId: data.order_id ? String(data.order_id) : null,
        status,
        provenance: 'BROKER_RESPONSE',
        filledQuantity: Number.isSafeInteger(filledQty) && filledQty >= 0 ? filledQty : 0,
        filledAvgPriceCents,
        rawStatus,
      };
    } catch (err: any) {
      return unknown(`Fallo de comunicación con IBKR al consultar estado: ${err.message}`);
    }
  }

  async cancelOrder(brokerOrderId: string, credentials: BrokerCredentials): Promise<boolean> {
    try {
      const url = `${this.resolveBaseUrl(credentials)}/iserver/account/order/${encodeURIComponent(brokerOrderId)}`;
      const res = await this.fetchFn(url, { method: 'DELETE', headers: this.getHeaders(credentials) });
      return res.ok;
    } catch {
      return false;
    }
  }

  private async resolveAccountId(credentials: BrokerCredentials, baseUrl: string, headers: HeadersInit): Promise<string> {
    if ((credentials as any).accountNumber) return (credentials as any).accountNumber;
    try {
      const acctRes = await this.fetchFn(`${baseUrl}/iserver/accounts`, { method: 'GET', headers, redirect: 'error' });
      if (acctRes.ok) {
        const acctData = (await acctRes.json()) as any;
        const id = acctData.selectedAccount || (Array.isArray(acctData.accounts) ? acctData.accounts[0] : acctData.accounts);
        if (typeof id === 'string' && id) return id;
      }
    } catch {}
    try {
      const legacyRes = await this.fetchFn(`${baseUrl}/iserver/account`, { method: 'GET', headers, redirect: 'error' });
      if (legacyRes.ok) {
        const legacyData = (await legacyRes.json()) as any;
        const id = legacyData.accountId || legacyData.account_id || legacyData.accountNumber;
        if (typeof id === 'string' && id) return id;
      }
    } catch {}
    throw new Error('IBKR: no se pudo resolver el ID de cuenta');
  }

  /** Posiciones de acciones del subyacente para validación de Covered Calls y ventas spot. */
  async getPositions(credentials: BrokerCredentials): Promise<{ provenance: 'BROKER_RESPONSE'; positions: BrokerPosition[] }> {
    const baseUrl = this.resolveBaseUrl(credentials);
    const headers = this.getHeaders(credentials);
    const accountId = await this.resolveAccountId(credentials, baseUrl, headers);
    const positions: BrokerPosition[] = [];

    // Paginación en IBKR Client Portal (/portfolio/{accountId}/positions/{page}, máx 100 por página)
    let page = 0;
    const maxPages = 10;
    while (page < maxPages) {
      const res = await this.fetchFn(`${baseUrl}/portfolio/${encodeURIComponent(accountId)}/positions/${page}`, { headers, redirect: 'error' });
      if (!res.ok) {
        throw new Error(`IBKR getPositions error en página ${page} (${res.status}): lectura incompleta`);
      }
      const raw = await res.json();
      const list = Array.isArray(raw) ? raw : [];
      if (list.length === 0) break;

      for (const item of list) {
        // Exigir explícitamente STK (acciones físicas); descartar vacío, ausente o contratos de opciones
        const assetClass = String(item.assetClass || item.secType || '').toUpperCase();
        if (assetClass !== 'STK') {
          continue;
        }
        const sym = item.ticker || item.contractDesc || item.symbol;
        const qty = Number(item.position ?? item.qty ?? 0);
        if (typeof sym === 'string' && sym && Number.isFinite(qty) && qty > 0) {
          positions.push({ symbol: sym.toUpperCase(), quantity: Math.floor(qty) });
        }
      }

      if (list.length < 100) break;
      page++;
    }

    return { provenance: 'BROKER_RESPONSE', positions };
  }

  async listOrders(credentials: BrokerCredentials): Promise<{ provenance: 'BROKER_RESPONSE'; orders: BrokerListedOrder[] }> {
    const baseUrl = this.resolveBaseUrl(credentials);
    const headers = this.getHeaders(credentials);
    const accountId = await this.resolveAccountId(credentials, baseUrl, headers);
    const res = await this.fetchFn(`${baseUrl}/iserver/account/${encodeURIComponent(accountId)}/orders`, { headers, redirect: 'error' });
    if (!res.ok) throw new Error(`IBKR listOrders error (${res.status})`);
    const raw = await res.json();
    const list = Array.isArray(raw) ? raw : Array.isArray(raw?.orders) ? raw.orders : [];
    const orders: BrokerListedOrder[] = [];
    for (const item of list) {
      if (item.orderId || item.order_id) {
        orders.push({
          brokerOrderId: String(item.orderId || item.order_id),
          symbol: item.ticker || item.symbol,
          status: String(item.status || 'UNKNOWN'),
          filledQuantity: Number(item.cumQty ?? item.filledQuantity ?? 0),
        });
      }
    }
    return { provenance: 'BROKER_RESPONSE', orders };
  }
}
