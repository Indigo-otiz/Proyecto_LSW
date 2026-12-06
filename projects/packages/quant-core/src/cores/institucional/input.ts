import {
  CoreEvaluationContextSchema,
  CoreEvidenceSchema,
  DomainFailureSchema,
  FiniteNumberSchema,
  NonNegativeNumberSchema,
  NonNegativeSafeIntegerSchema,
  PositiveNumberSchema,
  UtcInstantSchema,
} from '@sixseven/contracts';
import { isEarlyClose, isMarketHoliday } from './marketCalendar.js';

// Compose the public C00 Zod schemas; quant-core has no direct zod dependency.
const TextSchema = CoreEvidenceSchema.shape.metric.trim().min(1);
const UnknownSchema = DomainFailureSchema.shape.details.unwrap();
const ObjectSchema = CoreEvaluationContextSchema.pick({}).catchall(UnknownSchema);
const EmptySchema = CoreEvaluationContextSchema.pick({}).strip();

/** Identity requires explicit asOf/evaluatedAt: the evaluator never reads the system clock. */
export const InstitutionalIdentitySchema = CoreEvaluationContextSchema.extend({
  asOf: UtcInstantSchema,
  evaluatedAt: UtcInstantSchema,
});

const OCC_PATTERN = /^([A-Z]{1,6})(\d{6})([CP])(\d{8})$/;

const MARKET_DATE_FORMAT = new Intl.DateTimeFormat('en-US', {
  timeZone: 'America/New_York',
  year: 'numeric',
  month: '2-digit',
  day: '2-digit',
});

/**
 * US market calendar date (YYYY-MM-DD, America/New_York) of an ISO instant. Pure: it depends only on its
 * argument, never on the system clock. DST is resolved by the time zone database.
 */
export function marketDateOf(instant: string): string {
  const parts = Object.fromEntries(MARKET_DATE_FORMAT.formatToParts(new Date(instant)).map(part => [part.type, part.value]));
  return `${parts.year}-${parts.month}-${parts.day}`;
}

/** Validate a real calendar date, rejecting rollover such as 2026-02-30. */
export const ExpirationDateSchema = TextSchema.regex(/^\d{4}-\d{2}-\d{2}$/).refine(value => {
  const instant = Date.parse(`${value}T00:00:00.000Z`);
  return Number.isFinite(instant) && new Date(instant).toISOString().slice(0, 10) === value;
}, 'Invalid expiration calendar date');

const StrikeSchema = EmptySchema.extend({
  strike: PositiveNumberSchema,
  callOi: NonNegativeSafeIntegerSchema,
  putOi: NonNegativeSafeIntegerSchema,
  callVolume: NonNegativeSafeIntegerSchema.optional(),
  putVolume: NonNegativeSafeIntegerSchema.optional(),
});

/**
 * Cobertura DECLARADA de una métrica (INS-08): sobre cuántos contratos del vencimiento se construyó el agregado.
 * Se declara en números absolutos; el porcentaje se deriva. `publishedContracts` nunca puede exceder el total.
 */
const CoverageSchema = EmptySchema.extend({
  publishedContracts: NonNegativeSafeIntegerSchema,
  totalContracts: NonNegativeSafeIntegerSchema,
  /** INS-14: sesión de la que proceden TODAS las barras del agregado. Ausente cuando ningún contrato publicó barra. */
  sessionDate: ExpirationDateSchema.optional(),
}).refine(value => value.publishedContracts <= value.totalContracts, 'publishedContracts must not exceed totalContracts');

const OiCoverageSchema = EmptySchema.extend({
  publishedContracts: NonNegativeSafeIntegerSchema,
  totalContracts: NonNegativeSafeIntegerSchema,
  /** Strikes con AMBAS patas publicadas, que son los utilizables para Max Pain y el PCR de interés abierto. */
  usableStrikes: NonNegativeSafeIntegerSchema,
  totalStrikes: NonNegativeSafeIntegerSchema,
}).refine(value => value.publishedContracts <= value.totalContracts, 'publishedContracts must not exceed totalContracts')
  .refine(value => value.usableStrikes <= value.totalStrikes, 'usableStrikes must not exceed totalStrikes');

