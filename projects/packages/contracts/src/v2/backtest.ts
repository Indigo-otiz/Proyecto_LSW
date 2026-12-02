import { z } from 'zod';
import { CandleSchema } from './candles.js';
import { CoreIdSchema, CoreStrategySchema } from './cores.js';

/**
 * Contratos de la capability `historical-backtesting` (Change v2-backtesting-historico).
 * Importes en USD sin redondear; porcentajes expresados en puntos porcentuales (1.5 = 1.5 %).
 */

const MAX_WINDOW_DAYS = 731; // BKT-19: ventana automática de como máximo 2 años.
const DAY_MS = 86_400_000;

/** Fecha de calendario `YYYY-MM-DD` válida (rechaza desbordes como 2026-02-30). */
export const BacktestDateSchema = z
  .string()
  .regex(/^\d{4}-\d{2}-\d{2}$/)
  .refine((value) => {
    const instant = Date.parse(`${value}T00:00:00.000Z`);
    return Number.isFinite(instant) && new Date(instant).toISOString().slice(0, 10) === value;
  }, 'Fecha de calendario inválida');
export type BacktestDate = z.infer<typeof BacktestDateSchema>;

const dayNumber = (date: string): number => Date.parse(`${date}T00:00:00.000Z`) / DAY_MS;

export const BacktestStrategySchema = CoreStrategySchema;
export type BacktestStrategy = z.infer<typeof BacktestStrategySchema>;

export const PremiumPolicySchema = z.enum(['REAL_ONLY', 'REAL_OR_ESTIMATED', 'ESTIMATED_ONLY']);
export type PremiumPolicy = z.infer<typeof PremiumPolicySchema>;

export const PriceSourceSchema = z.enum(['REAL', 'ESTIMATED']);
export type PriceSource = z.infer<typeof PriceSourceSchema>;

/** Causas de `UNAVAILABLE`, en el orden de precedencia de BKT-29. */
export const BACKTEST_REASON_PRECEDENCE = [
  'PROVIDER_NOT_CONFIGURED',
  'PROVIDER_NOT_SUPPORTED',
  'CREDENTIALS_MISSING',
  'RATE_LIMITED',
  'PROVIDER_ERROR',
  'DATA_INCOMPLETE',
  'CORPORATE_ACTION_IN_WINDOW',
  'LIMIT_EXCEEDED',
  'NO_OPTION_HISTORY',
  'CONTRACT_NOT_AVAILABLE',
  'NO_REAL_PREMIUM',
] as const;
export const BacktestReasonCodeSchema = z.enum(BACKTEST_REASON_PRECEDENCE);
export type BacktestReasonCode = z.infer<typeof BacktestReasonCodeSchema>;

export const BacktestExitReasonSchema = z.enum(['EXPIRED', 'ASSIGNED', 'TAKE_PROFIT', 'EXIT_DATE']);
export type BacktestExitReason = z.infer<typeof BacktestExitReasonSchema>;

export const BacktestOutcomeSchema = z.enum(['WIN', 'LOSS', 'NEUTRAL']);
export type BacktestOutcome = z.infer<typeof BacktestOutcomeSchema>;

export const BacktestMarkerTypeSchema = z.enum([
  'SIGNAL_GENERATED',
  'POSITION_OPENED',
  'POSITION_CLOSED',
  'POSITION_EXPIRED',
  'POSITION_ASSIGNED',
]);
export type BacktestMarkerType = z.infer<typeof BacktestMarkerTypeSchema>;

/** Símbolo bursátil: letra inicial y luego letras, dígitos, punto o guion (evita rutas o parámetros inesperados en las URL del proveedor). */
const SymbolSchema = z.string().trim().min(1).max(12).toUpperCase().regex(/^[A-Z][A-Z0-9.\-]{0,11}$/, 'Símbolo inválido');
const ContractsSchema = z.number().int().min(1).max(10).default(1);
const NonNegative = z.number().finite().nonnegative();
const Finite = z.number().finite();
const Pct = z.number().finite().nullable();

