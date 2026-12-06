import type { AccountEvidence } from '../features/confluence/coreProvider';
import type { Candle, BacktestAutoRequestInput, BacktestAutoResult, BacktestContractsResponse, BacktestRequestInput, BacktestResult, CoreResultDTO, IaCoreEvaluationRequest, IaConversationRequest, IaConversationResponse } from '@sixseven/contracts';
import { UNAVAILABLE_BALANCES } from '../types';
import type {
  AccountBalances,
  ChainCoverage,
  ChainStrikeRow,
  MarketFailure,
  OptionQuote,
  CspSimulationParams,
  CcSimulationParams,
  OrderIntentRecord,
  SimulationResultMetrics,
  DatastoreMode,
  BrokerType,
} from '../types';

export function getApiBaseUrl(): string {
  if (typeof window !== 'undefined') {
    const override = localStorage.getItem('SIXSEVEN_API_URL');
    if (override && override.trim()) {
      let clean = override.trim().replace(/\/$/, '');
      if (!clean.startsWith('http://') && !clean.startsWith('https://')) {
        clean = `https://${clean}`;
      }
      return clean.endsWith('/api/v2') ? clean : `${clean}/api/v2`;
    }
  }

  const metaEnv = (import.meta as any).env;
  let raw = metaEnv?.VITE_API_URL ? String(metaEnv.VITE_API_URL).trim() : '';

  if (raw) {
    let clean = raw.replace(/\/$/, '');
    if (!clean.includes('.') && !clean.includes('localhost') && !clean.startsWith('/')) {
      clean = `${clean}.onrender.com`;
    }
    if (!clean.startsWith('http://') && !clean.startsWith('https://') && !clean.startsWith('/')) {
      clean = `https://${clean}`;
    }
    return clean.endsWith('/api/v2') ? clean : `${clean}/api/v2`;
  }

  // Render cloud auto-detection
  if (typeof window !== 'undefined' && window.location.hostname.endsWith('.onrender.com')) {
    const currentHost = window.location.hostname;
    const apiHost = currentHost.replace('sixseven-options-ui', 'sixseven-options-api');
    return `https://${apiHost}/api/v2`;
  }

  return '/api/v2';
}

export function setApiBaseUrlOverride(url: string | null): void {
  if (typeof window !== 'undefined') {
    if (!url || !url.trim()) {
      localStorage.removeItem('SIXSEVEN_API_URL');
    } else {
      let clean = url.trim().replace(/\/$/, '');
      if (!clean.startsWith('http://') && !clean.startsWith('https://')) {
        clean = `https://${clean}`;
      }
      localStorage.setItem('SIXSEVEN_API_URL', clean);
    }
  }
}

export type CoreFeed = { status: 'OK'; source: string; observedAt: string; payload: Record<string, unknown> } | { status: 'UNAVAILABLE'; reasonCode: string; message: string };
export interface CoreFeedsResponse {
  FUNDAMENTAL: CoreFeed;
  INSTITUCIONAL: CoreFeed;
  NOTICIAS: CoreFeed;
  /** INS-04 por contrato (hasta 20 sesiones previas, con su cobertura declarada); `null` si la petición no indicó contrato. */
  OPTION_VOLUME_HISTORY: CoreFeed | null;
  parameters: { lookbackHours: number; freshnessLimitSeconds: number };
}

export interface AccountAnalysisRead {
  evidence: AccountEvidence;
  portfolio: { ownedShares: number | null; committedShares: number | null; averageCostPerShare: number | null; freeCash: number | null };
  limitations: string[];
  source: string;
  observedAt: string;
}

/**
 * [EPC-UI-01] Causa clasificada de una lectura de evidencia de análisis fallida. Se deriva del estado HTTP y del código
 * de la respuesta; nunca contiene tokens, credenciales ni el cuerpo devuelto por el broker.
 */
export type AccountAnalysisFailureKind =
  | 'SERVER_WITHOUT_SESSION_SIGNING' | 'SESSION_MISSING_OR_EXPIRED' | 'FORBIDDEN' | 'INVALID_REQUEST'
  | 'ACCOUNT_NOT_FOUND' | 'CONFLICT' | 'BROKER_WITHOUT_READER' | 'BROKER_UNAVAILABLE' | 'INVALID_RESPONSE'
  | 'NETWORK' | 'UNKNOWN';
export type AccountAnalysisResult =
  | { ok: true; data: AccountAnalysisRead }
  | { ok: false; kind: AccountAnalysisFailureKind; status?: number; code?: string };

/** Clasificación pura de una respuesta no válida de `GET /auth/accounts/:id/analysis-evidence`. */
export function classifyAccountAnalysisFailure(status: number, code: string | undefined): AccountAnalysisFailureKind {
  // Sin SESSION_SIGNING_KEY el guardia de llamante exige el correo declarado y responde 400 sin código; el controlador
  // responde 401 AUTH_REQUIRED a un llamante no verificado. Con clave, el guardia responde 401 sin código.
  if (status === 400) return code ? 'INVALID_REQUEST' : 'SERVER_WITHOUT_SESSION_SIGNING';
  if (status === 401) return code === 'AUTH_REQUIRED' ? 'SERVER_WITHOUT_SESSION_SIGNING' : 'SESSION_MISSING_OR_EXPIRED';
  if (status === 403) return 'FORBIDDEN';
  if (status === 404) return 'ACCOUNT_NOT_FOUND';
  if (status === 409) return 'CONFLICT';
  if (status === 422) return code === 'ANALYSIS_BROKER_NOT_SUPPORTED' ? 'BROKER_WITHOUT_READER' : 'INVALID_REQUEST';
  if (status === 503) return 'BROKER_UNAVAILABLE';
  if (status >= 200 && status < 300) return 'INVALID_RESPONSE';
  return 'UNKNOWN';
}

export type BacktestCallError = { status: 'ERROR'; message: string };

export class ApiClient {
  private datastore: DatastoreMode;
  private broker: BrokerType;

  get apiBase(): string {
    return getApiBaseUrl();
  }

  private activeApiKey: string = '';
  /** Token de sesión firmado del backend (solo rutas privadas: cuentas, órdenes). Nunca en datos de mercado. */
  private accessToken: string = this.restoreAccessToken();
  private activeSecretKey: string = '';

  constructor(datastore: DatastoreMode = 'POSTGRES_SUPABASE', broker: BrokerType = 'ALPACA_PAPER') {
    this.datastore = datastore;
    this.broker = broker;
  }

  setDatastore(ds: DatastoreMode) {
    this.datastore = ds;
  }

  setBroker(b: BrokerType) {
    this.broker = b;
  }

  setActiveCredentials(apiKey: string, secretKey: string) {
    this.activeApiKey = apiKey;
    this.activeSecretKey = secretKey;
  }

  private restoreAccessToken(): string {
    try { return globalThis.sessionStorage?.getItem('ss_access_token') ?? ''; } catch { return ''; }
  }

  setAccessToken(token: string): void {
    this.accessToken = token;
    try { token ? globalThis.sessionStorage?.setItem('ss_access_token', token) : globalThis.sessionStorage?.removeItem('ss_access_token'); } catch { /* sin almacenamiento */ }
  }

  private headers(): Record<string, string> {
    const h: Record<string, string> = {
      'Content-Type': 'application/json',
      'X-Datastore-Mode': this.datastore,
      'X-Broker-Target': this.broker,
    };
    if (this.accessToken) h['Authorization'] = `Bearer ${this.accessToken}`;
    if (this.activeApiKey) {
      h['APCA-API-KEY-ID'] = this.activeApiKey;
      h['x-api-key'] = this.activeApiKey;
      h['x-app-key'] = this.activeApiKey;
    }
    if (this.activeSecretKey) {
      h['APCA-API-SECRET-KEY'] = this.activeSecretKey;
      h['x-api-secret'] = this.activeSecretKey;
    }
    return h;
  }

