import {
  availabilitySchema,
  CoreEvaluationContextSchema,
  CoreEvidenceSchema,
  CspAdequacyCheckSchema,
  CurrencySchema,
  DomainFailureSchema,
  FiniteNumberSchema,
  NonNegativeNumberSchema,
  NonNegativeSafeIntegerSchema,
  PositiveNumberSchema,
  PositiveSafeIntegerSchema,
  UtcInstantSchema,
} from '@sixseven/contracts';

// Compose the existing public Zod schemas; quant-core has no direct zod dependency.
const TextSchema = CoreEvidenceSchema.shape.metric.trim().min(1);
const BooleanSchema = CspAdequacyCheckSchema.shape.isAdequate;
const UnknownSchema = DomainFailureSchema.shape.details.unwrap();
const ObservationEnvelopeSchema = availabilitySchema(UnknownSchema);
const ObjectSchema = CoreEvaluationContextSchema.pick({}).catchall(UnknownSchema);
const EmptySchema = CoreEvaluationContextSchema.pick({}).strip();

export const EvaluationIdentitySchema = CoreEvaluationContextSchema.extend({
  asOf: UtcInstantSchema,
  evaluatedAt: UtcInstantSchema,
}).superRefine((value, ctx) => {
  if (Date.parse(value.asOf) > Date.parse(value.evaluatedAt)) {
    ctx.addIssue({ code: 'custom', path: ['asOf'], message: 'asOf must not exceed evaluatedAt' });
  }
});

/** Validate an actual calendar date, rejecting rollover such as February 30. */
export const ExpirationDateSchema = TextSchema.regex(/^\d{4}-\d{2}-\d{2}$/).refine(value => {
  const instant = Date.parse(`${value}T00:00:00.000Z`);
  return Number.isFinite(instant) && new Date(instant).toISOString().slice(0, 10) === value;
}, 'Invalid expiration calendar date');

const ObservationSchema = EmptySchema.extend({
  source: TextSchema,
  observedAt: UtcInstantSchema,
  symbol: CoreEvaluationContextSchema.shape.symbol,
});
const MarketSchema = ObservationSchema.extend({
  optionType: TextSchema.refine(value => value === 'CALL' || value === 'PUT', 'Expected CALL or PUT'),
  spot: PositiveNumberSchema,
  strike: PositiveNumberSchema,
  expirationDate: ExpirationDateSchema,
  deltaUnitLong: FiniteNumberSchema.min(-1).max(1),
  marketPremiumPerUnit: NonNegativeNumberSchema,
});
// EP-16/EP-17: the broker observation carries free shares (CC) or cash (CSP). Average cost and the user's
// willingness may travel inside it (legacy envelope) or as independent observations (`costBasis`, `declaration`),
// so that the absence of one field never hides another.
const CcAccountSchema = ObservationSchema.extend({
  availableShares: NonNegativeNumberSchema,
  averageCostPerShare: NonNegativeNumberSchema.optional(),
});
const CcCostBasisSchema = ObservationSchema.extend({ averageCostPerShare: NonNegativeNumberSchema });
const CspAccountSchema = ObservationSchema.extend({
  availableCash: NonNegativeNumberSchema,
  // [EP-10]/[EP-16] The acceptance is NOT part of the financial envelope: its type is checked separately so an invalid
  // value is reported as informative evidence instead of discarding the whole `account` observation (and its cash).
  willingToOwn: UnknownSchema.optional(),
});
const CspDeclarationSchema = ObservationSchema.extend({ willingToOwn: BooleanSchema });
const CcTechnicalSchema = ObservationSchema.extend({
  trend: TextSchema.refine(value => ['NEUTRAL', 'SLIGHTLY_BULLISH', 'OTHER'].includes(value), 'Invalid trend'),
});
const CspTechnicalSchema = ObservationSchema.extend({
  majorSupport: PositiveNumberSchema,
  supportTestCount: NonNegativeSafeIntegerSchema,
});
// EP-15 is a caller-attested complete analysis, never a fabricated price.
// C02 validates its local reference and dates; it does not import/calculate C03.
const CspNoSupportSchema = ObservationSchema.extend({
  supportAssessment: TextSchema.refine(value => value === 'NO_VALID_SUPPORT', 'Expected NO_VALID_SUPPORT'),
  analysisRef: EmptySchema.extend({
    id: TextSchema,
    symbol: CoreEvaluationContextSchema.shape.symbol,
    timeframe: TextSchema,
    asOf: UtcInstantSchema,
    policyId: TextSchema,
    policyVersion: TextSchema,
    lastClosedAt: UtcInstantSchema,
    quoteObservedAt: UtcInstantSchema,
  }),
});
const FundamentalSchema = ObservationSchema.extend({ eligibleToOwn: BooleanSchema });
/**
 * Bandas de selección de la estrategia (EP-04 DTE y EP-05 Delta) que el evaluador aplica cuando la política no las
 * indica. Son los valores vigentes antes de ser configurables: DTE 30–45 días calendario UTC (inclusivos) y |Delta| 0.20–0.35.
 * Delta se expresa en MAGNITUD; el evaluador la aplica con el signo del contrato (CALL positivo, PUT negativo).
 */