/** Parámetros de costos y modelo comunes a ambos modos (BKT-01, BKT-19). */
const CostFields = {
  premiumPolicy: PremiumPolicySchema.default('REAL_OR_ESTIMATED'),
  feePerContract: NonNegative.default(0),
  assignmentFee: NonNegative.default(0),
  slippagePerShare: NonNegative.default(0),
  riskFreeRate: z.number().finite().min(-0.05).max(0.5).default(0.04),
  realizedVolSessions: z.number().int().min(5).max(252).default(20),
  strikeBand: z.number().finite().gt(0).max(0.6).default(0.3),
};

// ---------------------------------------------------------------------------
// Lista de contratos de la fecha de entrada (BKT-05)
// ---------------------------------------------------------------------------

export const BacktestContractsQuerySchema = z.strictObject({
  symbol: SymbolSchema,
  strategy: BacktestStrategySchema,
  entryDate: BacktestDateSchema,
  premiumPolicy: PremiumPolicySchema.default('REAL_OR_ESTIMATED'),
  strikeBand: CostFields.strikeBand,
  riskFreeRate: CostFields.riskFreeRate,
  realizedVolSessions: CostFields.realizedVolSessions,
});
export type BacktestContractsQuery = z.infer<typeof BacktestContractsQuerySchema>;
export type BacktestContractsQueryInput = z.input<typeof BacktestContractsQuerySchema>;

export const BacktestContractOptionSchema = z.strictObject({
  strike: z.number().finite().positive(),
  contractSymbol: z.string().min(1).nullable(),
  syntheticContract: z.boolean(),
  hasRealPrice: z.boolean(),
  premiumPerShare: NonNegative.nullable(),
  premiumSource: PriceSourceSchema.nullable(),
  delta: z.number().finite().min(-1).max(1).nullable(),
});
export type BacktestContractOption = z.infer<typeof BacktestContractOptionSchema>;

export const BacktestExpirationOptionSchema = z.strictObject({
  expiration: BacktestDateSchema,
  dte: z.number().int().positive(),
  suggestedStrike: z.number().finite().positive().nullable(),
  strikes: z.array(BacktestContractOptionSchema),
});
export type BacktestExpirationOption = z.infer<typeof BacktestExpirationOptionSchema>;

const UnavailableFields = {
  status: z.literal('UNAVAILABLE'),
  reasonCode: BacktestReasonCodeSchema,
  message: z.string().min(1),
  details: z.record(z.string(), z.unknown()).default({}),
  provider: z.string().nullable().default(null),
};

export const BacktestContractsResponseSchema = z.discriminatedUnion('status', [
  z.strictObject({
    status: z.literal('OK'),
    symbol: SymbolSchema,
    strategy: BacktestStrategySchema,
    entrySession: BacktestDateSchema,
    asOf: z.string().datetime({ offset: true }),
    spot: z.number().finite().positive(),
    hasOptionHistory: z.boolean(),
    expirations: z.array(BacktestExpirationOptionSchema),
    provider: z.string().nullable(),
    limitations: z.array(z.string()),
  }),
  z.strictObject(UnavailableFields),
]);
export type BacktestContractsResponse = z.infer<typeof BacktestContractsResponseSchema>;

// ---------------------------------------------------------------------------
// Posición única (BKT-01 a BKT-18)
// ---------------------------------------------------------------------------