  // Datos de mercado y catálogos son generales: no enviar credenciales
  // privadas de cuentas de broker en estas solicitudes.
  private marketHeaders(): Record<string, string> {
    return {
      'Content-Type': 'application/json',
      'X-Datastore-Mode': this.datastore,
    };
  }

  // Solicitudes del Core IA (evaluación y conversación): no transportar
  // credenciales privadas de brokers (APCA-API-KEY-ID, x-api-key, etc.).
  // Solo se incluye el token de sesión de la plataforma SIXSEVEN si existe.
  private iaHeaders(): Record<string, string> {
    const h: Record<string, string> = {
      'Content-Type': 'application/json',
      'X-Datastore-Mode': this.datastore,
    };
    if (this.accessToken) h['Authorization'] = `Bearer ${this.accessToken}`;
    return h;
  }

  private async parseResponse(res: Response): Promise<{ ok: boolean; status: number; data: any; message?: string }> {
    const text = await res.text().catch(() => '');
    if (!text) {
      return {
        ok: false,
        status: res.status,
        data: null,
        message: `El backend (${this.apiBase}) no devolvió contenido (HTTP ${res.status}). Comprueba que el servicio API esté activo en Render.`,
      };
    }
    try {
      const json = JSON.parse(text);
      return { ok: res.ok, status: res.status, data: json };
    } catch {
      return {
        ok: false,
        status: res.status,
        data: null,
        message: text.slice(0, 200) || `Error parseando respuesta HTTP ${res.status}`,
      };
    }
  }

  async registerUser(email: string, passwordPlain: string, displayName: string): Promise<{ success: boolean; message: string; data?: any }> {
    try {
      const res = await fetch(`${this.apiBase}/auth/register`, {
        method: 'POST',
        headers: this.headers(),
        body: JSON.stringify({ email, password: passwordPlain, displayName }),
      });
      const parsed = await this.parseResponse(res);
      if (parsed.ok && parsed.data?.status === 'success') {
        const d = parsed.data.data;
        const pgMsg = d.pgSuccess ? 'PostgreSQL (Supabase)' : 'PostgreSQL no respondió';
        const mongoMsg = d.mongoSuccess ? 'MongoDB Atlas' : 'MongoDB no respondió';
        return {
          success: true,
          message: `¡Registro simultáneo exitoso! Persistido en: ${pgMsg} y ${mongoMsg} (Global ID: ${d.globalUserId.slice(0, 8)}...)`,
          data: d,
        };
      }
      return { success: false, message: parsed.data?.error?.message || parsed.message || 'Error en el servidor al registrar' };
    } catch (err: any) {
      return { success: false, message: err.message || 'Error de conexión con el servidor' };
    }
  }

  async loginUser(
    email: string,
    passwordPlain: string,
    chosenDatastore: DatastoreMode,
    chosenBroker: BrokerType
  ): Promise<{ success: boolean; message: string; user?: any; token?: string }> {
    try {
      const res = await fetch(`${this.apiBase}/auth/login`, {
        method: 'POST',
        headers: this.headers(),
        body: JSON.stringify({ email, password: passwordPlain, chosenDatastore, chosenBroker }),
      });
      const parsed = await this.parseResponse(res);
      if (parsed.ok && parsed.data?.status === 'success') {
        if (typeof parsed.data.data?.accessToken === 'string') this.setAccessToken(parsed.data.data.accessToken);
        return {
          success: true,
          message: parsed.data.data?.message || 'Sesión iniciada con éxito',
          user: parsed.data.data?.user,
          token: parsed.data.data?.token,
        };
      }
      return { success: false, message: parsed.data?.error?.message || parsed.message || 'Credenciales inválidas o servidor inalcanzable' };
    } catch (err: any) {
      return { success: false, message: err.message || 'Error de conexión con el servidor' };
    }
  }

  async getUserBrokerAccounts(email: string): Promise<any[]> {
    try {
      const res = await fetch(`${this.apiBase}/auth/accounts?email=${encodeURIComponent(email)}`, {
        headers: this.headers(),
      });
      if (res.ok) {
        const json = await res.json();
        return json.data || [];
      }
    } catch (err: any) {
      console.warn('Error fetching broker accounts:', err);
    }
    return [];
  }

  async addBrokerAccount(payload: {
    email: string;
    broker: string;
    accountNumber: string;
    alias: string;
    environment?: string;
    apiKey?: string;
    secretKey?: string;
    totalCashUSD?: number;
  }): Promise<{ success: boolean; account?: any; message: string }> {
    try {
      const res = await fetch(`${this.apiBase}/auth/accounts`, {
        method: 'POST',
        headers: this.headers(),
        body: JSON.stringify(payload),
      });
      const json = await res.json();
      if (res.ok && json.status === 'success') {
        return { success: true, account: json.data, message: 'Cuenta vinculada exitosamente' };
      }
      return { success: false, message: json.error?.message || 'Error al agregar cuenta' };
    } catch (err: any) {
      return { success: false, message: err.message || 'Error de red' };
    }
  }

  async deleteBrokerAccount(accountId: string, email: string): Promise<{ success: boolean; message: string }> {
    try {
      const res = await fetch(`${this.apiBase}/auth/accounts/${accountId}?email=${encodeURIComponent(email)}`, {
        method: 'DELETE',
        headers: this.headers(),
      });
      const json = await res.json();
      if (res.ok) {
        return { success: true, message: 'Cuenta eliminada' };
      }
      return { success: false, message: json.error?.message || 'Error al eliminar cuenta' };
    } catch (err: any) {
      return { success: false, message: err.message || 'Error de red' };
    }
  }

  async verifyBrokerAccount(accountId: string, channel?: 'TWS' | 'GATEWAY'): Promise<{ success: boolean; data?: any; message?: string }> {
    try {
      const res = await fetch(`${this.apiBase}/auth/accounts/${encodeURIComponent(accountId)}/verify`, {
        method: 'POST',
        headers: this.headers(),
        body: JSON.stringify(channel ? { channel } : {}),
      });
      const json = await res.json().catch(() => ({}));
      if (res.ok && json.status === 'success') {
        return { success: true, data: json.data, message: 'Cuenta y saldo verificados con el broker.' };
      }
      return { success: false, message: json.error?.message || json.message || 'No se pudo verificar el saldo con el broker.' };
    } catch (err: any) {
      return { success: false, message: err.message || 'Error de red al verificar cuenta' };
    }
  }

  async detectWebullAccount(appKey: string, appSecret: string): Promise<{ success: boolean; data?: any; message: string }> {
    try {
      const res = await fetch(`${this.apiBase}/brokers/webull/detect-account`, {
        method: 'POST',
        headers: this.headers(),
        body: JSON.stringify({ appKey, appSecret }),
      });
      const json = await res.json();
      if (res.ok && json.status === 'success') {
        return { success: true, data: json.data, message: json.data.message || 'Credenciales validadas en Webull Sandbox' };
      }
      return { success: false, message: json.error?.message || 'Error validando Webull Sandbox' };
    } catch (err: any) {
      return { success: false, message: err.message || 'Error de conexión con el backend' };
    }
  }

  async detectIbkrAccount(params: {
    channel: 'TWS' | 'GATEWAY';
    accountNumber?: string;
    host?: string;
    port?: number;
    gatewayUrl?: string;
    apiKey?: string;
    secretKey?: string;
  }): Promise<{ success: boolean; data?: any; message: string }> {
    try {
      const res = await fetch(`${this.apiBase}/brokers/ibkr/detect-account`, {
        method: 'POST',
        headers: this.headers(),
        body: JSON.stringify(params),
      });
      const json = await res.json();
      if (res.ok && json.status === 'success') {
        return {
          success: true,
          data: json.data,
          message: `Cuenta IBKR detectada: ${json.data.accountNumber} ($${Number(json.data.totalCashUSD).toLocaleString()} USD)`,
        };
      }
      return { success: false, message: json.error?.message || 'Error detectando cuenta en Interactive Brokers' };
    } catch (err: any) {
      return { success: false, message: err.message || 'Error de conexión con el backend' };
    }
  }

