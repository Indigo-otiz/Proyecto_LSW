import {RuntimeSettings,EMPTY_RUNTIME_SETTINGS} from '../../../config/runtimeSettings.js';
import crypto from 'node:crypto';
import { signWebullRequest } from './signer.js';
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
import { assertPaperDestination, readJson, classifySubmission, type DestinationOptions } from '../transmissionPolicy.js';

export type FetchFunction = typeof fetch;

export interface WebullPaperAdapterOptions {
  runtimeSettings?: RuntimeSettings;
  fetchFn?: FetchFunction;
  defaultBaseUrl?: string;
  defaultAppId?: string;
  destination?: DestinationOptions;
  enablePreview?: boolean;
}

export function sanitizeWebullClientOrderId(id?: string): string {
  return (id || `ord${Date.now()}`).replace(/[^a-zA-Z0-9]/g, '').slice(0, 32);
}

export class MissingCredentialsError extends Error {
  readonly code = 'CONFIGURATION_INCOMPLETE';
  constructor(broker: string) {
    super(`Credenciales de ${broker} no configuradas`);
  }
}

export class WebullPaperBrokerAdapter implements BrokerAdapterPort, BrokerReadPort {
  private readonly runtimeSettings: RuntimeSettings;
  readonly brokerId = 'WEBULL' as const;
  private readonly fetchFn: FetchFunction;
  private readonly defaultBaseUrl: string;
  private readonly destination: DestinationOptions;
  private readonly enablePreview: boolean;
  private readonly accountCache = new Map<string, any>();
  private readonly clientOrderMap = new Map<string, string>();
  private readonly orderIdToClientOrderId = new Map<string, string>();

  constructor(options: WebullPaperAdapterOptions = {}) {
    this.runtimeSettings = options.runtimeSettings ?? EMPTY_RUNTIME_SETTINGS;
    this.fetchFn = options.fetchFn ?? fetch;
    this.defaultBaseUrl = options.defaultBaseUrl ?? 'https://api.sandbox.webull.com';
    this.destination = options.destination ?? {};
    this.enablePreview = options.enablePreview ?? true;
    assertPaperDestination('WEBULL', this.defaultBaseUrl, this.destination);
  }

  private generateSignature(appKey: string, secretKey: string, timestamp: string, method: string, path: string): string {
    const payload = `${appKey}|${timestamp}|${method.toUpperCase()}|${path}`;
    return crypto.createHmac('sha256', secretKey).update(payload).digest('hex');
  }

  private getHeaders(credentials: BrokerCredentials, method: string, path: string): Record<string, string> {
    const appKey = credentials.apiKey;
    const secretKey = credentials.secretKey;
    if (!appKey || !secretKey) throw new MissingCredentialsError('Webull');
    const timestamp = Date.now().toString();
    const signature = this.generateSignature(appKey, secretKey, timestamp, method, path);

    return {
      'x-app-key': appKey,
      'x-timestamp': timestamp,
      'x-signature': signature,
      'Content-Type': 'application/json',
      Accept: 'application/json',
    };
  }

  /** Destino acotado por lista PAPER (H-11): `credentials.baseUrl` solo se acepta si su host está permitido. */
  private resolveBaseUrl(credentials: BrokerCredentials): string {
    const url = credentials.baseUrl || this.defaultBaseUrl;
    assertPaperDestination('WEBULL', url, this.destination);
    return url;
  }

  /** Official Trading API GETs; a market-data response never proves an account or cash. */
  private async readAccountData(path: string, query: Record<string, string>, credentials: BrokerCredentials): Promise<any> {
    if (!credentials.apiKey || !credentials.secretKey) throw new MissingCredentialsError('Webull');
    const base = this.resolveBaseUrl(credentials);
    const signed = signWebullRequest({ appKey: credentials.apiKey, appSecret: credentials.secretKey, host: new URL(base).host, path, query,
      timestamp: new Date().toISOString().replace(/\.\d{3}Z$/, 'Z'), nonce: crypto.randomUUID() });
    const suffix = new URLSearchParams(query).toString();
    const res = await this.fetchFn(`${base}${path}${suffix ? `?${suffix}` : ''}`, { method: 'GET', headers: signed.headers, redirect: 'error', signal: AbortSignal.timeout(15000) });
    if (!res.ok) {
      const errText = await res.text().catch(() => '');
      if (res.status === 401 && errText.includes('IP_NOT_ALLOWED')) {
        throw new Error('Webull getAccount error (401): IP_NOT_ALLOWED');
      }
      throw new Error(`Webull getAccount error (${res.status})`);
    }
    return res.json();
  }

