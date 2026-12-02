import {
  CandleSchema, CoreEvaluationContextSchema, CoreEvidenceSchema, DomainFailureSchema,
  PositiveNumberSchema, NonNegativeNumberSchema, PositiveSafeIntegerSchema,
  UtcInstantSchema, availabilitySchema,
} from '@sixseven/contracts';

// Compose public contracts rather than adding a second schema dependency.
const Text = CoreEvidenceSchema.shape.metric.trim().min(1);
const Unknown = DomainFailureSchema.shape.details.unwrap();
const ObjectValue = CoreEvaluationContextSchema.pick({}).catchall(Unknown);
const Empty = CoreEvaluationContextSchema.pick({}).strip();
const Envelope = availabilitySchema(Unknown);
const Symbol = CoreEvaluationContextSchema.shape.symbol;
const Timeframe = Text.refine(x => x === '1Day' || x === '1Hour', 'Expected 1Day or 1Hour');
const Identity = CoreEvaluationContextSchema.extend({
  timeframe: Timeframe, asOf: UtcInstantSchema, evaluatedAt: UtcInstantSchema,
}).refine(x => Date.parse(x.asOf) <= Date.parse(x.evaluatedAt), 'asOf exceeds evaluatedAt');
const Policy = Empty.extend({
  id: Text, version: Text,
  pivotLeft: PositiveSafeIntegerSchema.max(998), pivotRight: PositiveSafeIntegerSchema.max(998),
  minTouchSeparationBars: PositiveSafeIntegerSchema.max(1000),
  levelToleranceFraction: NonNegativeNumberSchema.lt(1),
  ccMaxDistanceFraction: NonNegativeNumberSchema.lt(1).optional(),
  maxHistoryAgeSeconds: NonNegativeNumberSchema, maxQuoteAgeSeconds: NonNegativeNumberSchema,
}).refine(x => x.pivotLeft + x.pivotRight + 1 <= 1000, 'Pivot window exceeds 1000');
const Bar = Empty.extend({
  candle: CandleSchema.extend({ timestamp: UtcInstantSchema }), closedAt: UtcInstantSchema,
}).superRefine(({candle: c, closedAt}, ctx) => {
  if (c.low > Math.min(c.open, c.close) || c.high < Math.max(c.open, c.close) || c.low > c.high)
    ctx.addIssue({code: 'custom', path: ['candle'], message: 'Inconsistent OHLC'});
  if (c.time !== Math.floor(Date.parse(c.timestamp) / 1000))
    ctx.addIssue({code: 'custom', path: ['candle', 'time'], message: 'timestamp/time mismatch'});
  if (Date.parse(closedAt) < Date.parse(c.timestamp))
    ctx.addIssue({code: 'custom', path: ['closedAt'], message: 'Close before open'});
});
const History = Empty.extend({
  seriesId: Text, symbol: Symbol, timeframe: Timeframe, source: Text,
  priceAdjustment: Text.refine(x => x === 'RAW' || x === 'SPLIT_ADJUSTED', 'Invalid adjustment'),
  historicalRange: Empty.extend({from: UtcInstantSchema, to: UtcInstantSchema})
    .refine(x => Date.parse(x.from) <= Date.parse(x.to), 'Reversed range'),
  bars: Bar.array().max(1000),
}).superRefine((x, ctx) => {
  for (let i = 1; i < x.bars.length; i++) {
    const prev = x.bars[i - 1]!, current = x.bars[i]!;
    if (Date.parse(current.candle.timestamp) <= Date.parse(prev.candle.timestamp)
      || Date.parse(current.closedAt) <= Date.parse(prev.closedAt)
      || Date.parse(prev.closedAt) > Date.parse(current.candle.timestamp))
      ctx.addIssue({code: 'custom', path: ['bars', i], message: 'Unordered, duplicate or overlapping bars'});
  }
});
const Quote = Empty.extend({symbol: Symbol, source: Text, observedAt: UtcInstantSchema, spot: PositiveNumberSchema});

export type TechnicalPolicy = ReturnType<typeof Policy.parse>;
export type ClosedBar = ReturnType<typeof Bar.parse>;
export interface InputIssue { path: string; code: string; message: string }
export class TechnicalInputError extends Error {
  constructor(public readonly paths: readonly string[]) {
    super(`Invalid technical identity: ${paths.join(', ')}`);
    this.name = 'TechnicalInputError';
  }
}
interface Parser<T> {
  safeParse(value: unknown): {success: true; data: T} |
    {success: false; error: {issues: readonly {path: readonly PropertyKey[]; message: string}[]}};
}
function ownValue(value: unknown, keys: readonly PropertyKey[]): unknown {
  let result = value;
  for (const key of keys) {
    if (result === null || typeof result !== 'object' || !Object.hasOwn(result, key)) return undefined;
    result = Reflect.get(result, key);
  }
  return result;
}