  async seedDemoAccounts(email: string, datastore: string): Promise<{ success: boolean; accounts?: any[]; message: string }> {
    try {
      const res = await fetch(`${this.apiBase}/auth/seed-demo-accounts`, {
        method: 'POST',
        headers: this.headers(),
        body: JSON.stringify({ email, datastore }),
      });
      const json = await res.json();
      if (res.ok && json.status === 'success' && json.data?.success !== false) {
        return { success: true, accounts: json.data.accounts, message: json.data.message };
      }
      return { success: false, message: json.data?.message || json.error?.message || 'Error sembrando cuentas demo' };
    } catch (err: any) {
      return { success: false, message: err.message || 'Error de conexión' };
    }
  }

  async getMarketCapabilitiesResult(): Promise<{ success: boolean; data: any[]; message?: string }> {
    try {
      const response = await fetch(`${this.apiBase}/market/capabilities`, {
        headers: this.marketHeaders(),
      });
      const body = await response.json().catch(() => null);
      if (response.ok && body?.status === 'success' && Array.isArray(body.data)) {
        return { success: true, data: body.data };
      }
      return { success: false, data: [], message: body?.error?.message || 'No fue posible consultar capacidades en la base activa.' };
    } catch {
      return { success: false, data: [], message: 'No fue posible conectar con la API.' };
    }
  }

  async getMarketDataProvidersResult(): Promise<{ success: boolean; data: any[]; message?: string }> {
    try {
      const response = await fetch(`${this.apiBase}/market/providers`, {
        headers: this.marketHeaders(),
      });
      const body = await response.json().catch(() => null);
      if (response.ok && body?.status === 'success' && Array.isArray(body.data)) {
        return { success: true, data: body.data };
      }
      return { success: false, data: [], message: body?.error?.message || 'No fue posible consultar proveedores en la base activa.' };
    } catch {
      return { success: false, data: [], message: 'No fue posible conectar con la API.' };
    }
  }

  // Compatibilidad con los consumidores anteriores que esperan solo un arreglo.
  async getMarketCapabilities(): Promise<any[]> {
    const result = await this.getMarketCapabilitiesResult();
    return result.success ? result.data : [];
  }

  async setActiveCapabilityProvider(capability: string, providerCode: string): Promise<{ success: boolean; message: string }> {
    try {
      const res = await fetch(`${this.apiBase}/market/capabilities/active`, {
        method: 'POST',
        headers: this.marketHeaders(),
        body: JSON.stringify({ capability, providerCode }),
      });
      const json = await res.json();
      if (res.ok && json.status === 'success') {
        return { success: true, message: json.data.message || 'Proveedor activo actualizado sin fallback silencioso' };
      }
      return { success: false, message: json.error?.message || 'Error al actualizar proveedor' };
    } catch (err: any) {
      return { success: false, message: err.message || 'Error de red' };
    }
  }

  async updateProviderCredentials(
    code: string,
    credentials: { apiKey?: string; secretKey?: string; baseUrl?: string; contact?: string; operatorAuthorized?: boolean }
  ): Promise<{
    success: boolean;
    message: string;
    reasonCode?: string;
    verified?: boolean;
    contactStatus?: string;
    operatorAuthorized?: boolean;
    keyVerified?: boolean | null;
  }> {
    try {
      const res = await fetch(`${this.apiBase}/market/providers/${encodeURIComponent(code)}/credentials`, {
        method: 'POST',
        headers: this.marketHeaders(),
        body: JSON.stringify(credentials),
      });
      const json = await res.json();
      if (res.ok && json.status === 'success') {
        return {
          success: true,
          message: json.data?.message || 'Credenciales validadas y guardadas en la base de datos activa.',
          verified: json.data?.verified ?? true,
          contactStatus: json.data?.contactStatus,
          operatorAuthorized: json.data?.operatorAuthorized,
          keyVerified: json.data?.keyVerified,
        };
      }
      return {
        success: false,
        message: json.error?.message || 'Error al actualizar credenciales.',
        reasonCode: json.error?.reasonCode || 'VALIDATION_FAILED',
        verified: json.error?.verified ?? false,
      };
    } catch (err: any) {
      return {
        success: false,
        message: err?.message || 'Error de red al actualizar credenciales.',
        reasonCode: 'NETWORK_ERROR',
        verified: false,
      };
    }
  }

  async getAccountBalances(accountRef?: string): Promise<AccountBalances> {
    // P0: sin cuenta no hay consulta ni cifra inventada.
    if (!accountRef) return { ...UNAVAILABLE_BALANCES };
    try {
      const res = await fetch(`${this.apiBase}/accounts/${accountRef}/cash`, {
        headers: this.headers(),
      });
      if (res.ok) {
        const json = await res.json();
        if (typeof json.data?.totalCashCents !== 'number') return { ...UNAVAILABLE_BALANCES };
        const total = json.data.totalCashCents / 100;
        const reserved = (json.data?.reservedCollateralCents ?? 0) / 100;
        const free = (json.data?.availableFreeCashCents ?? json.data?.freeCashCents ?? (total * 100 - reserved * 100)) / 100;
        return {
          totalCashUSD: total,
          reservedCollateralUSD: reserved,
          freeBuyingPowerUSD: free,
          currency: 'USD',
          updatedAt: new Date().toISOString(),
        };
      }
    } catch {
      // servidor no disponible: se informa saldo no disponible, nunca una cifra por defecto
    }
    return { ...UNAVAILABLE_BALANCES };
  }

  async getAccountLedger(accountRef: string = 'a0eebc99-9c0b-4ef8-bb6d-6bb9bd380a11'): Promise<any[]> {
    try {
      const res = await fetch(`${this.apiBase}/accounts/${accountRef}/ledger`, {
        headers: this.headers(),
      });
      if (res.ok) {
        const json = await res.json();
        return Array.isArray(json.data) ? json.data : [];
      }
    } catch {}
    return [];
  }