  /** Lista y clasifica todas las subcuentas devueltas por Webull según account_type y account_class */
  async listSubaccounts(credentials: BrokerCredentials): Promise<any[]> {
    const raw = await this.readAccountData('/trading/accounts/list', {}, credentials);
    const accounts = Array.isArray(raw) ? raw : raw?.data;
    if (!Array.isArray(accounts)) return [];
    return accounts.map((a: any) => ({
      accountId: String(a.account_id),
      accountNumber: String(a.account_number),
      accountType: String(a.account_type || ''),
      accountClass: String(a.account_class || ''),
      accountLabel: a.account_label ? String(a.account_label) : undefined,
      isMargin: a.account_class === 'INDIVIDUAL_MARGIN' || a.account_type === 'MARGIN',
      isOptionsCompatible: a.account_class === 'INDIVIDUAL_MARGIN',
    }));
  }

  private getAccountCacheKey(credentials: BrokerCredentials): string {
    const id = (credentials as any).accountNumber || (credentials as any).accountId || this.runtimeSettings.get('WEBULL_TRADING_ACCOUNT_ID') || '';
    return `${credentials.apiKey || ''}:${id}`;
  }

  private async resolveAccount(credentials: BrokerCredentials): Promise<any> {
    const raw = await this.readAccountData('/trading/accounts/list', {}, credentials);
    const accounts = Array.isArray(raw) ? raw : raw?.data;
    if (!Array.isArray(accounts) || accounts.length === 0) throw new Error('Webull: respuesta de cuentas incompleta');
    const requested = (credentials as any).accountNumber || (credentials as any).accountId || this.runtimeSettings.get('WEBULL_TRADING_ACCOUNT_ID');
    let account = requested
      ? accounts.find((a: any) => String(a.account_id) === String(requested) || String(a.account_number) === String(requested))
      : undefined;

    if (!account) {
      if (requested) {
        throw new Error(`Webull: cuenta solicitada '${requested}' no encontrada en las cuentas disponibles del broker`);
      }
      if (accounts.length === 1) {
        account = accounts[0];
      } else {
        const marginAccounts = accounts.filter((a: any) => a.account_class === 'INDIVIDUAL_MARGIN');
        if (marginAccounts.length === 1) {
          account = marginAccounts[0];
        } else {
          throw new Error('Webull: cuenta ausente o ambigua; configure WEBULL_TRADING_ACCOUNT_ID');
        }
      }
    }
    const cacheKey = this.getAccountCacheKey(credentials);
    this.accountCache.set(cacheKey, account);
    return account;
  }

  private async resolveTradingAccountId(credentials: BrokerCredentials): Promise<string> {
    const directCred = (credentials as any).accountId;
    if (directCred) return String(directCred);

    const directSetting = this.runtimeSettings.get('WEBULL_TRADING_ACCOUNT_ID');
    if (directSetting) return String(directSetting);

    const cacheKey = this.getAccountCacheKey(credentials);
    if (this.accountCache.has(cacheKey)) {
      const cached = this.accountCache.get(cacheKey);
      if (cached?.account_id) return String(cached.account_id);
    }

    const account = await this.resolveAccount(credentials);
    if (account?.account_id) {
      return String(account.account_id);
    }

    throw new Error('Webull: No se pudo resolver account_id de trading');
  }

  async getAccount(credentials: BrokerCredentials): Promise<BrokerAccountSnapshot> {
    const account = await this.resolveAccount(credentials);

    if (!account?.account_id || !account.account_number) throw new Error('Webull getAccount: cuenta ausente o ambigua; configure WEBULL_TRADING_ACCOUNT_ID');
    const balance = await this.readAccountData('/trading/assets/balances/get', { account_id: String(account.account_id) }, credentials);
    const currency = balance?.total_asset_currency;
    const asset = Array.isArray(balance?.account_currency_assets) ? balance.account_currency_assets.find((a: any) => a.currency === currency) : undefined;
    const buyingPower = asset?.buying_power ?? asset?.option_buying_power ?? asset?.day_buying_power;
    if (typeof currency !== 'string' || asset?.cash_balance == null || buyingPower == null) throw new Error('Webull getAccount: respuesta incompleta, saldo o poder de compra no informados');
    
    // Si Webull no informa el nivel de opciones, se reporta 0 (no verificado / sin permisos confirmados), nunca inventar nivel 2.
    const rawLevel = account.options_trading_level ?? account.options_level;
    const level = rawLevel != null && Number.isSafeInteger(Number(rawLevel)) && Number(rawLevel) >= 0 ? Number(rawLevel) : 0;
    
    return {
      accountId: String(account.account_id),
      accountNumber: String(account.account_number),
      status: account.status ?? 'UNKNOWN',
      currency,
      cashCents: decimalStringToCents(String(asset.cash_balance)),
      buyingPowerCents: decimalStringToCents(String(buyingPower)),
      optionsTradingLevel: level,
      tradingBlocked: Boolean(account.trading_blocked || account.account_blocked),
      transfersBlocked: Boolean(account.transfers_blocked),
    };
  }

