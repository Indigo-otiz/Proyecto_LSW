export type DatastoreMode = 'POSTGRES_SUPABASE' | 'MONGODB';

export type BrokerType = 'ALPACA_PAPER' | 'WEBULL_PAPER' | 'IBKR_GATEWAY' | 'IBKR_TWS';

export type StrategyType = 'CASH_SECURED_PUT' | 'COVERED_CALL' | 'SPOT_STOCK';

export type OrderSide = 'BUY_TO_OPEN' | 'SELL_TO_OPEN' | 'BUY_TO_CLOSE' | 'SELL_TO_CLOSE' | 'BUY' | 'SELL';

export type OrderStatus = 'CREATED' | 'PENDING' | 'SUBMITTED' | 'FILLED' | 'REJECTED' | 'CANCELLED' | 'UNKNOWN' | 'DRAFT';

export interface OptionQuote {
  symbol: string;
  underlying: string;
  strike: number; // in USD (e.g. 210.00)
  expiration: string; // YYYY-MM-DD
  optionType: 'CALL' | 'PUT';
  bid: number;
  ask: number;
  mid: number;
  iv: number | null; // e.g. 0.28 = 28%; null = el proveedor no lo publicó
  delta: number | null;
  openInterest: number | null; // null = no publicado (no es 0)
  volume: number | null;
  /** Instante original de la cotización publicado por el proveedor; null = no publicado (nunca la hora de carga). */
  quoteObservedAt?: string | null;
}

/** Cobertura declarada por el backend para una lectura de cadena. COMPLETE no implica que todos los contratos coticen. */
export interface ChainCoverage {
  status: 'COMPLETE' | 'INCOMPLETE' | 'UNKNOWN';
  reason?: string;
  pagesFetched: number;
  maxPages: number;
  pageSize: number;
  contractsReceived: number;
  withoutQuote: number;
  withoutGreeks: number;
  unpaired: number;
}

/** Motivo verificable de un dato de mercado no disponible. */
export interface MarketFailure {
  reasonCode?: string;
  provider?: string;
  /** Instante de reanudación cuando el proveedor está bloqueado por cuota. */
  retryAt?: string;
  /** R2: rechazo de validación hecho por el cliente (respuesta no verificable). Nunca es un motivo del servidor. */
  localRejection?: string;
}

export interface ChainStrikeRow {
  strike: number;
  call: OptionQuote;
  put: OptionQuote;
}

export interface CspSimulationParams {
  underlyingSymbol: string;
  spotPrice: number;
  strikePrice: number;
  daysToExpiration: number;
  contracts: number;
  premiumPerShare: number;
}

export interface CcSimulationParams {
  underlyingSymbol: string;
  spotPrice: number;
  sharesOwned: number;
  strikePrice: number;
  daysToExpiration: number;
  contracts: number;
  premiumPerShare: number;
}

export interface SimulationResultMetrics {
  strategyType: StrategyType;
  underlyingSymbol: string;
  strikePrice: number;
  contracts: number;
  daysToExpiration: number;
  collateralOrCoverage: {
    requiredCollateralUSD?: number;
    sharesRequired?: number;
    sharesOwned?: number;
    isFullyCovered?: boolean;
  };
  grossPremiumUSD: number;
  returnOnCapitalPercent: number; // ROC %
  annualizedReturnPercent: number; // APR %
  otmBufferPercent: number; // OTM %
  breakEvenUSD: number;
  assignedEffectivePurchasePriceUSD: number;
  maxProfitUSD: number;
  maxLossUSD: number;
}

export interface AccountBalances {
  totalCashUSD: number;
  reservedCollateralUSD: number;
  freeBuyingPowerUSD: number;
  currency: string;
  updatedAt: string;
  /** true cuando no hay cuenta vinculada o el saldo no se pudo consultar: las cifras no son datos reales. */
  unavailable?: boolean;
}

/** Saldo no disponible: sin cuenta vinculada o consulta fallida. Nunca una cifra inventada. */
export const UNAVAILABLE_BALANCES: AccountBalances = {
  totalCashUSD: 0,
  reservedCollateralUSD: 0,
  freeBuyingPowerUSD: 0,
  currency: 'USD',
  updatedAt: '',
  unavailable: true,
};

export interface OrderIntentRecord {
  id: string;
  clientIntentId: string;
  accountReference: string;
  broker: BrokerType;
  strategyType: StrategyType;
  underlyingSymbol: string;
  occSymbol: string;
  side: OrderSide;
  quantity: number;
  limitPriceUSD: number;
  requiredCollateralUSD: number;
  status: OrderStatus;
  brokerOrderId?: string;
  filledQuantity: number;
  filledPriceUSD?: number;
  reconciledFill: boolean;
  errorReason?: string;
  createdAt: string;
  updatedAt: string;
}

export interface BrokerStatusSummary {
  broker: BrokerType;
  name: string;
  status: 'ONLINE' | 'STANDBY' | 'MAINTENANCE';
  environment: 'PAPER' | 'GATEWAY_SIMULATOR';
  optionsLevel: number;
  features: string[];
}

export type MarketDataProviderCode = 'WEBULL' | 'ALPACA' | 'YAHOO_FINANCE';

export interface MarketDataProviderOption {
  code: MarketDataProviderCode;
  name: string;
  description: string;
  capabilities: ('OPTION_CHAIN' | 'QUOTE' | 'GREEKS' | 'IV')[];
  isFree: boolean;
  requiresAuth: boolean;
}

export interface BrokerAccountItem {
  id: string;
  broker: BrokerType;
  accountNumber: string;
  alias: string;
  environment: 'PAPER';
  optionsLevel?: number;
  totalCashUSD?: number;
  currency?: string;
  /** Solo en cuentas de demostración educativa: nunca conectadas ni verificadas. */
  provenance?: 'EDUCATIONAL_SIMULATION/DEMO';
  credentials?: {
    apiKey?: string;
    secretKey?: string;
    accountNumber?: string;
  };
}

export type UserBrokerAccount = BrokerAccountItem;

export interface UserProfile {
  globalUserId: string;
  email: string;
  displayName: string;
  activeDatastore: DatastoreMode;
  brokerAccounts: UserBrokerAccount[];
}