  async calculateSimulation(params: CspSimulationParams | CcSimulationParams, strategy: 'CASH_SECURED_PUT' | 'COVERED_CALL'): Promise<SimulationResultMetrics> {
    try {
      const body = strategy === 'CASH_SECURED_PUT'
        ? {
            strategyType: 'CASH_SECURED_PUT',
            symbol: params.underlyingSymbol,
            underlyingPriceCents: Math.round(params.spotPrice * 100),
            strikeCents: Math.round(params.strikePrice * 100),
            premiumPerShareCents: Math.round(params.premiumPerShare * 100),
            contractsCount: params.contracts,
            daysToExpiration: params.daysToExpiration,
          }
        : {
            strategyType: 'COVERED_CALL',
            symbol: params.underlyingSymbol,
            underlyingPriceCents: Math.round(params.spotPrice * 100),
            strikeCents: Math.round(params.strikePrice * 100),
            premiumPerShareCents: Math.round(params.premiumPerShare * 100),
            contractsCount: params.contracts,
            daysToExpiration: params.daysToExpiration,
            sharesCostBasisCents: Math.round(params.spotPrice * 100),
          };

      const res = await fetch(`${this.apiBase}/simulations/calculate`, {
        method: 'POST',
        headers: this.headers(),
        body: JSON.stringify(body),
      });

      if (res.ok) {
        const json = await res.json();
        const d = json.data;
        if (strategy === 'CASH_SECURED_PUT') {
          return {
            strategyType: 'CASH_SECURED_PUT',
            underlyingSymbol: d.symbol,
            strikePrice: d.strikeCents / 100,
            contracts: d.contractsCount,
            daysToExpiration: d.daysToExpiration,
            collateralOrCoverage: {
              requiredCollateralUSD: (d.requiredCollateralCents ?? 0) / 100,
              sharesRequired: (d.contractsCount ?? 1) * 100,
              isFullyCovered: true,
            },
            grossPremiumUSD: (d.grossPremiumCents ?? 0) / 100,
            returnOnCapitalPercent: (d.returnOnCollateralBasisPoints ?? 0) / 100,
            annualizedReturnPercent: (d.annualizedReturnBasisPoints ?? 0) / 100,
            otmBufferPercent: (d.bufferPercentageBasisPoints ?? 0) / 100,
            breakEvenUSD: (d.breakEvenPriceCents ?? 0) / 100,
            assignedEffectivePurchasePriceUSD: (d.breakEvenPriceCents ?? 0) / 100,
            maxProfitUSD: (d.grossPremiumCents ?? 0) / 100,
            maxLossUSD: ((d.requiredCollateralCents ?? 0) - (d.grossPremiumCents ?? 0)) / 100,
          };
        } else {
          return {
            strategyType: 'COVERED_CALL',
            underlyingSymbol: d.symbol,
            strikePrice: d.strikeCents / 100,
            contracts: d.contractsCount,
            daysToExpiration: d.daysToExpiration,
            collateralOrCoverage: {
              sharesOwned: (params as CcSimulationParams).sharesOwned ?? ((d.contractsCount ?? 1) * 100),
              sharesRequired: (d.contractsCount ?? 1) * 100,
              isFullyCovered: true,
            },
            grossPremiumUSD: (d.grossPremiumCents ?? 0) / 100,
            returnOnCapitalPercent: (d.returnIfAssignedBasisPoints ?? 0) / 100,
            annualizedReturnPercent: (d.annualizedReturnIfAssignedBasisPoints ?? 0) / 100,
            otmBufferPercent: 0,
            breakEvenUSD: (d.breakEvenPriceCents ?? 0) / 100,
            assignedEffectivePurchasePriceUSD: (d.sharesCostBasisCents ?? 0) / 100,
            maxProfitUSD: (d.maxProfitCents ?? 0) / 100,
            maxLossUSD: (d.maxLossCents ?? 0) / 100,
          };
        }
      }
    } catch {
      // Local pure fallback calculation if backend connection in dev mode
    }

    // Pure local formula (mirrors @sixseven/quant-core)
    const contracts = params.contracts;
    const strike = params.strikePrice;
    const premium = params.premiumPerShare;
    const spot = params.spotPrice;
    const dte = params.daysToExpiration;

    if (strategy === 'CASH_SECURED_PUT') {
      const requiredCollateral = strike * 100 * contracts;
      const grossPremium = premium * 100 * contracts;
      const roc = requiredCollateral > 0 ? (grossPremium / requiredCollateral) * 100 : 0;
      const apr = dte > 0 ? roc * (365 / dte) : 0;
      const otm = spot > 0 ? ((spot - strike) / spot) * 100 : 0;
      const breakEven = strike - premium;

      return {
        strategyType: 'CASH_SECURED_PUT',
        underlyingSymbol: params.underlyingSymbol,
        strikePrice: strike,
        contracts,
        daysToExpiration: dte,
        collateralOrCoverage: { requiredCollateralUSD: requiredCollateral },
        grossPremiumUSD: grossPremium,
        returnOnCapitalPercent: Number(roc.toFixed(2)),
        annualizedReturnPercent: Number(apr.toFixed(2)),
        otmBufferPercent: Number(otm.toFixed(2)),
        breakEvenUSD: Number(breakEven.toFixed(2)),
        assignedEffectivePurchasePriceUSD: Number((strike - premium).toFixed(2)),
        maxProfitUSD: grossPremium,
        maxLossUSD: requiredCollateral - grossPremium,
      };
    } else {
      const sharesRequired = contracts * 100;
      const sharesOwned = (params as CcSimulationParams).sharesOwned ?? sharesRequired;
      const grossPremium = premium * 100 * contracts;
      const capitalBase = spot * sharesRequired;
      const roc = capitalBase > 0 ? (grossPremium / capitalBase) * 100 : 0;
      const apr = dte > 0 ? roc * (365 / dte) : 0;
      const otm = spot > 0 ? ((strike - spot) / spot) * 100 : 0;
      const breakEven = spot - premium;

      return {
        strategyType: 'COVERED_CALL',
        underlyingSymbol: params.underlyingSymbol,
        strikePrice: strike,
        contracts,
        daysToExpiration: dte,
        collateralOrCoverage: {
          sharesRequired,
          sharesOwned,
          isFullyCovered: sharesOwned >= sharesRequired,
        },
        grossPremiumUSD: grossPremium,
        returnOnCapitalPercent: Number(roc.toFixed(2)),
        annualizedReturnPercent: Number(apr.toFixed(2)),
        otmBufferPercent: Number(otm.toFixed(2)),
        breakEvenUSD: Number(breakEven.toFixed(2)),
        assignedEffectivePurchasePriceUSD: strike,
        maxProfitUSD: (strike - spot + premium) * 100 * contracts,
        maxLossUSD: (spot - premium) * 100 * contracts,
      };
    }
  }

  async getOrders(accountId?: string): Promise<OrderIntentRecord[]> {
    try {
      const url = accountId ? `${this.apiBase}/orders?accountId=${encodeURIComponent(accountId)}` : `${this.apiBase}/orders`;
      const res = await fetch(url, { headers: this.headers() });
      if (res.ok) {
        const json = await res.json();
        return (json.data ?? []).map((o: any) => ({
          id: o.id,
          clientIntentId: o.clientIntentId || o.clientOrderId || o.id,
          accountReference: o.accountReference || o.accountId,
          broker: o.broker,
          strategyType: o.strategyType,
          underlyingSymbol: o.underlyingSymbol || o.symbol,
          occSymbol: o.occSymbol || o.optionSymbol,
          side: o.side || o.orderAction,
          quantity: o.quantity || o.contractsCount || 1,
          limitPriceUSD: (o.limitPriceCents ?? 0) / 100,
          requiredCollateralUSD: (o.requiredCollateralCents ?? 0) / 100,
          status: o.status,
          brokerOrderId: o.brokerOrderId,
          filledQuantity: o.filledQuantity ?? 0,
          filledPriceUSD: o.filledPriceCents ? o.filledPriceCents / 100 : undefined,
          // Solo un FILLED con cantidad ejecutada está contabilizado; ACCEPTED no es un fill.
          reconciledFill: o.reconciledFill ?? (o.status === 'FILLED' && Number(o.filledQuantity ?? 0) > 0),
          errorReason: o.errorReason || o.lastErrorMessage,
          createdAt: o.createdAt,
          updatedAt: o.updatedAt,
        }));
      }
    } catch {
      // Fallback
    }
    return [];
  }