  /**
   * Previsualización oficial de orden en Webull OpenAPI: POST /trading/orders/preview
   */
  async previewWebullOrder(
    intent: BrokerOrderIntent,
    credentials: BrokerCredentials,
    accountId: string
  ): Promise<{ ok: boolean; data?: any; error?: string; errorCode?: string }> {
    const isOption = /^[A-Z]{1,6}\d{6}[CP]\d{8}$/.test(intent.optionSymbol);
    const base = this.resolveBaseUrl(credentials);
    const path = '/trading/orders/preview';
    const query = { account_id: accountId };
    const clientOrderId = (intent.clientOrderId || `prev${Date.now()}`).replace(/[^a-zA-Z0-9]/g, '').slice(0, 32);

    let orderItem: Record<string, unknown>;

    if (isOption) {
      const match = intent.optionSymbol.match(/^([A-Z]{1,6})(\d{2})(\d{2})(\d{2})([CP])(\d{8})$/);
      const root = match ? match[1] : intent.symbol;
      const yy = match ? match[2] : '';
      const mm = match ? match[3] : '';
      const dd = match ? match[4] : '';
      const right = match ? (match[5] === 'C' ? 'CALL' : 'PUT') : (intent.orderAction.includes('PUT') ? 'PUT' : 'CALL');
      const strikePrice = match && match[6] ? (parseInt(match[6], 10) / 1000).toFixed(1) : ((intent.strikeCents || 0) / 100).toFixed(1);
      const expDate = match ? `20${yy}-${mm}-${dd}` : '';

      orderItem = {
        client_order_id: clientOrderId,
        combo_type: 'NORMAL',
        option_strategy: 'SINGLE',
        instrument_type: 'OPTION',
        market: 'US',
        symbol: root,
        side: intent.orderAction.startsWith('SELL') ? 'SELL' : 'BUY',
        order_type: intent.orderType === 'MARKET' ? 'MARKET' : 'LIMIT',
        limit_price: intent.limitPriceCents ? (intent.limitPriceCents / 100).toFixed(2) : undefined,
        quantity: String(intent.contractsCount || 1),
        entrust_type: 'QTY',
        time_in_force: 'DAY',
        support_trading_session: 'CORE',
        legs: [
          {
            id: `leg-${clientOrderId.slice(0, 16)}`,
            symbol: root,
            market: 'US',
            instrument_type: 'OPTION',
            side: intent.orderAction.startsWith('SELL') ? 'SELL' : 'BUY',
            quantity: String(intent.contractsCount || 1),
            strike_price: strikePrice,
            option_expire_date: expDate,
            option_type: right,
          },
        ],
      };
    } else {
      orderItem = {
        client_order_id: clientOrderId,
        instrument_type: 'EQUITY',
        symbol: intent.symbol.toUpperCase().trim(),
        market: 'US',
        side: intent.orderAction.startsWith('SELL') ? 'SELL' : 'BUY',
        order_type: intent.orderType === 'MARKET' ? 'MARKET' : 'LIMIT',
        entrust_type: 'QTY',
        quantity: String(intent.contractsCount || 1),
        limit_price: intent.limitPriceCents ? (intent.limitPriceCents / 100).toFixed(2) : undefined,
        time_in_force: 'DAY',
        support_trading_session: 'CORE',
      };
    }

    const payload = {
      account_id: accountId,
      new_orders: [orderItem],
    };

    const signed = signWebullRequest({
      appKey: credentials.apiKey,
      appSecret: credentials.secretKey,
      host: new URL(base).host,
      path,
      query,
      body: payload,
      timestamp: new Date().toISOString().replace(/\.\d{3}Z$/, 'Z'),
      nonce: crypto.randomUUID(),
    });

    const res = await this.fetchFn(`${base}${path}?account_id=${encodeURIComponent(accountId)}`, {
      method: 'POST',
      headers: { ...signed.headers, 'Content-Type': 'application/json' },
      body: JSON.stringify(payload),
    });

    if (res.ok) {
      const data = await res.json();
      return { ok: true, data };
    } else {
      const errData = await res.json().catch(() => ({}));
      return {
        ok: false,
        error: errData.message || `Webull preview error HTTP ${res.status}`,
        errorCode: errData.error_code,
      };
    }
  }