export const STRATEGY_PROPIA_DEFAULT_BANDS = Object.freeze({ dteMin: 30, dteMax: 45, deltaMin: 0.2, deltaMax: 0.35 });
const DeltaMagnitudeSchema = PositiveNumberSchema.refine(value => value <= 1, 'Delta magnitude must not exceed 1');
const PolicySchema = EmptySchema.extend({
  id: TextSchema,
  approvalRef: TextSchema,
  maxObservationAgeSeconds: NonNegativeNumberSchema,
  cspMinAnnualizedReturn: NonNegativeNumberSchema.optional(),
  dteMin: NonNegativeSafeIntegerSchema.optional(),
  dteMax: NonNegativeSafeIntegerSchema.optional(),
  deltaMin: DeltaMagnitudeSchema.optional(),
  deltaMax: DeltaMagnitudeSchema.optional(),
});

export interface InputIssue {
  path: string;
  code: string;
  message: string;
}

// Structural typing preserves schema inference without importing a second Zod API.
interface Parser<T> {
  safeParse(value: unknown):
    | { success: true; data: T }
    | { success: false; error: { issues: readonly { path: readonly PropertyKey[]; message: string }[] } };
}

/** Resolve a validation path only through own properties, never through a prototype. */
function valueAt(value: unknown, path: readonly PropertyKey[]): unknown {
  let current = value;
  for (const key of path) {
    if (current === null || typeof current !== 'object' || !Object.hasOwn(current, key)) return undefined;
    current = Reflect.get(current, key);
  }
  return current;
}

/** Calendar days in UTC, rather than elapsed local hours affected by DST. */
export function calculateDte(asOf: string, expirationDate: string): number {
  const date = new Date(asOf).toISOString().slice(0, 10);
  return (Date.parse(`${expirationDate}T00:00:00.000Z`) - Date.parse(`${date}T00:00:00.000Z`)) / 86_400_000;
}

/**
 * Identity errors throw: C00 cannot represent a DTO without a valid identity.
 * Financial errors are accumulated so the evaluator can return UNAVAILABLE and
 * retain other valid observations instead of silently replacing missing values.
 */