  async submitOrder(order: {
    clientOrderId?: string;
    clientIntentId?: string;
    accountId?: string;
    accountReference?: string;
    broker: BrokerType;
    strategyType: 'CASH_SECURED_PUT' | 'COVERED_CALL';
    symbol?: string;
    underlyingSymbol?: string;
    optionSymbol?: string;
    occSymbol?: string;
    orderAction?: 'SELL_TO_OPEN' | 'BUY_TO_CLOSE';
    side?: 'SELL_TO_OPEN' | 'BUY_TO_CLOSE';
    contractsCount?: number;
    quantity?: number;
    limitPriceUSD?: number;
    limitPriceCents?: number;
    strikePriceUSD?: number;
    strikeCents?: number;
    orderType?: string;
    autoSubmit?: boolean;
  }): Promise<{ success: boolean; data?: OrderIntentRecord; error?: string; status?: number }> {
    if(typeof navigator !== 'undefined' && navigator.onLine === false) return {success:false,error:'Sin conexión: no se permiten órdenes offline.',status:503};
    try {
      const brokerStr = String(order.broker || 'ALPACA').toUpperCase();
      const cleanBroker = brokerStr.includes('WEBULL') ? 'WEBULL' : brokerStr.includes('IBKR') ? 'IBKR' : 'ALPACA';
      const cId = order.clientOrderId || order.clientIntentId || `int-${Date.now()}-${Math.random().toString(36).substring(2, 7)}`;
      const sym = (order.symbol || order.underlyingSymbol || 'AAPL').toUpperCase().trim();
      const optSym = (order.optionSymbol || order.occSymbol || '').trim();
      const action = order.orderAction || order.side || 'SELL_TO_OPEN';
      const count = Number(order.contractsCount || order.quantity || 1);
      const strikeCents = order.strikeCents ?? (order.strikePriceUSD != null ? Math.round(order.strikePriceUSD * 100) : 0);
      const limitCents = order.limitPriceCents ?? (order.limitPriceUSD != null ? Math.round(order.limitPriceUSD * 100) : null);

      const res = await fetch(`${this.apiBase}/orders`, {
        method: 'POST',
        headers: this.headers(),
        body: JSON.stringify({
          clientOrderId: cId,
          clientIntentId: cId,
          accountId: order.accountId,
          accountReference: order.accountReference,
          broker: cleanBroker,
          strategyType: order.strategyType,
          symbol: sym,
          underlyingSymbol: sym,
          optionSymbol: optSym,
          occSymbol: optSym,
          orderAction: action,
          side: action,
          contractsCount: count,
          quantity: count,
          strikeCents,
          strikePriceCents: strikeCents,
          limitPriceCents: limitCents,
          orderType: order.orderType || 'LIMIT',
          autoSubmit: order.autoSubmit ?? true,
        }),
      });

      const json = await res.json();
      if (res.ok) {
        return { success: true, data: json.data };
      } else {
        return {
          success: false,
          error: json.error?.message || json.message || 'Error al procesar orden en broker',
          status: res.status,
        };
      }
    } catch (err: any) {
      return { success: false, error: err.message || 'Error de conexión con el backend' };
    }
  }

  /** Paso 1 de la orden en dos pasos: crea la intención (nunca transmite). El `clientOrderId` lo fija el llamador y se reutiliza en reintentos. */
  async createOrderIntent(order: {
    clientOrderId: string;
    accountId: string;
    broker: BrokerType;
    strategyType: 'CASH_SECURED_PUT' | 'COVERED_CALL' | 'SPOT_STOCK';
    symbol: string;
    optionSymbol?: string;
    orderAction: 'SELL_TO_OPEN' | 'BUY_TO_CLOSE' | 'BUY' | 'SELL';
    contractsCount: number;
    strikeCents: number;
    limitPriceCents: number | null;
    orderType?: string;
  }): Promise<{ success: boolean; data?: { id: string; status: string; clientOrderId: string }; error?: string; status?: number }> {
    return this.orderStep('/orders/intents', order);
  }

  /** Paso de revisión/confirmación: el servidor emite el resumen y un token de confirmación atado a la orden; no transmite. */
  async confirmOrderIntent(intentId: string): Promise<{ success: boolean; data?: { confirmationToken?: string; expiresInSeconds?: number; summary?: Record<string, unknown>; preflight?: unknown }; error?: string; status?: number; code?: string }> {
    return this.orderStep(`/orders/intents/${encodeURIComponent(intentId)}/confirm`, {});
  }

  /** Transmisión explícita con el token de confirmación. El canal IBKR (TWS o GATEWAY) se envía sin normalizar. */
  async transmitOrderIntent(intentId: string, confirmationToken: string, ibkrChannel?: 'TWS' | 'GATEWAY'): Promise<{ success: boolean; data?: unknown; error?: string; status?: number; code?: string }> {
    return this.orderStep(`/orders/intents/${encodeURIComponent(intentId)}/submit`, { confirmationToken, ...(ibkrChannel ? { ibkrChannel } : {}) });
  }

  /** Consulta/concilia el estado de una orden ya transmitida con el broker (lectura en el broker; no envía ni cancela). */
  async reconcileOrderIntent(intentId: string): Promise<{ success: boolean; data?: any; error?: string; status?: number; code?: string }> {
    return this.orderStep(`/orders/intents/${encodeURIComponent(intentId)}/reconcile`, {});
  }

  private async orderStep(path: string, body: unknown): Promise<{ success: boolean; data?: any; error?: string; status?: number; code?: string }> {
    if(typeof navigator !== 'undefined' && navigator.onLine === false) return {success:false,error:'Sin conexión: no se permiten órdenes offline.',status:503,code:'OFFLINE_ORDER_BLOCKED'};
    try {
      const res = await fetch(`${this.apiBase}${path}`, { method: 'POST', headers: this.headers(), body: JSON.stringify(body) });
      const json = await res.json().catch(() => ({}));
      if (res.ok) return { success: true, data: json.data };
      return { success: false, error: json.error?.message || json.message || 'Error al procesar la orden', status: res.status, code: json.error?.code, ...(json.data ? { data: json.data } : {}) };
    } catch (err: any) {
      return { success: false, error: err?.message || 'Error de conexión con el backend' };
    }
  }

  /** Velas OHLCV reales de `GET /market-data/candles` (respuesta sin envoltorio). Nunca fabrica datos. */
  /** Owned-account read snapshot. Never caches private data and never authorizes an order. */
  /** Compatibilidad: misma lectura que `readAccountAnalysisEvidence`, sin la causa del fallo. */
  async getAccountAnalysisEvidence(accountId: string, symbol: string): Promise<AccountAnalysisRead | null> {
    const read = await this.readAccountAnalysisEvidence(accountId, symbol);
    return read.ok ? read.data : null;
  }

  /** [EPC-UI-01] Lectura de evidencia de análisis con la causa clasificada de cualquier fallo (nunca `null` silencioso). */
  async readAccountAnalysisEvidence(accountId: string, symbol: string): Promise<AccountAnalysisResult> {
    let res: Response;
    try {
      const url = this.apiBase + '/auth/accounts/' + encodeURIComponent(accountId)
        + '/analysis-evidence?symbol=' + encodeURIComponent(symbol.toUpperCase());
      res = await fetch(url, { headers: this.headers(), cache: 'no-store' });
    } catch { return { ok: false, kind: 'NETWORK' }; }
    const json = await res.json().catch(() => null);
    const code = typeof json?.error?.code === 'string' ? json.error.code as string : undefined;
    const data = json?.data;
    if (!res.ok) return { ok: false, kind: classifyAccountAnalysisFailure(res.status, code), status: res.status, ...(code ? { code } : {}) };
    if (!data || data.evidence?.accountId !== accountId
      || data.evidence?.symbol !== symbol.toUpperCase() || data.evidence?.origin !== 'CONNECTED_ACCOUNT'
      || data.evidence?.currency !== 'USD' || data.evidence?.cashBasis !== 'BROKER' || !Array.isArray(data.limitations)) {
      return { ok: false, kind: 'INVALID_RESPONSE', status: res.status };
    }
    return { ok: true, data };
  }

  async getCandles(
    symbol: string,
    timeframe: '1Day' | '1Hour' | '15Min' = '1Day',
    options: { start?: string; end?: string; limit?: number } = {}
  ): Promise<{ success: boolean; bars: Candle[]; source?: 'ALPACA' | 'CACHE' | 'FALLBACK'; asOf?: string; error?: string } & MarketFailure> {
    try {
      const q = new URLSearchParams({ symbol: symbol.toUpperCase(), timeframe, limit: String(options.limit ?? 300) });
      if (options.start) q.set('start', options.start);
      if (options.end) q.set('end', options.end);
      const res = await fetch(`${this.apiBase}/market-data/candles?${q.toString()}`, { headers: this.marketHeaders() });
      const json = await res.json().catch(() => null);
      if (res.ok && json && Array.isArray(json.bars)) {
        return { success: true, bars: json.bars as Candle[], source: json.source, asOf: json.asOf };
      }
      return { success: false, bars: [], error: json?.message || json?.error || `HTTP ${res.status}`, ...marketFailure(json) };
    } catch (err: any) {
      return { success: false, bars: [], error: err?.message || 'Error de conexión' };
    }
  }