  async preflightOrder(
    intent: BrokerOrderIntent,
    credentials: BrokerCredentials
  ): Promise<BrokerPreflightResult> {
    try {
      const snapshot = await this.getAccount(credentials);

      if (snapshot.tradingBlocked || snapshot.status === 'BLOCKED') {
        return {
          passed: false,
          reasonCode: 'ACCOUNT_BLOCKED',
          details: `La cuenta en Webull está inactiva o bloqueada (status: ${snapshot.status})`,
          accountSnapshot: snapshot,
        };
      }

      const isOption = /^[A-Z]{1,6}\d{6}[CP]\d{8}$/.test(intent.optionSymbol);

      // Si es una opción y el nivel está explícitamente informado y es menor a 2, rechazar
      if (isOption && snapshot.optionsTradingLevel > 0 && snapshot.optionsTradingLevel < 2) {
        return {
          passed: false,
          reasonCode: 'OPTIONS_LEVEL_INSUFFICIENT',
          details: `Webull requiere nivel de opciones >= 2. Nivel actual: ${snapshot.optionsTradingLevel}`,
          accountSnapshot: snapshot,
        };
      }

      // Si es CSP o compra spot de acciones, verificar poder de compra para colateral / costo
      if (
        (intent.strategyType === 'CASH_SECURED_PUT' && intent.orderAction === 'SELL_TO_OPEN') ||
        (intent.strategyType === 'SPOT_STOCK' && intent.orderAction === 'BUY')
      ) {
        if (snapshot.buyingPowerCents < intent.requiredCollateralCents) {
          return {
            passed: false,
            reasonCode: 'INSUFFICIENT_BUYING_POWER',
            details: `Poder de compra Webull insuficiente: requiere ${intent.requiredCollateralCents} centavos, disponible ${snapshot.buyingPowerCents}`,
            accountSnapshot: snapshot,
          };
        }
      }

      // 3. Validar contra el endpoint oficial de preview de Webull (POST /trading/orders/preview)
      // Fallo cerrado estricto: si preview falla o rechaza, la orden NO pasa el preflight.
      if (this.enablePreview) {
        try {
          const preview = await this.previewWebullOrder(intent, credentials, snapshot.accountId);
          if (!preview.ok) {
            return {
              passed: false,
              reasonCode: preview.errorCode || 'WEBULL_PREVIEW_REJECTED',
              details: preview.error || 'Webull rechazó la previsualización de la orden',
              accountSnapshot: snapshot,
            };
          }
        } catch (previewErr: any) {
          return {
            passed: false,
            reasonCode: 'WEBULL_PREVIEW_FAILED',
            details: `Fallo durante previsualización Webull: ${previewErr?.message ?? 'error desconocido'}`,
            accountSnapshot: snapshot,
          };
        }
      }

      return {
        passed: true,
        provenance: 'BROKER_RESPONSE' as const,
        accountSnapshot: snapshot,
      };
    } catch (err: any) {
      return {
        passed: false,
        reasonCode: 'PREFLIGHT_ERROR',
        details: err?.message ?? 'Error durante el preflight en Webull OpenAPI',
      };
    }
  }