const MarketSchema = EmptySchema.extend({
  expirationDate: ExpirationDateSchema,
  spotPrice: PositiveNumberSchema,
  selectedStrike: PositiveNumberSchema,
  /** Agregados de volumen sobre los contratos CON barra publicada; su suficiencia la decide el mínimo de política. */
  putVolume: NonNegativeSafeIntegerSchema.optional(),
  callVolume: NonNegativeSafeIntegerSchema.optional(),
  /** Cobertura declarada por métrica (INS-08). Ausente = no declarada: la métrica no se calcula (INS-09). */
  oiCoverage: OiCoverageSchema.optional(),
  volumeCoverage: CoverageSchema.optional(),
  putOpenInterest: NonNegativeSafeIntegerSchema,
  callOpenInterest: NonNegativeSafeIntegerSchema,
  currentTotalVolume: NonNegativeSafeIntegerSchema.optional(),
  /** AISLADO, solo compatibilidad histórica: media agregada de la cadena. NO es la línea base de INS-04 por contrato. */
  avgDailyVolume20D: PositiveNumberSchema.optional(),
  /** Fecha OFICIAL (YYYY-MM-DD) del interés abierto publicado por la fuente (último cierre disponible). */
  openInterestDate: ExpirationDateSchema.optional(),
  /** Instante, fechado por la fuente, de la última cotización del contrato seleccionado (frescura intradía). */
  quoteAsOf: UtcInstantSchema.optional(),
});

/**
 * Cobertura declarada del historial de sesiones del contrato (INS-11): cuántas de las sesiones solicitadas publicó
 * realmente el proveedor. Es el universo sobre el que se calculó la media; sin ella el valor no es interpretable.
 */
const SessionCoverageSchema = EmptySchema.extend({
  publishedSessions: NonNegativeSafeIntegerSchema,
  requestedSessions: NonNegativeSafeIntegerSchema,
  /** Rango real de la línea base: las sesiones publicadas pueden no ser las inmediatamente anteriores al corte. */
  firstSessionDate: ExpirationDateSchema.optional(),
  lastSessionDate: ExpirationDateSchema.optional(),
});

/**
 * Línea base de INS-04 por contrato: media de las sesiones previas PUBLICADAS del contrato OCC seleccionado, nunca
 * mezclada con el agregado de la cadena. El nombre `avgDailyVolume20D` se conserva por compatibilidad del contrato
 * de entrada, pero su universo real es el declarado en `sessionCoverage` (INS-11), que puede ser menor que 20.
 */
const ContractVolumeSchema = EmptySchema.extend({
  contractSymbol: TextSchema.regex(OCC_PATTERN),
  avgDailyVolume20D: PositiveNumberSchema,
  sessionCount: NonNegativeSafeIntegerSchema,
  sessionCoverage: SessionCoverageSchema.optional(),
  /** Volumen del contrato en la sesión `currentSessionDate`, de la MISMA fuente que la línea base. Ausente ≠ 0. */
  currentVolume: NonNegativeSafeIntegerSchema.optional(),
  currentSessionDate: ExpirationDateSchema.optional(),
});