  /**
   * Evaluación del Core de Inteligencia Artificial (Gemini):
   * Sintetiza los cores analíticos activos precalculados en el backend.
   */
  async evaluateIaCore(req: IaCoreEvaluationRequest): Promise<CoreResultDTO> {
    const res = await fetch(`${this.apiBase}/cores/evaluate/ia`, {
      method: 'POST',
      headers: this.iaHeaders(),
      body: JSON.stringify(req),
    });
    const json = await res.json().catch(() => null);
    if (!res.ok || !json || json.status !== 'success' || !json.data) {
      const msg = json?.error?.message ?? `Error HTTP ${res.status} al evaluar el Core de IA`;
      throw new Error(msg);
    }
    return json.data as CoreResultDTO;
  }

  /**
   * Consulta conversacional interactiva con Gemini sobre la evaluación analítica.
   * No altera la evaluación oficial ni transmite órdenes.
   */
  async askIaConversation(req: IaConversationRequest, options?: { signal?: AbortSignal }): Promise<IaConversationResponse> {
    const res = await fetch(`${this.apiBase}/cores/ia/ask`, {
      method: 'POST',
      headers: this.iaHeaders(),
      body: JSON.stringify(req),
      signal: options?.signal,
    });
    const json = await res.json().catch(() => null);
    if (!res.ok || !json || json.status !== 'success' || !json.data) {
      const msg = json?.error?.message ?? `Error HTTP ${res.status} al consultar el Asistente de IA`;
      throw new Error(msg);
    }
    return json.data as IaConversationResponse;
  }

  /**
   * Simulación histórica (historical-backtesting): solo cálculo, sin órdenes ni escritura.
   * Devuelve el cuerpo tal cual (`OK`, `UNAVAILABLE` o `ERROR` de validación) para que la UI muestre la causa.
   */
  private async backtestCall<T>(path: string, init?: RequestInit): Promise<T | BacktestCallError> {
    try {
      const res = await fetch(`${this.apiBase}/backtests${path}`, { ...init, headers: this.marketHeaders() });
      const json = await res.json().catch(() => null);
      if (json && (json.status === 'OK' || json.status === 'UNAVAILABLE')) return json as T;
      const details = Array.isArray(json?.details) ? json.details.map((d: { path?: string; message?: string }) => `${d.path ?? ''}: ${d.message ?? ''}`).join('; ') : '';
      return { status: 'ERROR', message: details || json?.message || json?.error || `HTTP ${res.status}` };
    } catch (err: any) {
      return { status: 'ERROR', message: err?.message || 'Error de conexión' };
    }
  }

  getBacktestContracts(query: { symbol: string; strategy: string; entryDate: string; premiumPolicy?: string }) {
    const q = new URLSearchParams(Object.entries(query).filter(([, v]) => v !== undefined && v !== '') as [string, string][]);
    return this.backtestCall<BacktestContractsResponse>(`/contracts?${q.toString()}`);
  }

  runBacktest(request: BacktestRequestInput) {
    return this.backtestCall<BacktestResult>('/run', { method: 'POST', body: JSON.stringify(request) });
  }

  runAutoBacktest(request: BacktestAutoRequestInput) {
    return this.backtestCall<BacktestAutoResult>('/auto', { method: 'POST', body: JSON.stringify(request) });
  }

  /**
   * Saldo del libro de efectivo de la cuenta. Sin valores de respaldo: si falla, la cartera está NO disponible.
   * Nota: el libro es interno de la plataforma (no un saldo en vivo del broker).
   */
  async getAccountCashStrict(accountId: string): Promise<
    | { available: true; totalCashUSD: number; reservedCollateralUSD: number; freeCashUSD: number; cashSource: 'BROKER' | 'PLATFORM_LEDGER' | 'DEFAULT' }
    | { available: false; reason: string }
  > {
    try {
      const res = await fetch(`${this.apiBase}/accounts/${encodeURIComponent(accountId)}/cash`, { headers: this.headers() });
      const json = await res.json().catch(() => null);
      const d = json?.data;
      // C-1: el backend responde 200 con la cuenta de demostración si el id no existe; la identidad debe coincidir exactamente.
      if (res.ok && d && (typeof d.accountId !== 'string' || d.accountId !== accountId)) {
        return { available: false, reason: typeof d.accountId === 'string' ? 'El saldo recibido pertenece a otra cuenta' : 'La respuesta de saldo no identifica la cuenta' };
      }
      if (res.ok && d && Number.isFinite(d.totalCashCents) && Number.isFinite(d.availableFreeCashCents)) {
        return {
          available: true,
          totalCashUSD: d.totalCashCents / 100,
          reservedCollateralUSD: (d.reservedCollateralCents ?? 0) / 100,
          freeCashUSD: d.availableFreeCashCents / 100,
          // Ausente = DEFAULT: solo BROKER indica saldo consultado al broker.
          cashSource: d.cashSource === 'BROKER' || d.cashSource === 'PLATFORM_LEDGER' ? d.cashSource : 'DEFAULT',
        };
      }
      return { available: false, reason: json?.error?.message || `El endpoint de saldo respondió HTTP ${res.status} sin datos válidos` };
    } catch (err: any) {
      return { available: false, reason: err?.message || 'No se pudo consultar el saldo' };
    }
  }

  /** Posiciones/intenciones de opciones de la cuenta (no incluye acciones ni costo promedio). */
  async getPortfolioPositionsStrict(accountId: string): Promise<
    | { available: true; positions: Array<{ symbol: string; strategyType: string; status: string; contractsCount: number; strikeCents: number }> }
    | { available: false; reason: string }
  > {
    try {
      const res = await fetch(`${this.apiBase}/portfolio/positions/${encodeURIComponent(accountId)}`, { headers: this.headers() });
      const json = await res.json().catch(() => null);
      if (res.ok && json && Array.isArray(json.data)) return { available: true, positions: json.data };
      return { available: false, reason: json?.error?.message || `HTTP ${res.status}` };
    } catch (err: any) {
      return { available: false, reason: err?.message || 'No se pudieron consultar las posiciones' };
    }
  }

  /**
   * Feeds GENERALES de los cores sin fuente (FUNDAMENTAL, INSTITUCIONAL, NOTICIAS) desde el backend.
   * Datos globales: no envía credenciales privadas de cuentas. Admite llamada sin expiration para datos
   * corporativos generales del subyacente. Lanza error ante caídas de red o HTTP para distinguir LOAD_ERROR de NOT_PROVIDED.
   */
  async getCoreFeeds(symbol: string, expiration?: string, spot?: number, contract?: string): Promise<CoreFeedsResponse | null> {
    const q = new URLSearchParams();
    if (expiration) q.set('expiration', expiration);
    if (typeof spot === 'number' && Number.isFinite(spot) && spot > 0) q.set('spot', String(spot));
    if (contract) q.set('contract', contract);
    const qs = q.toString();
    const url = `${this.apiBase}/core-feeds/${encodeURIComponent(symbol.toUpperCase())}${qs ? `?${qs}` : ''}`;
    try {
      const res = await fetch(url, {
        headers: { 'Content-Type': 'application/json', 'X-Datastore-Mode': this.datastore },
      });
      const json = await res.json().catch(() => null);
      if (!res.ok) {
        throw new Error(json?.error?.message ?? `Error HTTP ${res.status}`);
      }
      return json?.status === 'success' && json.data ? (json.data as CoreFeedsResponse) : null;
    } catch (err: unknown) {
      throw err instanceof Error ? err : new Error(String(err));
    }
  }

  async clearDefaultBrokerAccounts(email: string): Promise<{ success: boolean; message: string; removed?: string[] }> {
    try {
      const res = await fetch(`${this.apiBase}/auth/accounts/clear-defaults`, {
        method: 'POST',
        headers: this.headers(),
        body: JSON.stringify({ email }),
      });
      const json = await res.json();
      if (res.ok && json.status === 'success' && json.data?.success !== false) {
        return { success: true, message: json.data?.message || 'Cuentas demo eliminadas correctamente.', removed: Array.isArray(json.data?.removed) ? json.data.removed : [] };
      }
      return { success: false, message: json.data?.message || json.error?.message || 'No se pudieron limpiar las cuentas demo.' };
    } catch (err: any) {
      return { success: false, message: err.message || 'Error de conexión con el backend' };
    }
  }