  async submitOrder(
    intent: BrokerOrderIntent,
    credentials: BrokerCredentials
  ): Promise<BrokerOrderSubmissionResult> {
    const isOption = /^[A-Z]{1,6}\d{6}[CP]\d{8}$/.test(intent.optionSymbol);
    if (!credentials.apiKey || !credentials.secretKey) {
      return {
        clientOrderId: intent.clientOrderId,
        status: 'REJECTED',
        reasonCode: 'NOT_SENT_CONFIG',
        errorMessage: 'Credenciales de Webull no configuradas',
        provenance: 'LOCAL',
      };
    }

    const base = this.resolveBaseUrl(credentials);
    const path = '/trading/orders/place';
    let accountId: string;
    try {
      accountId = await this.resolveTradingAccountId(credentials);
    } catch (err: any) {
      return {
        clientOrderId: intent.clientOrderId,
        status: 'REJECTED',
        reasonCode: 'ACCOUNT_NOT_RESOLVED',
        errorMessage: `Webull: No se pudo resolver la cuenta de trading (${err?.message || 'cuenta no encontrada'})`,
        provenance: 'LOCAL',
      };
    }
    const webullClientOrderId = sanitizeWebullClientOrderId(intent.clientOrderId);
    this.clientOrderMap.set(intent.clientOrderId, webullClientOrderId);
    const clientOrderId = webullClientOrderId;

    let orderItem: Record<string, unknown>;
    if (isOption) {
      const match = intent.optionSymbol.match(/^([A-Z]{1,6})(\d{2})(\d{2})(\d{2})([CP])(\d{8})$/);
      const root = match ? match[1] : intent.symbol;
      const yy = match ? match[2] : '';
      const mm = match ? match[3] : '';
      const dd = match ? match[4] : '';
      const right = match ? (match[5] === 'C' ? 'CALL' : 'PUT') : (intent.orderAction.includes('PUT') ? 'PUT' : 'CALL');
      const strikePrice = match && match[6] ? (parseInt(match[6], 10) / 1000).toFixed(1) : ((intent.strikeCents || 0) / 100).toFixed(1);
      const expDate = match ? `20${yy}-${mm}-${dd}` : '';
      const positionIntent = intent.orderAction === 'SELL_TO_OPEN' ? 'SELL_TO_OPEN' : 'BUY_TO_CLOSE';

      orderItem = {
        client_order_id: clientOrderId,
        combo_type: 'NORMAL',
        option_strategy: 'SINGLE',
        instrument_type: 'OPTION',
        market: 'US',
        symbol: root,
        side: intent.orderAction.startsWith('SELL') ? 'SELL' : 'BUY',
        order_type: intent.orderType === 'MARKET' ? 'MARKET' : 'LIMIT',
        limit_price: intent.limitPriceCents ? (intent.limitPriceCents / 100).toFixed(2) : undefined,
        quantity: String(intent.contractsCount || 1),
        entrust_type: 'QTY',
        time_in_force: 'DAY',
        support_trading_session: 'CORE',
        position_intent: positionIntent,
        legs: [
          {
            id: `leg-${clientOrderId.slice(0, 16)}`,
            symbol: root,
            market: 'US',
            instrument_type: 'OPTION',
            side: intent.orderAction.startsWith('SELL') ? 'SELL' : 'BUY',
            quantity: String(intent.contractsCount || 1),
            strike_price: strikePrice,
            option_expire_date: expDate,
            option_type: right,
            position_intent: positionIntent,
          },
        ],
      };
    } else {
      orderItem = {
        client_order_id: clientOrderId,
        combo_type: 'NORMAL',
        instrument_type: 'EQUITY',
        symbol: intent.symbol.toUpperCase().trim(),
        market: 'US',
        side: intent.orderAction.startsWith('SELL') ? 'SELL' : 'BUY',
        order_type: intent.orderType === 'MARKET' ? 'MARKET' : 'LIMIT',
        entrust_type: 'QTY',
        quantity: String(intent.contractsCount || 1),
        limit_price: intent.limitPriceCents && intent.orderType !== 'MARKET' ? (intent.limitPriceCents / 100).toFixed(2) : undefined,
        time_in_force: 'DAY',
        support_trading_session: 'CORE',
      };
    }

    const payload = {
      account_id: String(accountId),
      new_orders: [orderItem],
    };

    let headers: Record<string, string>;
    try {
      if (credentials.apiKey && credentials.secretKey) {
        const signed = signWebullRequest({
          appKey: credentials.apiKey,
          appSecret: credentials.secretKey,
          host: new URL(base).host,
          path,
          query: {},
          body: payload,
          timestamp: new Date().toISOString().replace(/\.\d{3}Z$/, 'Z'),
          nonce: crypto.randomUUID(),
        });
        headers = signed.headers;
      } else {
        headers = this.getHeaders(credentials, 'POST', path);
      }
    } catch (err: any) {
      if (err instanceof MissingCredentialsError) {
        return { clientOrderId: intent.clientOrderId, status: 'REJECTED', reasonCode: 'NOT_SENT_CONFIG', errorMessage: err.message, provenance: 'LOCAL' };
      }
      return classifySubmission({ clientOrderId: intent.clientOrderId, error: err });
    }

    let res: Response;
    try {
      res = await this.fetchFn(`${base}${path}`, {
        method: 'POST',
        headers,
        body: JSON.stringify(payload),
      });

      if (res.status === 404) {
        // Fallback secundario a ruta /api/v1/paper/orders para compatibilidad con simuladores de prueba heredados
        const legacyPath = '/api/v1/paper/orders';
        const legacyUrl = `${base}${legacyPath}`;
        res = await this.fetchFn(legacyUrl, {
          method: 'POST',
          headers: this.getHeaders(credentials, 'POST', legacyPath),
          body: JSON.stringify({
            client_order_id: clientOrderId,
            symbol: isOption ? intent.optionSymbol : intent.symbol,
            side: orderItem.side === 'SELL' ? 'sell' : 'buy',
            type: intent.orderType.toLowerCase(),
            time_in_force: 'day',
            qty: String(intent.contractsCount),
            position_intent: isOption ? (intent.orderAction === 'SELL_TO_OPEN' ? 'sell_to_open' : 'buy_to_close') : undefined,
            limit_price: intent.limitPriceCents ? (intent.limitPriceCents / 100).toFixed(2) : undefined,
          }),
        });
      }
    } catch (err) {
      if (err instanceof MissingCredentialsError) {
        return { clientOrderId: intent.clientOrderId, status: 'REJECTED', reasonCode: 'NOT_SENT_CONFIG', errorMessage: err.message, provenance: 'LOCAL' };
      }
      // Sin reintento del POST (D2).
      return classifySubmission({ clientOrderId: intent.clientOrderId, error: err });
    }
    const body = await readJson(res);
    const result = classifySubmission({ clientOrderId: intent.clientOrderId, httpStatus: res.status, body });
    if (result.brokerOrderId) {
      this.orderIdToClientOrderId.set(result.brokerOrderId, webullClientOrderId);
    }
    return result;
  }