/** Thresholds are caller-supplied; none is an approved production default. */
const PolicySchema = EmptySchema.extend({
  id: TextSchema.optional(),
  approvalRef: TextSchema.optional(),
  maxPcrCsp: NonNegativeNumberSchema.optional(),
  maxPcrOi: NonNegativeNumberSchema.optional(),
  unusualVolumeThreshold: PositiveNumberSchema.optional(),
  minCallOiConcentrationFraction: FiniteNumberSchema.min(0).max(1).optional(),
  /**
   * Cobertura mínima por métrica (INS-09). Las fija la política aprobada; el evaluador NO tiene valores propios y sin
   * ellas la métrica correspondiente no se calcula. Fracción de contratos del vencimiento, en (0,1].
   */
  minOiCoverageFraction: FiniteNumberSchema.gt(0).max(1).optional(),
  minVolumeCoverageFraction: FiniteNumberSchema.gt(0).max(1).optional(),
  /** Cobertura mínima del historial de sesiones del contrato para la línea base de INS-04 (INS-11), en (0,1]. */
  minVolumeHistoryCoverageFraction: FiniteNumberSchema.gt(0).max(1).optional(),
  maxObservationAgeSeconds: NonNegativeNumberSchema.optional(),
  /**
   * Ausente = frescura sobre la captura (`observedAt`, heredado). `SOURCE_DATES` = frescura de la COTIZACIÓN con su
   * fecha de la fuente (`market.quoteAsOf`) y fecha oficial del interés abierto (`market.openInterestDate`, sin regla intradía).
   */
  freshnessBasis: TextSchema.refine(value => value === 'SOURCE_DATES', 'freshnessBasis must be SOURCE_DATES').optional(),
});

export type StrikeOiData = ReturnType<typeof StrikeSchema.parse>;
export type InstitutionalPolicy = ReturnType<typeof PolicySchema.parse>;
export type InstitutionalMarket = ReturnType<typeof MarketSchema.parse> & { strikes: StrikeOiData[] };

export const MIN_STRIKES = 3;
export const INS04_SESSIONS = 20;

export type ContractVolume = ReturnType<typeof ContractVolumeSchema.parse>;

/** Descompone un símbolo OCC (RAÍZ + yymmdd + C|P + strike×1000 en 8 dígitos). */
export function parseOcc(symbol: string) {
  const m = OCC_PATTERN.exec(symbol);
  return m ? { root: m[1]!, expirationDate: `20${m[2]!.slice(0, 2)}-${m[2]!.slice(2, 4)}-${m[2]!.slice(4, 6)}`, side: m[3] as 'C' | 'P', strike: Number(m[4]) / 1000 } : undefined;
}

export interface InputIssue {
  path: string;
  code: 'MISSING_DATA' | 'INVALID_DATA' | 'STALE_DATA' | 'INVALID_OPTION_CHAIN';
  message: string;
}