  async getCatalog(key?: string): Promise<{ success: boolean; data?: any; error?: string }> {
    try {
      const url = key ? `${this.apiBase}/catalogs/${encodeURIComponent(key)}` : `${this.apiBase}/catalogs`;
      const res = await fetch(url, { headers: this.marketHeaders() });
      const json = await res.json();
      if (res.ok && json.status === 'success') {
        return { success: true, data: json.data };
      }
      return { success: false, error: json.error?.message || 'Error al obtener catálogo' };
    } catch (err: any) {
      return { success: false, error: err.message };
    }
  }

  /**
   * Cotización spot. Sin `provider` no se envía ninguno y el backend usa el proveedor activo de QUOTE del catálogo.
   * `priceBasis`, `feed` y los instantes originales llegan solo si el proveedor publica la fecha del dato.
   */
  async getSpotQuote(
    symbol: string = 'AAPL',
    provider?: string
  ): Promise<{
    success: boolean;
    data?: {
      symbol: string; spotPriceUSD: number; bidUSD: number | null; askUSD: number | null; source: string; timestamp: string;
      provider?: string; priceBasis?: 'LAST_TRADE' | 'QUOTE_MID' | 'DAILY_CLOSE'; feed?: string; observedAt?: string;
      tradeObservedAt?: string | null; quoteObservedAt?: string | null; capturedAt?: string;
      /** Proveedor pedido por el cliente (no acredita quién respondió). */
      requestedProvider?: string;
    };
    error?: string;
  } & MarketFailure> {
    try {
      const res = await fetch(
        `${this.apiBase}/market/quotes/${encodeURIComponent(symbol)}?live=true${provider ? `&provider=${encodeURIComponent(provider)}` : ''}`,
        { headers: { ...this.marketHeaders(), ...(provider ? { 'X-Market-Provider': provider } : {}) } }
      );
      const json = await res.json().catch(() => null);
      if (res.ok && json?.status === 'success' && json.data) {
        // R2 · FMQ-01…03: solo un spot verificable del símbolo pedido se publica como éxito; si no, rechazo local.
        const checked = verifySpotPayload(json, symbol, provider);
        if (!checked.ok) return { success: false, error: `Cotización no verificable: ${checked.reason}`, localRejection: checked.reason };
        return { success: true, data: checked.data };
      }
      return { success: false, error: json?.error?.message || `Error al obtener cotización${provider ? ` de ${provider}` : ''}`, ...marketFailure(json?.error) };
    } catch (err: any) {
      return { success: false, error: err.message || 'Error de conexión' };
    }
  }

  /**
   * Cadena de opciones. Sin `provider` el backend usa el proveedor activo de OPTION_CHAIN. Con `range` se pide un
   * rango de vencimientos (excluyente con `expiration`) y una cadena vacía con su cobertura es un resultado válido.
   * `unpaired`: contratos cotizados cuya pata opuesta no cotiza. Nada se inventa.
   */
  async getChainData(
    underlying: string = 'AAPL',
    /** Spot verificable para el benchmark explícito no-live; en la lectura live el servidor no lo necesita y puede omitirse. */
    spotPrice?: number,
    provider?: string,
    expiration?: string,
    range?: { from: string; to: string }
  ): Promise<ChainDataResult> {
    try {
      // R2 · FMQ-04: sin spot válido no se envía spotCents (ni 224.23, ni cero, ni NaN).
      const spotQuery = typeof spotPrice === 'number' && Number.isFinite(spotPrice) && spotPrice > 0 ? `&spotCents=${Math.round(spotPrice * 100)}` : '';
      const filter = range ? `&expirationFrom=${encodeURIComponent(range.from)}&expirationTo=${encodeURIComponent(range.to)}` : expiration ? `&expiration=${encodeURIComponent(expiration)}` : '';
      const res = await fetch(
        `${this.apiBase}/market/chain/${encodeURIComponent(underlying)}?live=true${spotQuery}${provider ? `&provider=${encodeURIComponent(provider)}` : ''}${filter}`,
        { headers: { ...this.marketHeaders(), ...(provider ? { 'X-Market-Provider': provider } : {}) } }
      );
      const json = await res.json().catch(() => null);
      if (res.ok && json?.status === 'success') {
        // R2 · CHAIN-I02/I03: envelope, fuente y contratos verificables; vacío es éxito vacío, distinto de un fallo.
        if (!Array.isArray(json.data)) return { success: false, rows: [], source: '', error: 'Cadena no verificable: la respuesta no trae la lista de contratos', localRejection: 'ENVELOPE' };
        const source = typeof json.source === 'string' ? json.source.trim() : '';
        if (!source) return { success: false, rows: [], source: '', error: 'Cadena no verificable: la respuesta no declara su fuente', localRejection: 'SOURCE_MISSING' };
        if (isDemoSource(source)) return { success: false, rows: [], source, error: `Cadena no verificable: la fuente ${source} es de demostración`, localRejection: 'DEMO_SOURCE' };
        const responder = typeof json.provider === 'string' && json.provider ? json.provider : undefined;
        if (provider && responder && responder !== provider) {
          return { success: false, rows: [], source, error: `Cadena no verificable: se pidió ${provider} y respondió ${responder}`, localRejection: 'PROVIDER_MISMATCH' };
        }
        const want = { underlying: underlying.trim().toUpperCase(), ...(expiration && !range ? { expiration } : {}) };
        let rejected = 0;
        const rows: ChainStrikeRow[] = [];
        for (const item of json.data) {
          const strike = strikeFromCents(item?.strikeCents);
          const call = strike === null ? null : verifyContract(item?.call, 'CALL', strike, want);
          const put = strike === null ? null : verifyContract(item?.put, 'PUT', strike, want);
          if (strike === null || !call || !put) { rejected++; continue; }
          rows.push({ strike, call, put });
        }
        const unpaired: OptionQuote[] = [];
        if (Array.isArray(json.unpaired)) {
          for (const q of json.unpaired) {
            const strike = strikeFromCents(q?.strikeCents);
            const ok = strike === null || (q?.optionType !== 'CALL' && q?.optionType !== 'PUT') ? null : verifyContract(q, q.optionType, strike, want);
            if (ok) unpaired.push(ok); else rejected++;
          }
        }
        const coverage = parseCoverage(json.coverage);
        const expirations = Array.isArray(json.expirations) ? json.expirations.filter(isIsoDate) : undefined;
        const expirationsSource = json.expirationsSource === 'PROVIDER_PUBLISHED' || json.expirationsSource === 'OBSERVED_IN_CHAIN' || json.expirationsSource === 'EDUCATIONAL_MODEL' ? json.expirationsSource : undefined;
        return {
          success: true, rows, source, unpaired,
          ...(expirations ? { expirations } : {}),
          ...(expirationsSource ? { expirationsSource } : {}),
          ...(Array.isArray(json.educationalCalendar) ? { educationalCalendar: json.educationalCalendar.filter(isIsoDate) } : {}),
          ...(coverage ? { coverage } : {}),
          ...(responder ? { provider: responder } : {}),
          ...(rejected > 0 ? { rejectedContracts: rejected } : {}),
        };
      }
      return {
        success: false,
        rows: [],
        source: '',
        error: json?.error?.message || `No se recibieron contratos de opciones${provider ? ` de ${provider}` : ''}`,
        ...marketFailure(json?.error),
      };
    } catch (err: any) {
      return { success: false, rows: [], source: '', error: err.message || 'Error de conexión' };
    }
  }
}

