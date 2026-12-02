import {
  available, unavailable, CoreEvaluationContextSchema, CoreEvidenceSchema,
  UtcInstantSchema, type Availability, type CoreEvaluationContext, type CoreEvidence,
} from '@sixseven/contracts';
import { analyzeTechnical, TECHNICAL_VERSION, type ClosedBar, type TechnicalPolicy } from '../tecnico/index.js';
import { fundamentalCore } from '../fundamental/index.js';

const Text = CoreEvidenceSchema.shape.metric.trim().min(1);
const Empty = CoreEvaluationContextSchema.pick({}).strip();
const Identity = CoreEvaluationContextSchema.extend({ asOf: UtcInstantSchema, evaluatedAt: UtcInstantSchema })
  .refine(c => Date.parse(c.asOf) <= Date.parse(c.evaluatedAt), 'asOf exceeds evaluatedAt');

export interface ObservationMetadata {
  observationId: string;
  symbol: string;
  source: string;
  observedAt: string;
  asOf: string;
  method: string;
  version: string;
}
export interface SupportAnalysisReference {
  id: string;
  symbol: string;
  timeframe: string;
  asOf: string;
  policyId: string;
  policyVersion: string;
  lastClosedAt: string;
  quoteObservedAt: string;
}
export type CspSupportObservation = ObservationMetadata & { analysisRef: SupportAnalysisReference } & (
  { majorSupport: number; supportTestCount: number } | { supportAssessment: 'NO_VALID_SUPPORT' }
);
export interface ObservationProjection<T> { observation: Availability<T>; trace: CoreEvidence[] }
type ReasonCode = Parameters<typeof unavailable>[0];
function missing(code: string, message: string): Availability<never> {
  const known: ReasonCode[] = ['NOT_PROVIDED', 'INVALID_DATA', 'STALE_DATA', 'DEPENDENCY_UNAVAILABLE'];
  return { availability: 'UNAVAILABLE', value: null,
    reason: { code: known.includes(code as ReasonCode) ? code as ReasonCode : 'DEPENDENCY_UNAVAILABLE', message: message.slice(0, 200) } };
}
function trace(domain: string, id: string, snapshot: unknown): CoreEvidence[] {
  return [{ metric: `OBS.${domain}.${id}`, observedValue: JSON.stringify(snapshot),
    thresholdValue: 'explicit identity/policy/asOf', interpretation: 'Original observations; auxiliary evidence, not a core vote' }];
}
function freshness(observedAt: string, asOf: string, maximum: number): Availability<never> | undefined {
  if (!Number.isFinite(maximum) || maximum < 0) return missing('INVALID_DATA', 'Explicit nonnegative observation age policy required');
  const age = (Date.parse(asOf) - Date.parse(observedAt)) / 1000;
  if (!Number.isFinite(age) || age < 0) return missing('INVALID_DATA', 'Observation after asOf or invalid date');
  if (age > maximum) return missing('STALE_DATA', 'Observation exceeds caller maximum age');
}
function missingAt(raw: unknown, keys: readonly PropertyKey[]): boolean {
  let value = raw;
  for (const key of keys) {
    if (value === null || typeof value !== 'object' || !Object.hasOwn(value, key)) return true;
    value = Reflect.get(value, key);
  }
  return value === undefined;
}
function invalidIdentity(domain: string,
  issues: readonly { path: readonly PropertyKey[]; message: string }[]): ObservationProjection<never> {
  return { observation: missing('INVALID_DATA', 'Invalid context identity; inspect validation trace'),
    trace: [{ metric: `OBS.${domain}.INVALID_CONTEXT`,
      observedValue: JSON.stringify(issues.map(i => ({ path: i.path.map(String).join('.'), message: i.message }))),
      thresholdValue: 'valid explicit context identity',
      interpretation: 'INVALID_DATA: rejected before domain calculation; no result fabricated' }] };
}