  async getOrderStatus(
    clientOrderId: string,
    credentials: BrokerCredentials,
    brokerOrderId?: string
  ): Promise<BrokerOrderStatusResult> {
    const base = this.resolveBaseUrl(credentials);
    const path = '/trading/orders/get';

    try {
      let accountId = '';
      try {
        accountId = await this.resolveTradingAccountId(credentials);
      } catch {
        // Fallback si no hay cuenta disponible
      }

      const webullClientOrderId =
        this.clientOrderMap.get(clientOrderId) ||
        (brokerOrderId ? this.orderIdToClientOrderId.get(brokerOrderId) : undefined) ||
        sanitizeWebullClientOrderId(clientOrderId);

      const query: Record<string, string> = {
        client_order_id: webullClientOrderId,
      };
      if (accountId) {
        query.account_id = accountId;
      }

      let headers: Record<string, string>;
      if (credentials.apiKey && credentials.secretKey) {
        const signed = signWebullRequest({
          appKey: credentials.apiKey,
          appSecret: credentials.secretKey,
          host: new URL(base).host,
          path,
          query,
          timestamp: new Date().toISOString().replace(/\.\d{3}Z$/, 'Z'),
          nonce: crypto.randomUUID(),
        });
        headers = signed.headers as Record<string, string>;
      } else {
        headers = this.getHeaders(credentials, 'GET', `${path}?${new URLSearchParams(query).toString()}`);
      }

      const url = `${base}${path}?${new URLSearchParams(query).toString()}`;
      let res = await this.fetchFn(url, {
        method: 'GET',
        headers,
      });

      if (res.status === 404 && webullClientOrderId !== clientOrderId) {
        // Fallback secundario si Webull reconoció el clientOrderId original sin sanitizar
        const fallbackQuery = { ...query, client_order_id: clientOrderId };
        const signedFallback = credentials.apiKey && credentials.secretKey
          ? signWebullRequest({
              appKey: credentials.apiKey,
              appSecret: credentials.secretKey,
              host: new URL(base).host,
              path,
              query: fallbackQuery,
              timestamp: new Date().toISOString().replace(/\.\d{3}Z$/, 'Z'),
              nonce: crypto.randomUUID(),
            })
          : null;
        const fallbackUrl = `${base}${path}?${new URLSearchParams(fallbackQuery).toString()}`;
        res = await this.fetchFn(fallbackUrl, {
          method: 'GET',
          headers: (signedFallback?.headers ?? headers) as Record<string, string>,
        });
      }

      if (res.status === 404) {
        const legacyPath = `/api/v1/paper/orders/by-client/${encodeURIComponent(clientOrderId)}`;
        const legacyUrl = `${base}${legacyPath}`;
        res = await this.fetchFn(legacyUrl, {
          method: 'GET',
          headers: this.getHeaders(credentials, 'GET', legacyPath),
        });
      }

      if (res.status === 404) {
        return {
          clientOrderId,
          status: 'UNKNOWN',
          filledQuantity: 0,
          errorMessage: 'Orden no encontrada en Webull por clientOrderId',
          rawStatus: '404',
        };
      }

      if (!res.ok) {
        return {
          clientOrderId,
          status: 'UNKNOWN',
          filledQuantity: 0,
          errorMessage: `Webull status query failed (HTTP ${res.status})`,
          rawStatus: String(res.status),
        };
      }

      const raw = (await res.json()) as any;
      let orderRecord: any;
      if (Array.isArray(raw?.orders) && raw.orders.length > 0) {
        orderRecord = raw.orders[0];
      } else if (Array.isArray(raw?.data) && raw.data.length > 0) {
        orderRecord = raw.data[0];
      } else if (raw?.data && typeof raw.data === 'object' && !Array.isArray(raw.data)) {
        orderRecord = raw.data;
      } else {
        orderRecord = raw;
      }

      const wbStatus = String(orderRecord.status ?? orderRecord.order_status ?? '').toLowerCase();

      let status: BrokerOrderStatusResult['status'] = 'UNKNOWN';
      if (wbStatus === 'filled') status = 'FILLED';
      else if (wbStatus === 'canceled' || wbStatus === 'cancelled') status = 'CANCELLED';
      else if (wbStatus === 'rejected' || wbStatus === 'failed') status = 'REJECTED';
      else if (wbStatus === 'new' || wbStatus === 'accepted' || wbStatus === 'pending_new' || wbStatus === 'submitted' || wbStatus === 'pending') status = 'ACCEPTED';
      else if (wbStatus === 'partially_filled' || wbStatus === 'partial_filled') status = 'PARTIALLY_FILLED';

      const rawQty = orderRecord.filled_quantity ?? orderRecord.filled_qty ?? orderRecord.quantity_filled ?? orderRecord.filled;
      const filledQty = rawQty != null && rawQty !== '' ? Math.floor(Number(rawQty)) : 0;

      const rawPrice = orderRecord.filled_price ?? orderRecord.filled_avg_price ?? orderRecord.avg_price ?? orderRecord.price;
      const filledAvgPriceCents = rawPrice != null && rawPrice !== '' ? decimalStringToCents(String(rawPrice)) : undefined;

      const resolvedBrokerOrderId = orderRecord.order_id ?? orderRecord.id ?? orderRecord.orderId ?? undefined;
      if (resolvedBrokerOrderId) {
        this.orderIdToClientOrderId.set(String(resolvedBrokerOrderId), webullClientOrderId);
      }

      return {
        clientOrderId,
        status,
        provenance: 'BROKER_RESPONSE',
        brokerOrderId: resolvedBrokerOrderId ? String(resolvedBrokerOrderId) : undefined,
        filledQuantity: Number.isSafeInteger(filledQty) ? filledQty : 0,
        filledAvgPriceCents,
        rawStatus: orderRecord.status ?? orderRecord.order_status,
      };
    } catch (err: any) {
      return {
        clientOrderId,
        status: 'UNKNOWN',
        filledQuantity: 0,
        errorMessage: `Webull getOrderStatus error de red: ${err?.message ?? 'unknown'}`,
      };
    }
  }

