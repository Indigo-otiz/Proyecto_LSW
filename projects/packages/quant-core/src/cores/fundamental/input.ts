import {
  CoreEvaluationContextSchema,
  CoreEvidenceSchema,
  DomainFailureSchema,
  FiniteNumberSchema,
  NonNegativeNumberSchema,
  UtcInstantSchema,
} from '@sixseven/contracts';

// Compose the public C00 Zod schemas; quant-core has no direct zod dependency.
const TextSchema = CoreEvidenceSchema.shape.metric.trim().min(1);
const UnknownSchema = DomainFailureSchema.shape.details.unwrap();
const ObjectSchema = CoreEvaluationContextSchema.pick({}).catchall(UnknownSchema);
const EmptySchema = CoreEvaluationContextSchema.pick({}).strip();

/** Identity requires explicit asOf/evaluatedAt: the evaluator never reads the system clock. */
export const FundamentalIdentitySchema = CoreEvaluationContextSchema.extend({
  asOf: UtcInstantSchema,
  evaluatedAt: UtcInstantSchema,
});

const MetricsSchema = EmptySchema.extend({
  eps: FiniteNumberSchema,
  revenueGrowthYoY: FiniteNumberSchema,
  debtToEquity: NonNegativeNumberSchema,
  operatingMargin: FiniteNumberSchema,
  currentRatio: NonNegativeNumberSchema, // 0 is a valid (critical) observation, not corrupt data
  quickRatio: NonNegativeNumberSchema,
  peRatio: FiniteNumberSchema.nullable().optional(),
});

/** Thresholds are caller-supplied; none is an approved production default. */
const PolicySchema = EmptySchema.extend({
  id: TextSchema.optional(),
  approvalRef: TextSchema.optional(),
  maxDebtToEquity: NonNegativeNumberSchema.optional(),
  minCurrentRatio: NonNegativeNumberSchema.optional(),
  minQuickRatio: NonNegativeNumberSchema.optional(),
  vetoCurrentRatio: NonNegativeNumberSchema.optional(),
  vetoQuickRatio: NonNegativeNumberSchema.optional(),
  ccMaxDebtToEquity: NonNegativeNumberSchema.optional(),
  ccMinOperatingMargin: FiniteNumberSchema.optional(),
  ccLiquidityMinOperatingMargin: FiniteNumberSchema.optional(),
  maxObservationAgeSeconds: NonNegativeNumberSchema.optional(),
  /**
   * Base de la frescura. Ausente = instante de obtención (`observedAt`, heredado). `SOURCE_DATES` = fecha de PUBLICACIÓN del
   * dato (`publishedAt`): una captura reciente no prueba que el dato subyacente lo sea; sin `publishedAt` → UNAVAILABLE.
   */
  freshnessBasis: TextSchema.refine(value => value === 'SOURCE_DATES', 'freshnessBasis must be SOURCE_DATES').optional(),
});

export type FundamentalMetrics = ReturnType<typeof MetricsSchema.parse>;
export type FundamentalPolicy = ReturnType<typeof PolicySchema.parse>;

export interface InputIssue {
  path: string;
  code: 'MISSING_DATA' | 'INVALID_DATA' | 'STALE_DATA';
  message: string;
}

/** Thrown when C00 identity cannot be established, so no valid CoreResultDTO can be built. */
export class FundamentalInputError extends Error {
  readonly issues: readonly string[];
  constructor(message: string, issues: readonly string[] = []) {
    super(message);
    this.name = 'FundamentalInputError';
    this.issues = issues;
  }
}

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