/** Thrown when C00 identity cannot be established, so no valid CoreResultDTO can be built. */
export class InstitutionalInputError extends Error {
  readonly issues: readonly string[];
  constructor(message: string, issues: readonly string[] = []) {
    super(message);
    this.name = 'InstitutionalInputError';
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

const CLOSE_FORMAT = new Intl.DateTimeFormat('en-US', { timeZone: 'America/New_York', hour: '2-digit', hourCycle: 'h23' });

/**
 * Cierre de una fecha de mercado, como instante UTC: 16:00 America/New_York, o 13:00 en los cierres anticipados del
 * calendario NYSE (`marketCalendar.ts`). Fuera de la cobertura del calendario rige el horario regular.
 */
export function marketCloseOf(date: string): number {
  const closeHour = isEarlyClose(date) ? 13 : 16;
  for (const utcHour of [17, 18, 20, 21]) {
    const candidate = Date.parse(`${date}T${utcHour}:00:00.000Z`);
    if (Number(CLOSE_FORMAT.format(new Date(candidate))) === closeHour) return candidate;
  }
  return Date.parse(`${date}T21:00:00.000Z`);
}

/**
 * Apertura regular (09:30 America/New_York) de una fecha de mercado, como instante UTC. Hermana de `marketCloseOf`:
 * prueba 13:30Z y 14:30Z y se queda con la que caiga a las 09:00 en Nueva York, de modo que el horario de verano lo
 * resuelve la base de datos de zonas horarias y no una constante. SIN CALENDARIO: ignora festivos y cierres
 * anticipados, igual que `marketCloseOf` (INS-13-C).
 */
export function marketOpenOf(date: string): number {
  for (const utcHour of [13, 14]) {
    const candidate = Date.parse(`${date}T${utcHour}:30:00.000Z`);
    if (Number(CLOSE_FORMAT.format(new Date(candidate))) === 9) return candidate;
  }
  return Date.parse(`${date}T14:30:00.000Z`);
}

/** Día de la semana (0 domingo … 6 sábado) de una fecha de mercado, leída a mediodía UTC para evitar bordes de zona. */
function weekdayOf(date: string): number {
  return new Date(Date.parse(`${date}T12:00:00.000Z`)).getUTCDay();
}

/** Día sin sesión: fin de semana o festivo del calendario NYSE. */
const isNonSessionDay = (date: string): boolean => [0, 6].includes(weekdayOf(date)) || isMarketHoliday(date);

/** Fecha de mercado anterior saltando fines de semana y festivos del calendario (INS-13-C). */
function previousWeekday(date: string): string {
  let instant = Date.parse(`${date}T12:00:00.000Z`);
  do {
    instant -= 86_400_000;
  } while (isNonSessionDay(new Date(instant).toISOString().slice(0, 10)));
  return new Date(instant).toISOString().slice(0, 10);
}

/** Sesión bursátil de referencia para juzgar la frescura, y si la sesión regular estaba abierta en el corte. */
export interface ReferenceSession {
  /** Fecha de mercado de la última sesión regular en curso o cerrada en o antes del corte. */
  readonly date: string;
  /** `true` solo entre la apertura (inclusive) y el cierre (exclusive) de un día hábil. */
  readonly isOpen: boolean;
}

/**
 * Resuelve la sesión de referencia de un corte (INS-07, INS-13). Pura: depende solo de su argumento.
 *
 * - Fin de semana → la última sesión es el viernes anterior, con el mercado cerrado.
 * - Día hábil, corte en [apertura, cierre) → esa misma sesión, abierta.
 * - Día hábil, corte en o después del cierre → esa misma sesión, ya cerrada.
 * - Día hábil, corte anterior a la apertura → la sesión hábil anterior, cerrada.
 *
 * Con el calendario NYSE (`marketCalendar.ts`, 2026–2027) un festivo entre semana no es sesión y un cierre anticipado cierra
 * a las 13:00 ET. Fuera de esa cobertura rige el horario regular y la limitación se declara en el resultado (INS-13-C).
 */
export function referenceSessionOf(asOf: string): ReferenceSession {
  const marketDate = marketDateOf(asOf);
  const instant = Date.parse(asOf);
  if (isNonSessionDay(marketDate)) return { date: previousWeekday(marketDate), isOpen: false };
  if (instant >= marketCloseOf(marketDate)) return { date: marketDate, isOpen: false };
  if (instant >= marketOpenOf(marketDate)) return { date: marketDate, isOpen: true };
  return { date: previousWeekday(marketDate), isOpen: false };
}

export function validateInstitutionalInput(context: unknown) {
  const parsedIdentity = InstitutionalIdentitySchema.safeParse(context);
  if (!parsedIdentity.success) {
    const issues = parsedIdentity.error.issues.map(
      issue => `${issue.path.map(String).join('.') || 'context'}: ${issue.message}`,
    );
    throw new InstitutionalInputError(`Invalid institutional evaluation context: ${issues.join('; ')}`, issues);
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

  const raw = read(ObjectSchema, identity.institutionalInput, 'institutionalInput');
  const field = (name: string) => raw?.[name];
  const observedAt = read(UtcInstantSchema, field('observedAt'), 'observedAt');
  const source = field('source') === undefined ? undefined : read(TextSchema, field('source'), 'source');
  const policy = field('policy') === undefined ? undefined : read(PolicySchema, field('policy'), 'policy');

  const contractVolume = field('contractVolume') === undefined ? undefined : read(ContractVolumeSchema, field('contractVolume'), 'contractVolume');

  const marketRaw = read(ObjectSchema, field('market'), 'market');
  const marketScalars = marketRaw ? read(MarketSchema, marketRaw, 'market') : undefined;

  // Option chain: at least MIN_STRIKES strictly ascending strikes for the single expiration.
  let strikes: StrikeOiData[] | undefined;
  if (marketRaw) {
    const rawStrikes = marketRaw.strikes;
    if (!Array.isArray(rawStrikes) || rawStrikes.length < MIN_STRIKES) {
      issues.push({
        path: 'market.strikes',
        code: 'INVALID_OPTION_CHAIN',
        message: `The option chain must contain at least ${MIN_STRIKES} strikes with Open Interest`,
      });
    } else {
      const parsed = rawStrikes.map((item, index) => read(StrikeSchema, item, `market.strikes.${index}`));
      if (parsed.every((item): item is StrikeOiData => item !== undefined)) {
        const ascending = parsed.every((item, index) => index === 0 || item.strike > (parsed[index - 1] as StrikeOiData).strike);
        if (ascending) strikes = parsed;
        else issues.push({ path: 'market.strikes', code: 'INVALID_DATA', message: 'Strikes must be unique and strictly ascending' });
      }
    }
  }

  if (marketScalars && marketScalars.putVolume !== undefined && marketScalars.callVolume !== undefined && marketScalars.currentTotalVolume !== undefined && marketScalars.currentTotalVolume !== marketScalars.putVolume + marketScalars.callVolume) {
    issues.push({
      path: 'market.currentTotalVolume',
      code: 'INVALID_DATA',
      message: 'currentTotalVolume must equal putVolume + callVolume',
    });
  }

  // An expiration before the market date of asOf is already expired: the chain cannot be evaluated.
  // The same day is valid (ISO dates compare lexicographically).
  if (marketScalars && marketScalars.expirationDate < marketDateOf(identity.asOf)) {
    issues.push({
      path: 'market.expirationDate',
      code: 'INVALID_DATA',
      message: `expirationDate ${marketScalars.expirationDate} is before the market date of asOf (${marketDateOf(identity.asOf)}, America/New_York)`,
    });
  }

  // La cobertura declarada debe corresponder a los strikes ENTREGADOS (INS-08): declarar más utilizables de los que
  // viajan en el snapshot inflaría la cobertura aparente y haría pasar por suficiente lo que no lo es.
  if (marketScalars?.oiCoverage !== undefined && strikes && marketScalars.oiCoverage.usableStrikes !== strikes.length) {
    issues.push({
      path: 'market.oiCoverage.usableStrikes',
      code: 'INVALID_DATA',
      message: `market.oiCoverage.usableStrikes (${marketScalars.oiCoverage.usableStrikes}) must match the number of strikes delivered (${strikes.length})`,
    });
  }

  // The listed strikes may be a subset of the expiration, so an aggregate may exceed their sum
  // but never fall below it; otherwise ratios and Call OI concentrations would be corrupt.
  if (marketScalars && strikes) {
    const sum = (pick: (item: StrikeOiData) => number | undefined) => strikes.reduce((total, item) => total + (pick(item) ?? 0), 0);
    const aggregates: [string, number, number][] = [
      ['callOpenInterest', marketScalars.callOpenInterest, sum(item => item.callOi)],
      ['putOpenInterest', marketScalars.putOpenInterest, sum(item => item.putOi)],
      ...(marketScalars.callVolume !== undefined ? [['callVolume', marketScalars.callVolume, sum(item => item.callVolume)] as [string, number, number]] : []),
      ...(marketScalars.putVolume !== undefined ? [['putVolume', marketScalars.putVolume, sum(item => item.putVolume)] as [string, number, number]] : []),
    ];
    for (const [name, aggregate, listed] of aggregates) {
      if (aggregate < listed) {
        issues.push({
          path: `market.${name}`,
          code: 'INVALID_DATA',
          message: `market.${name} (${aggregate}) must not be lower than the sum of the listed strikes (${listed})`,
        });
      }
    }
  }

  // INS-04 por contrato: el contrato de la línea base debe ser el seleccionado (subyacente, vencimiento, lado y strike);
  // si no, numerador y denominador describirían instrumentos distintos. El número de sesiones lo gobierna INS-11: las 20
  // completas sin cobertura declarada, o las publicadas cuando la cobertura las declara y alcanzan el mínimo de política.
  if (contractVolume && marketScalars) {
    const occ = parseOcc(contractVolume.contractSymbol);
    const fail = (message: string) => issues.push({ path: 'contractVolume.contractSymbol', code: 'INVALID_DATA', message });
    if (occ) {
      const wantSide = identity.strategy === 'CASH_SECURED_PUT' ? 'P' : 'C';
      if (occ.root !== identity.symbol.replace(/[^A-Z0-9]/gi, '').toUpperCase()) fail('El contrato de INS-04 no pertenece al subyacente evaluado');
      else if (occ.expirationDate !== marketScalars.expirationDate) fail('El vencimiento del contrato de INS-04 no coincide con el de la cadena');
      else if (occ.side !== wantSide) fail('El lado (call/put) del contrato de INS-04 no corresponde a la estrategia');
      else if (occ.strike !== marketScalars.selectedStrike) fail('El strike del contrato de INS-04 no coincide con el strike seleccionado');
    }
    if (contractVolume.currentVolume !== undefined && contractVolume.currentSessionDate !== marketDateOf(identity.asOf)) {
      issues.push({ path: 'contractVolume.currentSessionDate', code: 'INVALID_DATA', message: `El volumen actual del contrato debe corresponder a la sesión de mercado de asOf (${marketDateOf(identity.asOf)})` });
    }
    // INS-11: un historial más corto es admisible SOLO si viene con su cobertura declarada y coherente. Sin
    // declararla, se mantiene la exigencia anterior de las 20 sesiones completas: una cobertura que no se declara no
    // se infiere (mismo principio que INS-09-D para la cadena).
    const coverage = contractVolume.sessionCoverage;
    const coverageIssue = (message: string, path = 'contractVolume.sessionCoverage') =>
      issues.push({ path, code: 'INVALID_DATA' as const, message });
    if (coverage === undefined) {
      if (contractVolume.sessionCount !== INS04_SESSIONS) {
        coverageIssue(`INS-04 exige ${INS04_SESSIONS} sesiones previas del contrato, o declarar la cobertura del historial; se recibieron ${contractVolume.sessionCount}`, 'contractVolume.sessionCount');
      }
    } else if (coverage.requestedSessions !== INS04_SESSIONS) {
      coverageIssue(`La cobertura del historial debe declararse sobre las ${INS04_SESSIONS} sesiones que INS-04 solicita; se declararon ${coverage.requestedSessions}`);
    } else if (coverage.publishedSessions === 0 || coverage.publishedSessions > coverage.requestedSessions) {
      coverageIssue(`Cobertura del historial fuera de rango: ${coverage.publishedSessions} de ${coverage.requestedSessions} sesiones`);
    } else if (coverage.publishedSessions !== contractVolume.sessionCount) {
      coverageIssue(`La cobertura declara ${coverage.publishedSessions} sesiones y la línea base trae ${contractVolume.sessionCount}`);
    }
  }

  let ageSeconds: number | undefined;
  const sourceDated = policy?.freshnessBasis === 'SOURCE_DATES';
  /** Sesión de referencia del corte (INS-13): decide si rige el límite intradía o la pertenencia a la última sesión. */
  const session = referenceSessionOf(identity.asOf);
  if (observedAt !== undefined && Date.parse(observedAt) > Date.parse(identity.asOf)) {
    issues.push({ path: 'observedAt', code: 'INVALID_DATA', message: 'observedAt must not exceed asOf' });
  }
  if (sourceDated) {
    // Una captura reciente NO prueba que la cotización o el interés abierto sean recientes: se exigen las fechas de la fuente.
    const quote = marketScalars?.quoteAsOf;
    if (marketScalars && quote === undefined) {
      issues.push({ path: 'market.quoteAsOf', code: 'MISSING_DATA', message: 'La política exige la fecha de la cotización fechada por la fuente; la fecha de captura no la sustituye' });
    }
    if (marketScalars && marketScalars.openInterestDate === undefined) {
      issues.push({ path: 'market.openInterestDate', code: 'MISSING_DATA', message: 'La política exige la fecha oficial del interés abierto (último cierre disponible)' });
    } else if (marketScalars?.openInterestDate !== undefined && marketScalars.openInterestDate > marketDateOf(identity.asOf)) {
      issues.push({ path: 'market.openInterestDate', code: 'INVALID_DATA', message: 'openInterestDate must not be after the market date of asOf' });
    }
    if (quote !== undefined) {
      // INS-07: el límite intradía se aplica SOLO con la sesión regular abierta. Entre el cierre y la apertura
      // siguiente pasan más de diecisiete horas, de modo que exigirlo fuera de sesión rechazaría el dato más
      // reciente que la fuente publica. Fuera de sesión la condición es de PERTENENCIA: la cotización tiene que ser
      // de la última sesión cerrada, ni anterior ni de un día sin sesión.
      if (Date.parse(quote) > Date.parse(identity.asOf)) {
        ageSeconds = (Date.parse(identity.asOf) - Date.parse(quote)) / 1000;
        issues.push({ path: 'market.quoteAsOf', code: 'INVALID_DATA', message: 'quoteAsOf must not exceed asOf' });
      } else if (session.isOpen) {
        ageSeconds = (Date.parse(identity.asOf) - Date.parse(quote)) / 1000;
        if (policy?.maxObservationAgeSeconds !== undefined && ageSeconds > policy.maxObservationAgeSeconds) {
          issues.push({ path: 'market.quoteAsOf', code: 'STALE_DATA', message: 'La cotización intradía excede la antigüedad máxima' });
        }
      } else {
        // Fuera de sesión la antigüedad se mide desde el CIERRE de la sesión de referencia, no desde el reloj, para
        // que no crezca sin más con el paso de la noche. Es EVIDENCIA, no factor de confianza: por D7 la frescura no
        // penaliza fuera de sesión, de modo que este valor solo sitúa la cotización dentro de su propia sesión.
        const quoteDate = marketDateOf(quote);
        ageSeconds = Math.max(0, (marketCloseOf(session.date) - Date.parse(quote)) / 1000);
        if (quoteDate !== session.date) {
          issues.push({
            path: 'market.quoteAsOf',
            code: 'STALE_DATA',
            message: `Fuera de sesión solo es válida la cotización de la última sesión cerrada (${session.date}); la recibida es de ${quoteDate}`,
          });
        }
      }
    }
  } else if (observedAt !== undefined) {
    ageSeconds = (Date.parse(identity.asOf) - Date.parse(observedAt)) / 1000;
    if (ageSeconds >= 0 && policy?.maxObservationAgeSeconds !== undefined && ageSeconds > policy.maxObservationAgeSeconds) {
      issues.push({ path: 'observedAt', code: 'STALE_DATA', message: 'Observation exceeds the supplied maximum age' });
    }
  }

  const market: InstitutionalMarket | undefined = marketScalars && strikes ? { ...marketScalars, strikes } : undefined;
  return { identity, observedAt, source, market, policy, contractVolume, ageSeconds, issues, session };
}

export type ValidatedInstitutionalInput = ReturnType<typeof validateInstitutionalInput>;

/**
 * Validación de una política INSTITUCIONAL ([POL-03]): solo el esquema vigente, con los mismos `path` y `code` que
 * `validateInstitutionalInput`. INSTITUCIONAL no tiene reglas de coherencia entre campos.
 */
export function validateInstitutionalPolicy(raw: unknown): InputIssue[] {
  const parsed = PolicySchema.safeParse(raw);
  if (parsed.success) return [];
  return parsed.error.issues.map(issue => {
    const field = issue.path.map(String).join('.');
    return {
      path: field ? `policy.${field}` : 'policy',
      code: valueAt(raw, issue.path) === undefined ? 'MISSING_DATA' as const : 'INVALID_DATA' as const,
      message: issue.message,
    };
  });
}