  async cancelOrder(
    brokerOrderId: string,
    credentials: BrokerCredentials,
    clientOrderId?: string
  ): Promise<boolean> {
    const base = this.resolveBaseUrl(credentials);
    const path = '/trading/orders/cancel';
    const url = `${base}${path}`;

    try {
      const accountId = await this.resolveTradingAccountId(credentials);
      const rawClientOrderId =
        clientOrderId ||
        (credentials as any).clientOrderId ||
        this.orderIdToClientOrderId.get(brokerOrderId) ||
        this.clientOrderMap.get(brokerOrderId);

      const effectiveClientOrderId = rawClientOrderId
        ? (this.clientOrderMap.get(rawClientOrderId) || sanitizeWebullClientOrderId(rawClientOrderId))
        : sanitizeWebullClientOrderId(brokerOrderId);

      const payload: Record<string, string> = {
        account_id: String(accountId),
        client_order_id: String(effectiveClientOrderId),
      };
      if (brokerOrderId && brokerOrderId !== effectiveClientOrderId) {
        payload.order_id = String(brokerOrderId);
      }

      let headers: Record<string, string>;
      if (credentials.apiKey && credentials.secretKey) {
        const signed = signWebullRequest({
          appKey: credentials.apiKey,
          appSecret: credentials.secretKey,
          host: new URL(base).host,
          path,
          query: {},
          body: payload,
          timestamp: new Date().toISOString().replace(/\.\d{3}Z$/, 'Z'),
          nonce: crypto.randomUUID(),
        });
        headers = signed.headers as Record<string, string>;
      } else {
        headers = this.getHeaders(credentials, 'POST', path);
      }

      const res = await this.fetchFn(url, {
        method: 'POST',
        headers,
        body: JSON.stringify(payload),
      });
      if (res.status === 404) {
        const legacyPath = `/api/v1/paper/orders/${encodeURIComponent(brokerOrderId)}`;
        const legacyRes = await this.fetchFn(`${base}${legacyPath}`, {
          method: 'DELETE',
          headers: this.getHeaders(credentials, 'DELETE', legacyPath),
        });
        return legacyRes.status === 204 || legacyRes.status === 200;
      }
      return res.status === 204 || res.status === 200 || res.ok;
    } catch {
      return false;
    }
  }