// This shape is read ONLY after the public C03 runtime validator succeeds. The
// module does not expose an unchecked prepared-analysis path or copy its parser.
interface CompleteTechnicalInput {
  inputId: string;
  policy: TechnicalPolicy;
  history: Availability<{ seriesId: string; source: string; symbol: string; timeframe: string;
    priceAdjustment: string; historicalRange: { from: string; to: string }; bars: ClosedBar[] }>;
  quote: Availability<{ symbol: string; source: string; observedAt: string; spot: number }>;
}

/**
 * Analyze once through public C03, then project its specific support observation.
 * The returned analysis can also supply the official visible technical result.
 * maxObservationAgeSeconds is supplied by the caller's C02 policy; no default.
 */
export function observeCspSupport(context: CoreEvaluationContext, maxObservationAgeSeconds: number) {
  const validated = Identity.safeParse(context);
  if (!validated.success) return { analysis: null, ...invalidIdentity('CSP', validated.error.issues) };
  if (validated.data.timeframe !== '1Day' && validated.data.timeframe !== '1Hour')
    return { analysis: null, ...invalidIdentity('CSP', [{ path: ['timeframe'], message: 'Expected 1Day or 1Hour for C03' }]) };
  const analysis = analyzeTechnical(context);
  const identity = analysis.result;
  const input = context.technicalInput as CompleteTechnicalInput;
  const id = `${identity.symbol}:${identity.asOf}:support`;
  const issue = analysis.issues[0];
  if (issue) return { analysis, observation: missing(issue.code, `${issue.path}: ${issue.message}`),
    trace: trace('CSP', id, { identity, issues: analysis.issues }) };
  if (identity.strategy !== 'CASH_SECURED_PUT'
    || input.history.availability !== 'AVAILABLE' || input.quote.availability !== 'AVAILABLE')
    return { analysis, observation: missing('INVALID_DATA', 'Complete CSP history and quote required'), trace: [] };
  const history = input.history.value, quote = input.quote.value;
  const last = history.bars.filter(b => Date.parse(b.candle.timestamp) >= Date.parse(history.historicalRange.from)
    && Date.parse(b.closedAt) <= Date.parse(history.historicalRange.to)).at(-1);
  if (!last) return { analysis, observation: missing('DEPENDENCY_UNAVAILABLE', 'No eligible closed bar at cutoff'),
    trace: trace('CSP', id, { historicalRange: history.historicalRange, issue: 'No eligible closed bar at cutoff' }) };
  const observedAt = Date.parse(last.closedAt) <= Date.parse(quote.observedAt) ? last.closedAt : quote.observedAt;
  const analysisRef: SupportAnalysisReference = { id: Text.parse(input.inputId), symbol: identity.symbol,
    timeframe: identity.timeframe, asOf: identity.asOf, policyId: Text.parse(input.policy.id),
    policyVersion: Text.parse(input.policy.version), lastClosedAt: last.closedAt, quoteObservedAt: quote.observedAt };
  const metadata: ObservationMetadata = { observationId: id, symbol: identity.symbol,
    source: `${Text.parse(history.source)}+${Text.parse(quote.source)}`, observedAt, asOf: identity.asOf,
    method: 'C03_VALIDATED_SUPPORT', version: TECHNICAL_VERSION };
  const support = analysis.selection.support;
  const evidence = trace('CSP', id, { ...metadata, analysisRef, policy: input.policy,
    seriesId: history.seriesId, priceAdjustment: history.priceAdjustment, historicalRange: history.historicalRange,
    historySource: history.source, quote, historyAgeSeconds: (Date.parse(identity.asOf) - Date.parse(last.closedAt)) / 1000,
    quoteAgeSeconds: (Date.parse(identity.asOf) - Date.parse(quote.observedAt)) / 1000,
    level: support, levels: analysis.levels });
  const stale = freshness(observedAt, identity.asOf, maxObservationAgeSeconds);
  if (stale) return { analysis, observation: stale, trace: evidence };
  if (support && (support.role !== 'SUPPORT' || !support.validated || support.touches.length < 2
    || !support.availableAt || Date.parse(support.availableAt) > Date.parse(identity.asOf)
    || support.members.some(p => Date.parse(p.confirmedAt) > Date.parse(identity.asOf))
    || !Number.isFinite(support.price) || support.price <= 0))
    return { analysis, observation: missing('INVALID_DATA', 'Inconsistent validated support at cutoff'), trace: evidence };
  const observation: CspSupportObservation = support
    ? { ...metadata, analysisRef, majorSupport: support.price, supportTestCount: support.touches.length }
    : { ...metadata, analysisRef, supportAssessment: 'NO_VALID_SUPPORT' };
  return { analysis, observation: available(observation), trace: evidence };
}