export const BacktestRequestSchema = z
  .strictObject({
    symbol: SymbolSchema,
    strategy: BacktestStrategySchema,
    entryDate: BacktestDateSchema,
    expiration: BacktestDateSchema,
    strike: z.number().finite().positive(),
    contracts: ContractsSchema,
    exitDate: BacktestDateSchema.optional(),
    takeProfit: z.number().finite().gt(0).lt(1).optional(),
    ...CostFields,
  })
  .superRefine((value, ctx) => {
    if (dayNumber(value.expiration) <= dayNumber(value.entryDate)) {
      ctx.addIssue({ code: 'custom', path: ['expiration'], message: 'El vencimiento debe ser posterior a la fecha de entrada' });
    }
    if (value.exitDate !== undefined) {
      const exit = dayNumber(value.exitDate);
      if (exit <= dayNumber(value.entryDate) || exit >= dayNumber(value.expiration)) {
        ctx.addIssue({ code: 'custom', path: ['exitDate'], message: 'La fecha de cierre anticipado debe estar entre la entrada y el vencimiento' });
      }
    }
  });
export type BacktestRequest = z.infer<typeof BacktestRequestSchema>;
export type BacktestRequestInput = z.input<typeof BacktestRequestSchema>;

export const BacktestDailyRowSchema = z.strictObject({
  date: BacktestDateSchema,
  asOf: z.string().datetime({ offset: true }),
  underlyingClose: z.number().finite().positive(),
  optionValue: NonNegative,
  optionValueSource: PriceSourceSchema,
  stale: z.boolean(),
  optionPnl: Finite,
  stockPnl: Finite,
  totalPnl: Finite,
});
export type BacktestDailyRow = z.infer<typeof BacktestDailyRowSchema>;

export const BacktestMarkerSchema = z.strictObject({
  date: BacktestDateSchema,
  time: z.number().int().positive(),
  type: BacktestMarkerTypeSchema,
  tradeId: z.string().min(1),
  text: z.string().min(1),
});
export type BacktestMarker = z.infer<typeof BacktestMarkerSchema>;

export const BacktestSummarySchema = z.strictObject({
  entrySession: BacktestDateSchema,
  exitSession: BacktestDateSchema,
  exitReason: BacktestExitReasonSchema,
  outcome: BacktestOutcomeSchema,
  premiumPerShare: NonNegative,
  premiumSource: PriceSourceSchema,
  grossPremium: NonNegative,
  netPremium: Finite,
  buybackCost: NonNegative.nullable(),
  fees: NonNegative,
  optionPnl: Finite,
  stockPnl: Finite,
  totalPnl: Finite,
  holdOnlyPnl: Finite.nullable(),
  breakEven: z.number().finite(),
  effectiveCostPerShare: Finite.nullable(),
  collateral: z.number().finite().positive(),
  calendarDays: z.number().int().positive(),
  returnOnCollateralPct: Pct,
  annualizedReturnPct: Pct,
  worstPnl: Finite,
  bestPnl: Finite,
  entryDelta: z.number().finite().min(-1).max(1).nullable(),
  entryDeltaReason: z.string().nullable(),
});
export type BacktestSummary = z.infer<typeof BacktestSummarySchema>;

export const BacktestDiagnosticsSchema = z.strictObject({
  ivFailures: z.number().int().nonnegative(),
  daysWithoutData: z.number().int().nonnegative(),
  daysWithoutOptionHistory: z.number().int().nonnegative(),
  firstDateWithOptionHistory: BacktestDateSchema.nullable(),
  daysBlockedByIncompleteCore: z.number().int().nonnegative(),
  staleValuations: z.number().int().nonnegative(),
});
export type BacktestDiagnostics = z.infer<typeof BacktestDiagnosticsSchema>;

export const BacktestContractRefSchema = z.strictObject({
  contractSymbol: z.string().min(1).nullable(),
  optionType: z.enum(['CALL', 'PUT']),
  expiration: BacktestDateSchema,
  strike: z.number().finite().positive(),
  syntheticContract: z.boolean(),
});
export type BacktestContractRef = z.infer<typeof BacktestContractRefSchema>;

