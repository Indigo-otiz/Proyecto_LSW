import type { CoreResultDTO, CoreStrategy } from '@sixseven/contracts';
import type { CandleSeries, OptionContractSnapshot, SpotSnapshot } from '../confluence/coreProvider';
import type { ConfluenceState } from '../confluence/confluenceTypes';
import type { CoreThresholdConfig } from '../confluence/coreThresholds';

/** Universo líquido oficial (Plan Maestro): ETFs Tier 1 y mega-caps. */
export const TIER1_ETFS: readonly string[] = ['SPY', 'QQQ', 'IWM', 'DIA'];
export const MEGA_CAPS: readonly string[] = ['AAPL', 'MSFT', 'NVDA', 'AMZN', 'GOOGL', 'META', 'TSLA', 'AMD'];
export const LIQUID_UNIVERSE: readonly string[] = [...TIER1_ETFS, ...MEGA_CAPS];

/** Universo Blue Chips Defensivos / Dividendos (baja volatilidad, alta estabilidad). */
export const DIVIDEND_DEFENSIVE_UNIVERSE: readonly string[] = ['JNJ', 'PG', 'KO', 'PEP', 'WMT', 'MCD', 'JPM', 'XOM', 'CVX', 'ABBV'];

/** Universo Tecnología & Crecimiento (Growth / Tech leaders). */
export const GROWTH_TECH_UNIVERSE: readonly string[] = ['AVGO', 'CRM', 'ADBE', 'NFLX', 'INTC', 'QCOM', 'ORCL', 'CSCO', 'NOW', 'AMD'];

/** Ventana de vencimiento y banda de Delta de la estrategia (Plan Maestro sec. 7). */
export const DTE_MIN = 30;
export const DTE_MAX = 45;
export const DELTA_MIN = 0.2;
export const DELTA_MAX = 0.35;
export const BATCH_SIZE = 3; // 2–4 activos por tanda
export const MAX_FINALISTS = 5; // por defecto = Top 5
/** Tope absoluto: los finalistas siguen al Top pedido al iniciar el escaneo (5 o 10). */
export const MAX_FINALISTS_LIMIT = 10;
export const OFFICIAL_MC_PATHS = 10_000;
/** Límite operativo inicial de símbolos por bloque de escaneo (P-7). No garantiza evitar límites de tasa del proveedor. */
export const MAX_SYMBOLS_PER_BLOCK = 12;

export type ScanStatus = 'IDLE' | 'SCANNING' | 'COMPLETE' | 'ERROR';

export interface ScanState {
  status: ScanStatus;
  /** 1 = filtro analítico determinista; 2 = Monte Carlo sobre finalistas. */
  stage: 0 | 1 | 2;
  total: number;
  scanned: number;
  eligible: number;
  finalistsDone: number;
  finalistsTotal: number;
  error?: string;
}

export const INITIAL_SCAN_STATE: ScanState = {
  status: 'IDLE', stage: 0, total: 0, scanned: 0, eligible: 0, finalistsDone: 0, finalistsTotal: 0,
};

export type ScanAction =
  | { type: 'START'; total: number }
  | { type: 'PROGRESS'; scanned: number; eligible: number }
  | { type: 'STAGE2'; finalists: number }
  | { type: 'FINALIST_DONE'; done: number }
  | { type: 'COMPLETE' }
  | { type: 'FAIL'; error: string }
  | { type: 'RESET' };