const FundamentalMetadata = Empty.extend({
  source: Text, observedAt: UtcInstantSchema, publishedAt: UtcInstantSchema,
  periodEnd: Text.optional(),
  policy: Empty.extend({ id: Text, approvalRef: Text }).passthrough(),
});
export interface FundamentalEligibilityObservation extends ObservationMetadata {
  eligibleToOwn: boolean;
  publishedAt: string;
  periodEnd?: string;
  policyId: string;
  policyRef: string;
}

/**
 * Caller composes policy once. Reuse public C05 unchanged, and return its result
 * for caller-local sharing. Presence of an account or metrics alone means nothing.
 */
export async function observeFundamentalEligibility(context: CoreEvaluationContext, maxObservationAgeSeconds: number) {
  const validated = Identity.safeParse(context);
  if (!validated.success) return { result: null, ...invalidIdentity('FUNDAMENTAL', validated.error.issues) };
  const identity = validated.data;
  const result = await fundamentalCore.evaluate(context);
  const id = `${identity.symbol}:${identity.asOf}:fundamental`;
  const parsed = FundamentalMetadata.safeParse(context.fundamentalInput);
  const evidence = trace('FUNDAMENTAL', id, { identity: { symbol: identity.symbol, strategy: identity.strategy,
    timeframe: identity.timeframe, asOf: identity.asOf }, input: context.fundamentalInput, result });
  if (identity.strategy !== 'CASH_SECURED_PUT')
    return { result, observation: missing('INVALID_DATA', 'CSP eligibility requires a CSP fundamental context'), trace: evidence };
  if (!parsed.success) {
    const absent = parsed.error.issues.some(i => missingAt(context.fundamentalInput, i.path));
    return { result, observation: missing(absent ? 'NOT_PROVIDED' : 'INVALID_DATA',
      'Fundamental metadata requires source, observation/publication dates and identified explicit policy'), trace: evidence };
  }
  const input = parsed.data;
  const stale = freshness(input.observedAt, identity.asOf, maxObservationAgeSeconds);
  if (stale) return { result, observation: stale, trace: evidence };
  if (result.status !== 'PASS' && result.status !== 'FAIL') {
    const issue = result.evidence.find(e => e.metric.startsWith('FND-01.issue.'));
    return { result, observation: missing(issue?.observedValue === 'MISSING_DATA' ? 'NOT_PROVIDED'
      : String(issue?.observedValue ?? 'DEPENDENCY_UNAVAILABLE'), 'C05 evidence unavailable; original reasons retained in trace'),
    trace: evidence };
  }
  const observation: FundamentalEligibilityObservation = { observationId: id, symbol: identity.symbol,
    source: input.source, observedAt: input.observedAt, asOf: identity.asOf,
    method: 'C05_CSP_POLICY', version: result.version, eligibleToOwn: result.status === 'PASS',
    publishedAt: input.publishedAt, ...(input.periodEnd === undefined ? {} : { periodEnd: input.periodEnd }),
    policyId: input.policy.id, policyRef: input.policy.approvalRef };
  return { result, observation: available(observation), trace: evidence };
}