/** No clock, calendar inference, coercion or payload mutation at this boundary. */
export function validateTechnicalInput(context: unknown) {
  const parsed = Identity.safeParse(context);
  if (!parsed.success) throw new TechnicalInputError(parsed.error.issues.map(x => x.path.map(String).join('.') || 'identity'));
  const identity = parsed.data;
  const issues: InputIssue[] = [];
  function issue(path: string, code: string, message: string) { issues.push({path, code, message}); }
  function read<T>(schema: Parser<T>, raw: unknown, path: string): T | undefined {
    const p = schema.safeParse(raw);
    if (p.success) return p.data;
    for (const error of p.error.issues) {
      issue([path, ...error.path.map(String)].filter(Boolean).join('.'),
        ownValue(raw, error.path) === undefined ? 'NOT_PROVIDED' : 'INVALID_DATA', error.message);
    }
    return undefined;
  }
  const raw = read(ObjectValue, identity.technicalInput, 'technicalInput');
  const field = (key: string) => ownValue(raw, [key]);
  const inputId = read(Text, field('inputId'), 'inputId');
  const currency = read(Text.refine(x => x === 'USD', 'Expected USD'), field('currency'), 'currency');
  const contractRef = field('contractRef') === undefined ? undefined : read(Text, field('contractRef'), 'contractRef');
  const isCc = identity.strategy === 'COVERED_CALL';
  const strike = isCc ? undefined : read(PositiveNumberSchema, field('strike'), 'strike');
  const policy = read(Policy, field('policy'), 'policy');
  if (isCc && policy && policy.ccMaxDistanceFraction === undefined)
    issue('policy.ccMaxDistanceFraction', 'NOT_PROVIDED', 'CC requires an explicit distance');

  function observation<T>(schema: Parser<T>, name: string): T | undefined {
    const envelope = read(Envelope, field(name), name);
    if (!envelope) return undefined;
    if (envelope.availability === 'UNAVAILABLE') {
      issue(name, envelope.reason.code, envelope.reason.message ?? 'Observation unavailable');
      return undefined;
    }
    return read(schema, envelope.value, `${name}.value`);
  }
  const history = observation(History, 'history');
  const quote = observation(Quote, 'quote');
  if (history && (history.symbol !== identity.symbol || history.timeframe !== identity.timeframe
    || Date.parse(history.historicalRange.to) > Date.parse(identity.asOf)))
    issue('history', 'INVALID_DATA', 'Series identity mismatch or range after asOf');
  if (quote && (quote.symbol !== identity.symbol || Date.parse(quote.observedAt) > Date.parse(identity.asOf)))
    issue('quote', 'INVALID_DATA', 'Quote identity mismatch or future observation');

  // Validate the ENTIRE series first, then filter. Future payload size/invalidity is never hidden.
  const bars = history?.bars.filter(x => Date.parse(x.candle.timestamp) >= Date.parse(history.historicalRange.from)
    && Date.parse(x.closedAt) <= Date.parse(history.historicalRange.to));
  const last = bars?.at(-1);
  const historyAgeSeconds = last ? (Date.parse(identity.asOf) - Date.parse(last.closedAt)) / 1000 : undefined;
  const quoteAgeSeconds = quote ? (Date.parse(identity.asOf) - Date.parse(quote.observedAt)) / 1000 : undefined;
  if (policy && bars && bars.length < policy.pivotLeft + policy.pivotRight + 1)
    issue('history', 'INSUFFICIENT_HISTORY', 'Not enough eligible closed bars for a confirmed pivot');
  if (policy && historyAgeSeconds !== undefined && historyAgeSeconds > policy.maxHistoryAgeSeconds)
    issue('history', 'STALE_DATA', 'History exceeds its maximum age');
  if (policy && quoteAgeSeconds !== undefined && quoteAgeSeconds > policy.maxQuoteAgeSeconds)
    issue('quote', 'STALE_DATA', 'Quote exceeds its maximum age');
  return {identity, inputId, currency, contractRef, strike, policy, history, quote, bars,
    historyAgeSeconds, quoteAgeSeconds, issues};
}
export type ValidatedTechnicalInput = ReturnType<typeof validateTechnicalInput>;