export function validateFundamentalInput(context: unknown) {
  const parsedIdentity = FundamentalIdentitySchema.safeParse(context);
  if (!parsedIdentity.success) {
    const issues = parsedIdentity.error.issues.map(
      issue => `${issue.path.map(String).join('.') || 'context'}: ${issue.message}`,
    );
    throw new FundamentalInputError(`Invalid fundamental evaluation context: ${issues.join('; ')}`, issues);
  }
  const identity = parsedIdentity.data;
  const issues: InputIssue[] = [];

  function read<T>(schema: Parser<T>, raw: unknown, path: string): T | undefined {
    const parsed = schema.safeParse(raw);
    if (parsed.success) return parsed.data;
    for (const issue of parsed.error.issues) {
      const field = issue.path.map(String).join('.');
      issues.push({
        path: field ? `${path}.${field}` : path,
        code: valueAt(raw, issue.path) === undefined ? 'MISSING_DATA' : 'INVALID_DATA',
        message: issue.message,
      });
    }
    return undefined;
  }

  if (Date.parse(identity.asOf) > Date.parse(identity.evaluatedAt)) {
    issues.push({ path: 'asOf', code: 'INVALID_DATA', message: 'asOf must not exceed evaluatedAt' });
  }

  const raw = read(ObjectSchema, identity.fundamentalInput, 'fundamentalInput');
  const field = (name: string) => raw?.[name];
  const observedAt = read(UtcInstantSchema, field('observedAt'), 'observedAt');
  // Fechas separadas: obtención (observedAt) ≠ publicación (publishedAt) ≠ período financiero (periodEnd). Nunca se infieren entre sí.
  const publishedAt = field('publishedAt') === undefined ? undefined : read(UtcInstantSchema, field('publishedAt'), 'publishedAt');
  const periodEnd = field('periodEnd') === undefined ? undefined : read(TextSchema.regex(/^\d{4}-\d{2}-\d{2}$/), field('periodEnd'), 'periodEnd');
  const source = field('source') === undefined ? undefined : read(TextSchema, field('source'), 'source');
  const metrics = read(MetricsSchema, field('metrics'), 'metrics');
  const policy = field('policy') === undefined ? undefined : read(PolicySchema, field('policy'), 'policy');

  let ageSeconds: number | undefined;
  const sourceDated = policy?.freshnessBasis === 'SOURCE_DATES';
  if (observedAt !== undefined && Date.parse(observedAt) > Date.parse(identity.asOf)) {
    issues.push({ path: 'observedAt', code: 'INVALID_DATA', message: 'observedAt must not exceed asOf' });
  }
  if (publishedAt !== undefined) {
    if (Date.parse(publishedAt) > Date.parse(identity.asOf)) issues.push({ path: 'publishedAt', code: 'INVALID_DATA', message: 'publishedAt must not exceed asOf' });
    else if (observedAt !== undefined && Date.parse(publishedAt) > Date.parse(observedAt)) {
      issues.push({ path: 'publishedAt', code: 'INVALID_DATA', message: 'publishedAt must not be later than the retrieval instant observedAt' });
    }
  }
  // Instante que fija la antigüedad: publicación (si la política lo exige) u obtención (heredado).
  const datedAt = sourceDated ? publishedAt : observedAt;
  if (sourceDated && publishedAt === undefined && field('publishedAt') === undefined) {
    issues.push({ path: 'publishedAt', code: 'MISSING_DATA', message: 'La política exige la fecha de publicación del dato; la fecha de obtención no la sustituye' });
  }
  if (datedAt !== undefined) {
    ageSeconds = (Date.parse(identity.asOf) - Date.parse(datedAt)) / 1000;
    if (ageSeconds < 0) {
      if (!sourceDated) issues.push({ path: 'observedAt', code: 'INVALID_DATA', message: 'observedAt must not exceed asOf' });
    } else if (policy?.maxObservationAgeSeconds !== undefined && ageSeconds > policy.maxObservationAgeSeconds) {
      issues.push({ path: sourceDated ? 'publishedAt' : 'observedAt', code: 'STALE_DATA', message: 'Observation exceeds the supplied maximum age' });
    }
  }

  if (policy) issues.push(...policyCoherenceIssues(policy));

  return { identity, observedAt, publishedAt, periodEnd, source, metrics, policy, ageSeconds, issues };
}

/** Reglas de coherencia entre campos de la política FUNDAMENTAL (FND-04 y techo CC). */
function policyCoherenceIssues(policy: FundamentalPolicy): InputIssue[] {
  const issues: InputIssue[] = [];
  const incoherent = (lower: number | undefined, upper: number | undefined, path: string, message: string) => {
    if (lower !== undefined && upper !== undefined && lower > upper) {
      issues.push({ path, code: 'INVALID_DATA', message });
    }
  };
  // Insolvency-veto safeguard: 0 < veto <= min. A zero boundary would make Zone 3 unreachable (ratios are >= 0).
  for (const name of ['vetoCurrentRatio', 'vetoQuickRatio'] as const) {
    if (policy[name] !== undefined && !(policy[name] > 0)) {
      issues.push({ path: `policy.${name}`, code: 'INVALID_DATA', message: 'Veto threshold must be strictly positive' });
    }
  }
  incoherent(policy.vetoCurrentRatio, policy.minCurrentRatio, 'policy.vetoCurrentRatio', 'Veto threshold must not exceed the healthy threshold');
  incoherent(policy.vetoQuickRatio, policy.minQuickRatio, 'policy.vetoQuickRatio', 'Veto threshold must not exceed the healthy threshold');
  incoherent(policy.maxDebtToEquity, policy.ccMaxDebtToEquity, 'policy.ccMaxDebtToEquity', 'CC ceiling must not be below the general ceiling');
  return issues;
}

/**
 * Validación completa de una política FUNDAMENTAL ([POL-03]): el mismo esquema y la misma coherencia que aplica
 * `validateFundamentalInput`, con los mismos `path` y `code`. Lista vacía si la política es válida.
 */
export function validateFundamentalPolicy(raw: unknown): InputIssue[] {
  const parsed = PolicySchema.safeParse(raw);
  if (!parsed.success) {
    return parsed.error.issues.map(issue => {
      const field = issue.path.map(String).join('.');
      return {
        path: field ? `policy.${field}` : 'policy',
        code: valueAt(raw, issue.path) === undefined ? 'MISSING_DATA' as const : 'INVALID_DATA' as const,
        message: issue.message,
      };
    });
  }
  return policyCoherenceIssues(parsed.data);
}

export type ValidatedFundamentalInput = ReturnType<typeof validateFundamentalInput>;