export interface CcTrendObservation extends ObservationMetadata {
  trend: 'NEUTRAL' | 'SLIGHTLY_BULLISH' | 'OTHER';
}
const CcTrend = Empty.extend({
  observationId: Text, symbol: CoreEvaluationContextSchema.shape.symbol, source: Text,
  observedAt: UtcInstantSchema, method: Text, version: Text,
  trend: Text.refine(t => ['NEUTRAL', 'SLIGHTLY_BULLISH', 'OTHER'].includes(t), 'Explicit trend label required'),
});

/** Validate a caller-provided observation only. No classifier or label mapping. */
export function observeCcTrend(context: CoreEvaluationContext, raw: unknown,
  maxObservationAgeSeconds: number): ObservationProjection<CcTrendObservation> {
  const validated = Identity.safeParse(context);
  if (!validated.success) return invalidIdentity('CC', validated.error.issues);
  const identity = validated.data;
  const parsed = CcTrend.safeParse(raw);
  if (!parsed.success) return { observation: missing(parsed.error.issues.some(i => missingAt(raw, i.path))
    ? 'NOT_PROVIDED' : 'INVALID_DATA', 'Explicit CC trend needs identity, source/date and method/version'), trace: [] };
  const input = parsed.data;
  const evidence = trace('CC', input.observationId, { ...input, asOf: identity.asOf });
  if (identity.strategy !== 'COVERED_CALL' || input.symbol !== identity.symbol)
    return { observation: missing('INVALID_DATA', 'CC trend identity mismatch'), trace: evidence };
  const dated = freshness(input.observedAt, identity.asOf, maxObservationAgeSeconds);
  if (dated) return { observation: dated, trace: evidence };
  return { observation: available({ ...input, asOf: identity.asOf, trend: input.trend as CcTrendObservation['trend'] }),
    trace: evidence };
}

/**
 * [D1-05] Objective CC trend policy owned by ESTRATEGIA_PROPIA (decision of the D1 owner, 2026-11-26).
 * Uses ONLY verified closed daily bars at the cutoff; never TECNICO/INDICADORES verdicts, votes or channels.
 * - NEUTRAL: |20-session return| <= 3 %.
 * - SLIGHTLY_BULLISH: 20-session return in (3 %, 8 %] with the last close at or above its 50-session simple mean.
 * - OTHER: anything else (falling more than 3 %, rising more than 8 %, or rising while below the 50-session mean).
 * Fewer than 50 closed sessions, or a non-daily timeframe, means the trend is not determined (UNAVAILABLE).
 */
export const CC_TREND_POLICY = Object.freeze({
  id: 'C02_CC_TREND_RETURN20_SMA50', version: '1.0.0', timeframe: '1Day',
  smaSessions: 50, returnSessions: 20, neutralMaxAbsReturn: 0.03, slightlyBullishMaxReturn: 0.08,
});

export interface CcTrendClassification {
  trend: CcTrendObservation['trend'];
  lastClose: number;
  sma: number;
  periodReturn: number;
  sessions: number;
}

/** Deterministic classification of closes ordered oldest → newest; undefined when history is insufficient or invalid. */
export function classifyCcTrend(closes: readonly number[]): CcTrendClassification | undefined {
  const p = CC_TREND_POLICY;
  if (closes.length < Math.max(p.smaSessions, p.returnSessions + 1)) return undefined;
  if (closes.some(c => !Number.isFinite(c) || c <= 0)) return undefined;
  const lastClose = closes[closes.length - 1]!;
  const sma = closes.slice(-p.smaSessions).reduce((sum, c) => sum + c, 0) / p.smaSessions;
  const reference = closes[closes.length - 1 - p.returnSessions]!;
  const periodReturn = lastClose / reference - 1;
  if (![sma, periodReturn].every(Number.isFinite)) return undefined;
  // Bands compared multiplicatively (no subtraction) so that the inclusive 3 % / 8 % frontiers are exact.
  const neutral = lastClose >= reference * (1 - p.neutralMaxAbsReturn) && lastClose <= reference * (1 + p.neutralMaxAbsReturn);
  const slightlyBullish = !neutral && lastClose > reference * (1 + p.neutralMaxAbsReturn)
    && lastClose <= reference * (1 + p.slightlyBullishMaxReturn) && lastClose >= sma;
  const trend: CcTrendObservation['trend'] = neutral ? 'NEUTRAL' : slightlyBullish ? 'SLIGHTLY_BULLISH' : 'OTHER';
  return { trend, lastClose, sma, periodReturn, sessions: closes.length };
}