export interface Opportunity {
  id: string;
  symbol: string;
  strategy: CoreStrategy;
  optionSymbol: string | null;
  optionType: 'CALL' | 'PUT';
  strike: number | null;
  expirationDate: string | null;
  dte: number | null;
  spot: number;
  spotSource: string;
  spotObservedAt: string;
  /** Corte (asOf) de la evaluación de etapa 1. */
  asOf: string;
  /** Prima por acción (mid). */
  premium: number | null;
  /** Prima neta por contrato (x100), sin comisiones. */
  premiumNetUSD: number | null;
  /** Rendimiento anualizado preliminar: (prima / strike) x (365 / DTE) x 100. */
  rocAnnualizedPct: number | null;
  delta: number | null;
  iv: number | null;
  confluencePct: number | null;
  confluenceState: ConfluenceState;
  confluenceLabel: string;
  /** PoP % (Monte Carlo oficial de 10,000 trayectorias) solo para finalistas. */
  popPct: number | null;
  monteCarloStatus: 'NOT_RUN' | 'PASS' | 'FAIL' | 'UNAVAILABLE' | 'DEGRADED';
  finalist: boolean;
  contract: OptionContractSnapshot | null;
  results: CoreResultDTO[];
  /** Mercado del escaneo, retenido en memoria para abrir el detalle al mismo corte. */
  marketBundle?: MarketBundle;
  /** Umbrales con que se calcularon `results` ([UMB-ED-07]); ausente = predeterminados del proyecto. */
  coreConfig?: CoreThresholdConfig;
}

export type SortKey = 'confluence' | 'premium' | 'roc' | 'pop' | 'favorable' | 'iv' | 'dte';

export interface ScreenerFilters {
  strategy: CoreStrategy;
  minConfluencePct: number;
  minAnnualizedPct: number;
}

export const DEFAULT_FILTERS: Readonly<ScreenerFilters> = Object.freeze({
  strategy: 'CASH_SECURED_PUT',
  minConfluencePct: 70,
  minAnnualizedPct: 15,
});

export interface ChainRowInput {
  strike: number;
  expiration: string;
  optionType: 'CALL' | 'PUT';
  symbol: string;
  bid: number;
  ask: number;
  mid: number;
  iv: number;
  delta: number;
  /** Instante original de la cotización del contrato; null si el proveedor no lo publica (contrato C-2). */
  quoteObservedAt: string | null;
}

/** Procedencia del spot (contrato C-1): base del precio, feed e instantes originales; nada se recorta ni se sustituye. */
export interface SpotProvenance {
  priceBasis: 'LAST_TRADE' | 'QUOTE_MID' | 'DAILY_CLOSE';
  feed: string;
  tradeObservedAt: string | null;
  quoteObservedAt: string | null;
  /** Instante de la captura en el backend; corte de esa lectura. */
  capturedAt: string;
}

/**
 * Cobertura de la cadena cargada (contrato C-3). COMPLETE: el proveedor entregó todo el rango pedido. INCOMPLETE o
 * UNKNOWN: los candidatos son provisionales y la ausencia de candidato no es exhaustiva. `RANGE_EXCEEDED` es una
 * condición del bundle (el corte quedó fuera de la cobertura temporal pedida), no un error del proveedor.
 */
export interface BundleChainCoverage {
  status: 'COMPLETE' | 'INCOMPLETE' | 'UNKNOWN';
  reason?: 'PAGE_LIMIT_REACHED' | 'RANGE_EXCEEDED' | 'NOT_DECLARED';
  provider: string | null;
  expirationFrom: string;
  expirationTo: string;
  contractsReceived: number;
  withoutQuote: number;
  withoutGreeks: number;
  unpaired: number;
}

/** Cadena que no pudo obtenerse: distinta de una cadena vacía. */
export interface ChainUnavailable {
  reasonCode: string;
  provider: string | null;
  /** Instante de reanudación si el proveedor está bloqueado por cuota. */
  retryAt: string | null;
  message: string;
}

/** Datos reales de un activo; cualquier parte ausente se declara en `errors` (nunca se rellena). */
export interface MarketBundle {
  symbol: string;
  fetchedAt: string;
  candles: CandleSeries | null;
  spot: (SpotSnapshot & SpotProvenance) | null;
  chain: ChainRowInput[];
  chainSource: string | null;
  /** Cobertura de la cadena; null o ausente si la cadena no se obtuvo. */
  chainCoverage?: BundleChainCoverage | null;
  /** Motivo si la cadena no se obtuvo; null o ausente si se obtuvo. */
  chainUnavailable?: ChainUnavailable | null;
  errors: string[];
}