/** Resultado de getChainData. `source` es la fuente declarada por la respuesta (vacía si no hay una verificable). */
export type ChainDataResult = {
  success: boolean; rows: ChainStrikeRow[]; source: string; expirations?: string[]; unpaired?: OptionQuote[]; coverage?: ChainCoverage;
  provider?: string; error?: string;
  expirationsSource?: 'PROVIDER_PUBLISHED' | 'OBSERVED_IN_CHAIN' | 'EDUCATIONAL_MODEL';
  /** Calendario educativo del servidor: nunca son vencimientos negociables. */
  educationalCalendar?: string[];
  /** Contratos recibidos pero descartados por identidad o campos inválidos (rechazo local, no del servidor). */
  rejectedContracts?: number;
} & MarketFailure;

const DEMO_SOURCE = /BENCHMARK|MOCK|FIXTURE|DEMO|SYNTHETIC|EDUCATIONAL/i;
const isDemoSource = (source: string) => DEMO_SOURCE.test(source);
const isIsoDate = (v: unknown): v is string => typeof v === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(v) && !Number.isNaN(Date.parse(`${v}T00:00:00Z`));
const finite = (v: unknown): v is number => typeof v === 'number' && Number.isFinite(v);
const instant = (v: unknown): number | null => (typeof v === 'string' && v && !Number.isNaN(Date.parse(v)) ? Date.parse(v) : null);
const strikeFromCents = (v: unknown): number | null => (finite(v) && v > 0 ? v / 100 : null);

/**
 * R2 · FMQ-01…03. Valida la cotización recibida sin coerciones: precio finito positivo del símbolo pedido, fuente
 * declarada no de demostración, proveedor no contradictorio y fecha de observación coherente. Devuelve los campos tal
 * como llegaron; no deriva base, feed, proveedor ni fechas. Los rechazos son locales (sin reasonCode del servidor).
 */
export function verifySpotPayload(json: any, requestedSymbol: string, requestedProvider?: string, now: number = Date.now()):
  | { ok: true; data: NonNullable<Awaited<ReturnType<ApiClient['getSpotQuote']>>['data']> }
  | { ok: false; reason: string } {
  const d = json?.data;
  const text = (v: unknown): string | undefined => (typeof v === 'string' && v.trim() ? v : undefined);
  const wanted = requestedSymbol.trim().toUpperCase();
  if (!text(d?.symbol)) return { ok: false, reason: 'la respuesta no identifica el símbolo' };
  if (d.symbol.trim().toUpperCase() !== wanted) return { ok: false, reason: `la respuesta es de ${d.symbol}, no de ${wanted}` };
  if (!finite(d.spotPriceCents) || d.spotPriceCents <= 0) return { ok: false, reason: 'el precio recibido falta o no es un número positivo' };
  const source = text(d.source);
  if (!source) return { ok: false, reason: 'la respuesta no declara su fuente' };
  if (isDemoSource(source)) return { ok: false, reason: `la fuente ${source} es de demostración` };
  // Respondedor: el que declara el dato. El provider de primer nivel solo vale si el cliente no pidió uno (es la
  // resolución del servidor); con un proveedor explícito podría ser un eco del parámetro y no lo acredita.
  const responder = text(d.provider) ?? (requestedProvider ? undefined : text(json.provider));
  if (requestedProvider && responder && responder !== requestedProvider) return { ok: false, reason: `se pidió ${requestedProvider} y respondió ${responder}` };
  const observedText = text(d.observedAt) ?? text(d.timestamp);
  const observed = instant(observedText);
  if (observed === null) return { ok: false, reason: 'falta una fecha de observación válida' };
  const alias = instant(d.timestamp);
  if (text(d.observedAt) && alias !== null && alias !== observed) return { ok: false, reason: 'observedAt y timestamp no coinciden' };
  const captured = instant(d.capturedAt);
  if (text(d.capturedAt) && captured === null) return { ok: false, reason: 'capturedAt no es una fecha válida' };
  if (captured !== null ? observed > captured : observed > now) {
    return { ok: false, reason: captured !== null ? 'la observación es posterior a su captura' : 'la observación es posterior al reloj de la consulta' };
  }
  const basis = d.priceBasis === 'LAST_TRADE' || d.priceBasis === 'QUOTE_MID' || d.priceBasis === 'DAILY_CLOSE' ? d.priceBasis : undefined;
  return {
    ok: true,
    data: {
      symbol: d.symbol,
      spotPriceUSD: d.spotPriceCents / 100,
      bidUSD: finite(d.bidCents) ? d.bidCents / 100 : null, // ausente ≠ 0
      askUSD: finite(d.askCents) ? d.askCents / 100 : null,
      source,
      timestamp: text(d.timestamp) ?? observedText!,
      ...(responder ? { provider: responder } : {}),
      ...(requestedProvider ? { requestedProvider } : {}),
      ...(basis ? { priceBasis: basis } : {}),
      ...(text(d.feed) ? { feed: d.feed } : {}),
      ...(text(d.observedAt) ? { observedAt: d.observedAt } : { observedAt: observedText! }),
      ...(d.tradeObservedAt !== undefined ? { tradeObservedAt: text(d.tradeObservedAt) ?? null } : {}),
      ...(d.quoteObservedAt !== undefined ? { quoteObservedAt: text(d.quoteObservedAt) ?? null } : {}),
      ...(text(d.capturedAt) ? { capturedAt: d.capturedAt } : {}),
    },
  };
}

/**
 * R2 · CHAIN-I03. Un contrato se acepta solo con identidad coherente (subyacente, tipo, strike y vencimiento pedido) y
 * precios numéricos (bid/ask/mid pueden ser cero si así se publican). IV, delta, OI, volumen y fecha ausentes siguen en null.
 */
function verifyContract(q: any, optionType: 'CALL' | 'PUT', strike: number, want: { underlying: string; expiration?: string }): OptionQuote | null {
  if (!q || typeof q.symbol !== 'string' || !q.symbol) return null;
  if (typeof q.underlying !== 'string' || q.underlying.trim().toUpperCase() !== want.underlying) return null;
  if (q.optionType !== undefined && q.optionType !== optionType) return null;
  if (!isIsoDate(q.expirationDate)) return null;
  if (want.expiration && q.expirationDate !== want.expiration) return null;
  if (q.strikeCents !== undefined && (!finite(q.strikeCents) || q.strikeCents / 100 !== strike)) return null;
  if (![q.bidCents, q.askCents, q.midCents].every((v) => finite(v) && v >= 0)) return null;
  const optional = (v: unknown) => (finite(v) ? v : null);
  return {
    symbol: q.symbol,
    underlying: q.underlying,
    strike,
    expiration: q.expirationDate,
    optionType,
    bid: q.bidCents / 100,
    ask: q.askCents / 100,
    mid: q.midCents / 100,
    iv: optional(q.impliedVolatility),
    delta: optional(q.delta),
    openInterest: optional(q.openInterest), // ausente ≠ 0
    volume: optional(q.volume),
    quoteObservedAt: typeof q.quoteObservedAt === 'string' && q.quoteObservedAt ? q.quoteObservedAt : null,
  };
}

function marketFailure(error: any): MarketFailure {
  return {
    ...(typeof error?.reasonCode === 'string' ? { reasonCode: error.reasonCode } : {}),
    ...(typeof error?.provider === 'string' ? { provider: error.provider } : {}),
    ...(typeof error?.retryAt === 'string' ? { retryAt: error.retryAt } : {}),
  };
}

function parseCoverage(c: any): ChainCoverage | undefined {
  if (!c || (c.status !== 'COMPLETE' && c.status !== 'INCOMPLETE' && c.status !== 'UNKNOWN')) return undefined;
  const n = (v: unknown) => (typeof v === 'number' && Number.isFinite(v) ? v : 0);
  return {
    status: c.status, ...(typeof c.reason === 'string' ? { reason: c.reason } : {}),
    pagesFetched: n(c.pagesFetched), maxPages: n(c.maxPages), pageSize: n(c.pageSize),
    contractsReceived: n(c.contractsReceived), withoutQuote: n(c.withoutQuote), withoutGreeks: n(c.withoutGreeks), unpaired: n(c.unpaired),
  };
}

export const defaultApiClient = new ApiClient();
export const api = defaultApiClient;