/**
 * Derive the CC trend observation from the verified history of the evaluation context. The context is validated by
 * the public C03 runtime validator (same path as `observeCspSupport`); only its closed bars are read, never its result.
 */
export function observeCcTrendFromHistory(context: CoreEvaluationContext,
  maxObservationAgeSeconds: number): ObservationProjection<CcTrendObservation> {
  const validated = Identity.safeParse(context);
  if (!validated.success) return invalidIdentity('CC', validated.error.issues);
  const identity = validated.data;
  if (identity.strategy !== 'COVERED_CALL')
    return { observation: missing('INVALID_DATA', 'CC trend requested for a non-CC evaluation'), trace: [] };
  const id = `${identity.symbol}:${identity.asOf}:cc-trend`;
  if (identity.timeframe !== CC_TREND_POLICY.timeframe)
    return { observation: missing('NOT_PROVIDED', `La tendencia CC usa sesiones diarias cerradas; ${identity.timeframe} no la determina.`),
      trace: trace('CC', id, { policy: CC_TREND_POLICY, timeframe: identity.timeframe }) };
  const analysis = analyzeTechnical(context);
  const issue = analysis.issues[0];
  if (issue) return { observation: missing(issue.code, `${issue.path}: ${issue.message}`),
    trace: trace('CC', id, { policy: CC_TREND_POLICY, issues: analysis.issues }) };
  const input = context.technicalInput as CompleteTechnicalInput;
  if (input.history.availability !== 'AVAILABLE')
    return { observation: missing('NOT_PROVIDED', 'Sin historial diario verificado para la tendencia CC.'), trace: [] };
  const history = input.history.value;
  const bars = history.bars.filter(b => Date.parse(b.candle.timestamp) >= Date.parse(history.historicalRange.from)
    && Date.parse(b.closedAt) <= Date.parse(history.historicalRange.to) && Date.parse(b.closedAt) <= Date.parse(identity.asOf));
  const last = bars.at(-1);
  const classification = classifyCcTrend(bars.map(b => b.candle.close));
  const metadata: ObservationMetadata = { observationId: id, symbol: identity.symbol, source: Text.parse(history.source),
    observedAt: last?.closedAt ?? identity.asOf, asOf: identity.asOf, method: CC_TREND_POLICY.id, version: CC_TREND_POLICY.version };
  const evidence = trace('CC', id, { ...metadata, policy: CC_TREND_POLICY, seriesId: history.seriesId,
    priceAdjustment: history.priceAdjustment, historicalRange: history.historicalRange, closedSessions: bars.length,
    ...(classification ? { lastClose: classification.lastClose, sma: classification.sma, periodReturn: classification.periodReturn } : {}) });
  if (!last || !classification)
    return { observation: missing('DEPENDENCY_UNAVAILABLE',
      `Historial insuficiente para la tendencia CC: ${bars.length} sesiones cerradas, se requieren ${CC_TREND_POLICY.smaSessions}.`), trace: evidence };
  const stale = freshness(last.closedAt, identity.asOf, maxObservationAgeSeconds);
  if (stale) return { observation: stale, trace: evidence };
  return { observation: available({ ...metadata, trend: classification.trend }), trace: evidence };
}
