import {
  availabilitySchema, CoreEvaluationContextSchema, CoreEvidenceSchema, CurrencySchema,
  DomainFailureSchema, FiniteNumberSchema, NonNegativeNumberSchema,
  PositiveNumberSchema, PositiveSafeIntegerSchema, UtcInstantSchema,
  type Availability, type CoreStrategy,
} from '@sixseven/contracts';

export interface EvaluationIdentity {
  readonly symbol: string;
  readonly strategy: CoreStrategy;
  readonly timeframe: string;
  readonly asOf: string;
  readonly evaluatedAt: string;
}

export class MonteCarloInputError extends Error {
  readonly code = 'INVALID_INPUT';

  constructor(readonly path: string) {
    super(`Entrada Monte Carlo inválida: ${path}`);
    this.name = 'MonteCarloInputError';
  }
}

function object(value: unknown): Record<string, unknown> | undefined {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
    ? value as Record<string, unknown> : undefined;
}

export function parseIdentity(value: unknown): EvaluationIdentity {
  const raw = object(value);
  const parsed = CoreEvaluationContextSchema.safeParse(value);
  if (!parsed.success) {
    const field = parsed.error.issues[0]?.path[0];
    throw new MonteCarloInputError(typeof field === 'string' ? field : 'context');
  }
  // The common schema has a timeframe default; this core requires it explicitly.
  if (typeof raw?.timeframe !== 'string' || raw.timeframe.trim().length === 0) {
    throw new MonteCarloInputError('timeframe');
  }
  function instant(field: 'asOf' | 'evaluatedAt'): string {
    const timestamp = UtcInstantSchema.safeParse(raw?.[field]);
    if (!timestamp.success) throw new MonteCarloInputError(field);
    return new Date(timestamp.data).toISOString();
  }
  const asOf = instant('asOf');
  const evaluatedAt = instant('evaluatedAt');
  if (Date.parse(asOf) > Date.parse(evaluatedAt)) throw new MonteCarloInputError('asOf');
  return { symbol: parsed.data.symbol, strategy: parsed.data.strategy,
    timeframe: raw.timeframe.trim(), asOf, evaluatedAt };
}

export const DAY_MS = 86_400_000;
export const YEAR_MS = 365 * DAY_MS;
export const MAX_HORIZON_DAYS = 366;

const Text = CoreEvidenceSchema.shape.metric.trim().min(1);
const Unknown = DomainFailureSchema.shape.details.unwrap();
const Empty = CoreEvaluationContextSchema.pick({}).strip();
const Envelope = availabilitySchema(Unknown);
const Header = Empty.extend({
  inputId: Text, contractId: Text, currency: CurrencySchema,
  optionType: Text.refine(x => x === 'CALL' || x === 'PUT'),
  expirationAt: UtcInstantSchema,
  contractQuantity: PositiveSafeIntegerSchema, contractMultiplier: PositiveSafeIntegerSchema,
  totalFees: NonNegativeNumberSchema,
  seed: PositiveSafeIntegerSchema.refine(x => x <= 2_147_483_646),
  policy: Empty.extend({ id: Text, approvalRef: Text,
    minPoP: FiniteNumberSchema.min(0).max(1), maxObservationAgeSeconds: PositiveNumberSchema }),
});
const Observation = Empty.extend({
  symbol: CoreEvaluationContextSchema.shape.symbol, source: Text, observedAt: UtcInstantSchema,
});
const ContractObservation = Observation.extend({
  contractId: Text, currency: CurrencySchema,
  optionType: Text.refine(x => x === 'CALL' || x === 'PUT'), expirationAt: UtcInstantSchema,
});
const Market = ContractObservation.extend({
  spot: NonNegativeNumberSchema, strike: PositiveNumberSchema, premiumPerUnit: NonNegativeNumberSchema,
});
const Volatility = ContractObservation.extend({ annualIV: NonNegativeNumberSchema });
const Drift = Observation.extend({ annualRate: FiniteNumberSchema });

type HeaderValue = ReturnType<typeof Header.parse>;
type ReasonCode = Extract<Availability<never>, { availability: 'UNAVAILABLE' }>['reason']['code'];
export interface InputIssue { readonly path: string; readonly code: ReasonCode }
export interface ObservationMetadata {
  readonly name: string; readonly source: string; readonly observedAt: string;
  readonly symbol: string; readonly ageSeconds: number;
}
export interface MonteCarloInput extends HeaderValue {
  readonly market: ReturnType<typeof Market.parse>;
  readonly volatility: ReturnType<typeof Volatility.parse>;
  readonly drift: ReturnType<typeof Drift.parse>;
  readonly units: number;
  readonly horizonMs: number;
  readonly timeToExpiryYears: number;
}
export interface ValidatedMonteCarloInput {
  readonly identity: EvaluationIdentity;
  readonly input: MonteCarloInput | null;
  readonly status: 'READY' | 'UNAVAILABLE' | 'DEGRADED';
  readonly issues: readonly InputIssue[];
  readonly observations: readonly ObservationMetadata[];
  readonly references: Readonly<Record<string, string | number>>;
}
interface Parser<T> {
  safeParse(value: unknown): { success: true; data: T } |
    { success: false; error: { issues: readonly { path: readonly PropertyKey[] }[] } };
}