const ResultCommonFields = {
  symbol: SymbolSchema,
  strategy: BacktestStrategySchema,
  appliedParameters: z.record(z.string(), z.unknown()),
  candles: z.array(CandleSchema),
  candlesSource: z.enum(['ALPACA', 'CACHE', 'FIXTURE']),
  markers: z.array(BacktestMarkerSchema),
  provider: z.string().nullable(),
  stockFeed: z.string().nullable(),
  limitations: z.array(z.string()),
  diagnostics: BacktestDiagnosticsSchema,
};

export const BacktestResultSchema = z.discriminatedUnion('status', [
  z.strictObject({
    status: z.literal('OK'),
    ...ResultCommonFields,
    contract: BacktestContractRefSchema,
    levels: z.strictObject({ strike: z.number().finite().positive(), breakEven: z.number().finite() }),
    summary: BacktestSummarySchema,
    daily: z.array(BacktestDailyRowSchema),
  }),
  z.strictObject(UnavailableFields),
]);
export type BacktestResult = z.infer<typeof BacktestResultSchema>;

// ---------------------------------------------------------------------------
// Modo automático simplificado (BKT-19 a BKT-26)
// ---------------------------------------------------------------------------

/** Política técnica `BKT-DEFAULT` v1 (valores de C08). */
export const BacktestTechnicalPolicySchema = z.strictObject({
  id: z.string().min(1).default('BKT-DEFAULT'),
  version: z.string().min(1).default('1'),
  pivotLeft: z.number().int().min(1).max(50).default(3),
  pivotRight: z.number().int().min(1).max(50).default(3),
  minTouchSeparationBars: z.number().int().min(1).max(200).default(3),
  levelToleranceFraction: z.number().finite().min(0).lt(1).default(0.01),
  ccMaxDistanceFraction: z.number().finite().min(0).lt(1).default(0.05),
  maxHistoryAgeSeconds: NonNegative.default(86_400),
  maxQuoteAgeSeconds: NonNegative.default(86_400),
});
export type BacktestTechnicalPolicy = z.infer<typeof BacktestTechnicalPolicySchema>;

export const BacktestIndicatorsPolicySchema = z.strictObject({
  freshnessLimitSeconds: z.number().int().positive().default(86_400),
});

export const BacktestConfluenceSchema = z.strictObject({
  enabled: z.boolean().default(true),
  cores: z.array(CoreIdSchema).min(1).default(['TECNICO', 'INDICADORES']),
  weights: z.partialRecord(CoreIdSchema, NonNegative).default({ TECNICO: 1, INDICADORES: 1 }),
  thresholdPct: z.number().finite().min(0).max(100).default(60),
});
export type BacktestConfluence = z.infer<typeof BacktestConfluenceSchema>;

/** Bandas de la estrategia propia (EP-04, EP-05) según la estrategia. */
export const DEFAULT_DELTA_BANDS = {
  CASH_SECURED_PUT: { min: -0.35, max: -0.2 },
  COVERED_CALL: { min: 0.2, max: 0.35 },
} as const;
export const DEFAULT_DTE_BAND = { min: 30, max: 45 } as const;