export function validateStrategyInput(context: unknown) {
  const identity = EvaluationIdentitySchema.parse(context);
  const issues: InputIssue[] = [];
  const observations: { name: string; source: string; observedAt: string; symbol: string; ageSeconds: number }[] = [];

  function read<T>(schema: Parser<T>, raw: unknown, path: string): T | undefined {
    const parsed = schema.safeParse(raw);
    if (parsed.success) return parsed.data;
    for (const issue of parsed.error.issues) {
      const field = issue.path.map(String).join('.');
      issues.push({
        path: field ? `${path}.${field}` : path,
        code: valueAt(raw, issue.path) === undefined ? 'NOT_PROVIDED' : 'INVALID_DATA',
        message: issue.message,
      });
    }
    return undefined;
  }

  const raw = read(ObjectSchema, identity.strategyInput, 'strategyInput');
  const field = (name: string) => raw?.[name];
  const inputId = read(TextSchema, field('inputId'), 'inputId');
  const contractId = read(TextSchema, field('contractId'), 'contractId');
  const currency = read(CurrencySchema, field('currency'), 'currency');
  const contractQuantity = read(PositiveSafeIntegerSchema, field('contractQuantity'), 'contractQuantity');
  const contractMultiplier = read(PositiveSafeIntegerSchema, field('contractMultiplier'), 'contractMultiplier');
  const totalFees = read(NonNegativeNumberSchema, field('totalFees'), 'totalFees');
  const policy = read(PolicySchema, field('policy'), 'policy');
  const isCc = identity.strategy === 'COVERED_CALL';
  if (!isCc && policy && policy.cspMinAnnualizedReturn === undefined) {
    issues.push({ path: 'policy.cspMinAnnualizedReturn', code: 'NOT_PROVIDED', message: 'An approved CSP threshold is required; no default exists' });
  }
  // The effective bands (supplied or default) must be coherent; an incoherent band is invalid input, never a silent PASS.
  if (policy) {
    const defaults = STRATEGY_PROPIA_DEFAULT_BANDS;
    if ((policy.dteMin ?? defaults.dteMin) > (policy.dteMax ?? defaults.dteMax)) {
      issues.push({ path: 'policy.dteMax', code: 'INVALID_DATA', message: 'dteMin must not exceed dteMax' });
    }
    if ((policy.deltaMin ?? defaults.deltaMin) > (policy.deltaMax ?? defaults.deltaMax)) {
      issues.push({ path: 'policy.deltaMax', code: 'INVALID_DATA', message: 'deltaMin must not exceed deltaMax' });
    }
  }

  // value contains metadata and financial fields together inside Availability.
  function observation<T>(schema: Parser<T>, name: string): T | undefined {
    const envelope = read(ObservationEnvelopeSchema, field(name), name);
    if (!envelope) return undefined;
    if (envelope.availability === 'UNAVAILABLE') {
      issues.push({ path: name, code: envelope.reason.code, message: envelope.reason.message ?? 'Required observation unavailable' });
      return undefined;
    }
    const metadata = read(ObservationSchema, envelope.value, `${name}.value`);
    if (!metadata) return undefined;
    const age = (Date.parse(identity.asOf) - Date.parse(metadata.observedAt)) / 1000;
    observations.push({ name, ...metadata, ageSeconds: age });
    const value = read(schema, envelope.value, `${name}.value`);
    if (value === undefined) return undefined;
    if (metadata.symbol !== identity.symbol || age < 0) {
      issues.push({ path: name, code: 'INVALID_DATA', message: 'Observation symbol mismatch or observation after asOf' });
      return undefined;
    }
    if (policy && age > policy.maxObservationAgeSeconds) {
      issues.push({ path: name, code: 'STALE_DATA', message: 'Observation exceeds the approved maximum age' });
      return undefined;
    }
    return value;
  }

  let market = observation(MarketSchema, 'market');
  if (market && market.optionType !== (isCc ? 'CALL' : 'PUT')) {
    issues.push({ path: 'market.optionType', code: 'INVALID_DATA', message: 'Option type does not match strategy' });
    market = undefined;
  }
  const ccAccount = isCc ? observation(CcAccountSchema, 'account') : undefined;
  const cspAccount = isCc ? undefined : observation(CspAccountSchema, 'account');
  const provided = (name: string) => raw !== undefined && Object.hasOwn(raw, name);

  /**
   * One field read either from its own observation or from the legacy account envelope. A separate observation
   * that contradicts the envelope is INVALID_DATA; a field absent from a valid envelope is NOT_PROVIDED.
   */
  function independentField<T extends number | boolean>(
    name: 'declaration' | 'costBasis', key: 'willingToOwn' | 'averageCostPerShare',
    schema: Parser<Record<string, unknown>>, envelope: Record<string, unknown> | undefined,
  ): T | undefined {
    if (provided(name)) {
      const own = observation(schema, name);
      const legacy = valueAt(field('account'), ['value', key]);
      if (own && legacy !== undefined && legacy !== own[key]) {
        issues.push({ path: name, code: 'INVALID_DATA', message: `${name} contradicts account.${key}` });
        return undefined;
      }
      return own?.[key] as T | undefined;
    }
    if (!envelope) return undefined;
    if (envelope[key] === undefined) {
      issues.push({ path: `account.value.${key}`, code: 'NOT_PROVIDED', message: `Falta cuenta.${key}; null no equivale a cero.` });
      return undefined;
    }
    if (key === 'willingToOwn' && typeof envelope[key] !== 'boolean') {
      issues.push({ path: `account.value.${key}`, code: 'INVALID_DATA', message: `cuenta.${key} debe ser booleano; se conserva como dato inválido, sin inventar una aceptación.` });
      return undefined;
    }
    return envelope[key] as T;
  }
  // [EP-10]/[EP-16] The CSP assignment acceptance is an order-confirmation condition, not an analysis input:
  // whatever happens while reading it (absent, stale, invalid, contradictory) is kept apart from `issues`,
  // so it is reported as informative evidence and never enters the [EP-11] aggregation.
  const issuesBeforeAcceptance = issues.length;
  const willingToOwn = isCc ? undefined
    : independentField<boolean>('declaration', 'willingToOwn', CspDeclarationSchema, cspAccount);
  const acceptanceIssues = issues.splice(issuesBeforeAcceptance);
  const averageCostPerShare = isCc
    ? independentField<number>('costBasis', 'averageCostPerShare', CcCostBasisSchema, ccAccount) : undefined;
  const ccTechnical = isCc ? observation(CcTechnicalSchema, 'technical') : undefined;
  const negativeDeclared = valueAt(field('technical'), ['value', 'supportAssessment']) !== undefined;
  const cspTechnical = isCc || negativeDeclared ? undefined : observation(CspTechnicalSchema, 'technical');
  let cspSupportAbsent = isCc || !negativeDeclared ? undefined : observation(CspNoSupportSchema, 'technical');
  if (cspSupportAbsent) {
    const ref = cspSupportAbsent.analysisRef;
    const cutoff = Date.parse(identity.asOf);
    if (ref.symbol !== identity.symbol || ref.timeframe !== identity.timeframe
      || Date.parse(ref.asOf) !== cutoff
      || Date.parse(ref.lastClosedAt) > cutoff || Date.parse(ref.quoteObservedAt) > cutoff
      || Date.parse(cspSupportAbsent.observedAt) !== Math.min(Date.parse(ref.lastClosedAt), Date.parse(ref.quoteObservedAt))
      || valueAt(field('technical'), ['value', 'majorSupport']) !== undefined
      || valueAt(field('technical'), ['value', 'supportTestCount']) !== undefined) {
      issues.push({ path: 'technical.analysisRef', code: 'INVALID_DATA',
        message: 'Negative support needs a coherent cutoff/reference and no invented price or count' });
      cspSupportAbsent = undefined;
    }
  }
  const fundamental = isCc ? undefined : observation(FundamentalSchema, 'fundamental');

  let units: number | undefined;
  if (contractQuantity !== undefined && contractMultiplier !== undefined) {
    const product = contractQuantity * contractMultiplier;
    if (Number.isSafeInteger(product)) units = product;
    else issues.push({ path: 'units', code: 'INVALID_DATA', message: 'Quantity times multiplier must be a safe integer' });
  }

  return {
    identity, inputId, contractId, currency, contractQuantity, contractMultiplier,
    totalFees, policy, market, ccTechnical, cspTechnical, cspSupportAbsent,
    availableShares: ccAccount?.availableShares, averageCostPerShare,
    availableCash: cspAccount?.availableCash, willingToOwn, acceptanceIssues,
    fundamental, units, issues, observations,
    dte: market ? calculateDte(identity.asOf, market.expirationDate) : undefined,
  };
}

export type ValidatedStrategyInput = ReturnType<typeof validateStrategyInput>;