  /** Lista CRUDA de posiciones (incluye opciones y cualquier instrumento) para verificar capacidad. Solo lectura. */
  async readRawPositions(credentials: BrokerCredentials): Promise<any[]> {
    const accountId = await this.resolveTradingAccountId(credentials);
    let raw: any;
    try { raw = await this.readAccountData('/trading/assets/positions/list', { account_id: String(accountId) }, credentials); }
    catch { raw = await this.readAccountData('/trading/positions/list', { account_id: String(accountId) }, credentials); }
    // Forma desconocida ⇒ error: un put corto en una forma no reconocida no puede leerse como «sin posiciones».
    const list = [raw, raw?.positions, raw?.data, raw?.items, raw?.data?.positions, raw?.data?.items].find(Array.isArray);
    if (!list) throw new Error('Webull: forma de respuesta de posiciones no reconocida');
    return list;
  }

  /** Lista CRUDA de órdenes (todas, con su estado original). Solo lectura. */
  async readRawOrders(credentials: BrokerCredentials): Promise<any[]> {
    const accountId = await this.resolveTradingAccountId(credentials);
    // Ruta oficial de órdenes abiertas (Webull OpenAPI): GET /trading/orders/open-orders/list. Desde 2026-09-05 pagina por cursor
    // (`{ data, pagination_key }`). Forma desconocida, cursor que no avanza o demasiadas páginas ⇒ error (nunca «sin órdenes»).
    const MAX_PAGES = 20;
    const all: any[] = [];
    let key: string | undefined;
    for (let page = 0; page < MAX_PAGES; page++) {
      const raw = await this.readAccountData('/trading/orders/open-orders/list', { account_id: String(accountId), ...(key ? { pagination_key: key } : {}) }, credentials);
      const list = [raw, raw?.orders, raw?.data, raw?.items, raw?.data?.orders, raw?.data?.items].find(Array.isArray);
      if (!list) throw new Error('Webull: forma de respuesta de órdenes abiertas no reconocida');
      all.push(...list);
      const next = raw && !Array.isArray(raw) && typeof raw === 'object' ? raw.pagination_key : undefined;
      if (next === undefined || next === null || next === '') return all;
      if (typeof next !== 'string' || next === key) throw new Error('Webull: cursor de paginación de órdenes abiertas no válido');
      key = next;
    }
    throw new Error('Webull: demasiadas páginas de órdenes abiertas');
  }

  /** Posiciones de acciones del subyacente para validación de Covered Calls y ventas spot. */
  async getPositions(credentials: BrokerCredentials): Promise<{ provenance: 'BROKER_RESPONSE'; positions: BrokerPosition[] }> {
    const accountId = await this.resolveTradingAccountId(credentials);
    let raw: any;
    try {
      // Ruta oficial documentada en Webull OpenAPI: GET /trading/assets/positions/list
      raw = await this.readAccountData('/trading/assets/positions/list', { account_id: String(accountId) }, credentials);
    } catch {
      // Fallback a ruta secundaria si el entorno sandbox responde en /trading/positions/list
      raw = await this.readAccountData('/trading/positions/list', { account_id: String(accountId) }, credentials);
    }
    const list = Array.isArray(raw) ? raw : Array.isArray(raw?.positions) ? raw.positions : Array.isArray(raw?.data) ? raw.data : [];
    const positions: BrokerPosition[] = [];
    for (const item of list) {
      // Exigir explícitamente clase compatible con acciones (EQUITY o STOCK); descartar vacío, ausente o desconocido
      const instrumentType = String(item.instrument_type || item.asset_type || item.secType || '').toUpperCase();
      if (instrumentType !== 'EQUITY' && instrumentType !== 'STOCK') {
        continue;
      }
      const sym = item.symbol || item.ticker?.symbol;
      const qty = Number(item.position ?? item.quantity ?? item.qty ?? 0);
      if (typeof sym === 'string' && sym && Number.isFinite(qty) && qty > 0) {
        positions.push({ symbol: sym.toUpperCase(), quantity: Math.floor(qty) });
      }
    }
    return { provenance: 'BROKER_RESPONSE', positions };
  }

  async listOrders(credentials: BrokerCredentials): Promise<{ provenance: 'BROKER_RESPONSE'; orders: BrokerListedOrder[] }> {
    const accountId = await this.resolveTradingAccountId(credentials);
    const raw = await this.readAccountData('/trading/orders/list', { account_id: String(accountId) }, credentials);
    const list = Array.isArray(raw) ? raw : Array.isArray(raw?.orders) ? raw.orders : Array.isArray(raw?.data) ? raw.data : [];
    const orders: BrokerListedOrder[] = [];
    for (const item of list) {
      if (item.order_id || item.orderId) {
        orders.push({
          brokerOrderId: String(item.order_id || item.orderId),
          symbol: item.symbol || item.ticker?.symbol,
          status: String(item.status || 'UNKNOWN'),
          filledQuantity: Number(item.filled_quantity ?? item.filledQty ?? 0),
        });
      }
    }
    return { provenance: 'BROKER_RESPONSE', orders };
  }
}