export const BacktestAutoRequestSchema = z
  .strictObject({
    symbol: SymbolSchema,
    strategy: BacktestStrategySchema,
    start: BacktestDateSchema,
    end: BacktestDateSchema,
    contracts: ContractsSchema,
    ...CostFields,
    dteMin: z.number().int().min(1).max(365).default(DEFAULT_DTE_BAND.min),
    dteMax: z.number().int().min(1).max(365).default(DEFAULT_DTE_BAND.max),
    deltaMin: z.number().finite().min(-1).max(1).optional(),
    deltaMax: z.number().finite().min(-1).max(1).optional(),
    confluence: BacktestConfluenceSchema.default(BacktestConfluenceSchema.parse({})),
    technicalPolicy: BacktestTechnicalPolicySchema.default(BacktestTechnicalPolicySchema.parse({})),
    indicatorsPolicy: BacktestIndicatorsPolicySchema.default(BacktestIndicatorsPolicySchema.parse({})),
    maxContractsPerRun: z.number().int().min(1).max(5000).default(2000),
  })
  .transform((value) => {
    const band = DEFAULT_DELTA_BANDS[value.strategy];
    return { ...value, deltaMin: value.deltaMin ?? band.min, deltaMax: value.deltaMax ?? band.max };
  })
  .superRefine((value, ctx) => {
    const span = dayNumber(value.end) - dayNumber(value.start);
    if (span <= 0) ctx.addIssue({ code: 'custom', path: ['end'], message: 'La ventana debe tener start anterior a end' });
    if (span > MAX_WINDOW_DAYS) ctx.addIssue({ code: 'custom', path: ['end'], message: 'La ventana automática admite como máximo 2 años' });
    if (value.dteMin > value.dteMax) ctx.addIssue({ code: 'custom', path: ['dteMin'], message: 'Banda de DTE invertida' });
    if (value.deltaMin >= value.deltaMax) ctx.addIssue({ code: 'custom', path: ['deltaMin'], message: 'Banda de delta invertida' });
    const isPut = value.strategy === 'CASH_SECURED_PUT';
    if (isPut ? value.deltaMax >= 0 : value.deltaMin <= 0) {
      ctx.addIssue({ code: 'custom', path: ['deltaMin'], message: isPut ? 'La delta de un PUT debe ser negativa' : 'La delta de un CALL debe ser positiva' });
    }
  });
export type BacktestAutoRequest = z.infer<typeof BacktestAutoRequestSchema>;
export type BacktestAutoRequestInput = z.input<typeof BacktestAutoRequestSchema>;

export const BacktestAutoTradeSchema = z.strictObject({
  tradeId: z.string().min(1),
  entryDate: BacktestDateSchema,
  expiration: BacktestDateSchema,
  exitSession: BacktestDateSchema,
  strike: z.number().finite().positive(),
  contractSymbol: z.string().min(1).nullable(),
  syntheticContract: z.boolean(),
  premiumPerShare: NonNegative,
  premiumSource: PriceSourceSchema,
  entryDelta: z.number().finite().min(-1).max(1).nullable(),
  confluencePct: z.number().finite().min(0).max(100).nullable(),
  exitReason: BacktestExitReasonSchema,
  outcome: BacktestOutcomeSchema,
  totalPnl: Finite,
  collateral: z.number().finite().positive(),
  returnOnCollateralPct: Pct,
});
export type BacktestAutoTrade = z.infer<typeof BacktestAutoTradeSchema>;

export const BacktestAutoSummarySchema = z.strictObject({
  trades: z.number().int().nonnegative(),
  wins: z.number().int().nonnegative(),
  losses: z.number().int().nonnegative(),
  neutral: z.number().int().nonnegative(),
  winRatePct: Pct,
  totalPnl: Finite,
  maxCollateral: z.number().finite().positive().nullable(),
  totalReturnPct: Pct,
  estimatedPremiumTrades: z.number().int().nonnegative(),
  sessionsEvaluated: z.number().int().nonnegative(),
});
export type BacktestAutoSummary = z.infer<typeof BacktestAutoSummarySchema>;

export const BacktestAutoResultSchema = z.discriminatedUnion('status', [
  z.strictObject({
    status: z.literal('OK'),
    ...ResultCommonFields,
    trades: z.array(BacktestAutoTradeSchema),
    summary: BacktestAutoSummarySchema,
  }),
  z.strictObject(UnavailableFields),
]);
export type BacktestAutoResult = z.infer<typeof BacktestAutoResultSchema>;

/** Elige la causa con mayor precedencia entre las detectadas (BKT-29). */
export function pickBacktestReason(detected: readonly BacktestReasonCode[]): BacktestReasonCode | undefined {
  let best: BacktestReasonCode | undefined;
  for (const reason of detected) {
    if (best === undefined || BACKTEST_REASON_PRECEDENCE.indexOf(reason) < BACKTEST_REASON_PRECEDENCE.indexOf(best)) best = reason;
  }
  return best;
}