/** Identity errors throw; an unusable snapshot is represented, never repaired. */
export function validateMonteCarloInput(value: unknown): ValidatedMonteCarloInput {
  const identity = parseIdentity(value);
  const snapshotValue = object(value)?.monteCarloInput;
  const raw = object(snapshotValue);
  const issues: InputIssue[] = [];
  const observations: ObservationMetadata[] = [];
  const references: Record<string, string | number> = {};
  let unavailableObservation = false;
  function issue(path: string, code: ReasonCode): void { issues.push({ path, code }); }
  function read<T>(schema: Parser<T>, data: unknown, path: string): T | undefined {
    const parsed = schema.safeParse(data);
    if (parsed.success) return parsed.data;
    for (const error of parsed.error.issues) {
      const parts = error.path.map(String);
      let at: unknown = data;
      for (const part of parts) at = object(at)?.[part];
      issue([path, ...parts].join('.'), at === undefined ? 'NOT_PROVIDED' : 'INVALID_INPUT');
    }
    return undefined;
  }
  const header = read(Header, snapshotValue, 'monteCarloInput');
  // Preserve independently valid correlation fields even if another header field fails.
  for (const key of ['inputId', 'contractId'] as const) {
    const parsed = Text.safeParse(raw?.[key]);
    if (parsed.success) references[key] = parsed.data;
  }
  const rawPolicy = object(raw?.policy);
  for (const [key, name] of [['id', 'policyId'], ['approvalRef', 'approvalRef']] as const) {
    const parsed = Text.safeParse(rawPolicy?.[key]);
    if (parsed.success) references[name] = parsed.data;
  }
  for (const key of ['minPoP', 'maxObservationAgeSeconds'] as const) {
    const parsed = Header.shape.policy.shape[key].safeParse(rawPolicy?.[key]);
    if (parsed.success) references[key] = parsed.data;
  }
  if (header) {
    if (header.optionType !== (identity.strategy === 'COVERED_CALL' ? 'CALL' : 'PUT')) {
      issue('monteCarloInput.optionType', 'INVALID_DATA');
    }
  }
  function observation<T extends ReturnType<typeof Observation.parse>>(
    schema: Parser<T>, name: string,
  ): T | undefined {
    const path = `monteCarloInput.${name}`;
    const envelope = read(Envelope, raw?.[name], path);
    if (!envelope) return undefined;
    if (envelope.availability === 'UNAVAILABLE') {
      unavailableObservation = true;
      issue(path, envelope.reason.code);
      return undefined;
    }
    const metadata = read(Observation, envelope.value, `${path}.value`);
    if (metadata) {
      const ageSeconds = (Date.parse(identity.asOf) - Date.parse(metadata.observedAt)) / 1000;
      observations.push({ name, ...metadata, ageSeconds });
      if (metadata.symbol !== identity.symbol || ageSeconds < 0) issue(path, 'INVALID_DATA');
      else if (header && ageSeconds > header.policy.maxObservationAgeSeconds) issue(path, 'STALE_DATA');
    }
    const observationValue = read(schema, envelope.value, `${path}.value`);
    if (header && observationValue && name !== 'drift') {
      const contract = ContractObservation.safeParse(observationValue);
      if (!contract.success || contract.data.contractId !== header.contractId
        || contract.data.currency !== header.currency || contract.data.optionType !== header.optionType
        || contract.data.expirationAt !== header.expirationAt) {
        issue(path, 'INVALID_DATA');
      }
    }
    return observationValue;
  }
  const market = observation(Market, 'market');
  const volatility = observation(Volatility, 'volatility');
  const drift = observation(Drift, 'drift');
  let input: MonteCarloInput | null = null;
  if (header && market && volatility && drift) {
    const units = header.contractQuantity * header.contractMultiplier;
    const horizonMs = Date.parse(header.expirationAt) - Date.parse(identity.asOf);
    if (!Number.isSafeInteger(units)) issue('monteCarloInput.units', 'INVALID_INPUT');
    if (horizonMs < 0 || horizonMs > MAX_HORIZON_DAYS * DAY_MS) {
      issue('monteCarloInput.expirationAt', 'INVALID_INPUT');
    }
    if (issues.length === 0) input = { ...header, market, volatility, drift,
      units, horizonMs, timeToExpiryYears: horizonMs / YEAR_MS };
  }
  const status = unavailableObservation || issues.some(x => x.code !== 'STALE_DATA') ? 'UNAVAILABLE'
    : issues.length > 0 ? 'DEGRADED' : 'READY';
  return { identity, input, status, issues, observations, references };
}
