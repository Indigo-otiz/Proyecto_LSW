import {
  CandleSchema,
  CoreEvaluationContextSchema,
  CoreResultDTOSchema,
  type Candle,
  type CoreEvaluationContext,
} from '@sixseven/contracts';
import { resolveIndicadoresParameters, validateIndicadoresParameters, type IndicadoresParameters } from './parameters.js';

export interface ClosedIndicatorCandle {
  readonly candle: Candle;
  readonly closedAt: string;
}

export interface IndicadoresInput extends CoreEvaluationContext {
  readonly asOf: string;
  readonly evaluatedAt: string;
  readonly bars: readonly ClosedIndicatorCandle[];
  readonly source: string;
  readonly seriesSymbol: string;
  readonly seriesTimeframe: '1Day' | '1Hour';
  readonly priceAdjustment: 'RAW' | 'SPLIT_ADJUSTED';
  readonly freshnessLimitSeconds: number;
  /** Parámetros efectivos [IND-15]; solo presente si el llamador los declaró (parciales ya fusionados). */
  readonly parameters?: IndicadoresParameters;
}

export class IndicadoresInputError extends Error {
  readonly code = 'INVALID_INPUT';

  constructor(readonly path: string, message: string) {
    super(`${path}: ${message}`);
    this.name = 'IndicadoresInputError';
  }
}

function invalid(path: string, message: string): never {
  throw new IndicadoresInputError(path, message);
}

function parseTimestamp(value: unknown, path: string): string {
  const parsed = CoreResultDTOSchema.shape.asOf.safeParse(value);
  if (!parsed.success) invalid(path, 'Se requiere una fecha ISO8601 con offset.');
  return parsed.data;
}

/** Valida y copia la entrada sin cambiar los contratos compartidos ni el original. */
export function parseIndicadoresInput(value: unknown): IndicadoresInput {
  const parsed = CoreEvaluationContextSchema.safeParse(value);
  if (!parsed.success) {
    const path = parsed.error.issues[0]?.path.map(String).join('.') || 'context';
    invalid(path, 'Contexto de evaluación inválido.');
  }
  const context = parsed.data;
  const asOf = parseTimestamp(context.asOf, 'asOf');
  const evaluatedAt = parseTimestamp(context.evaluatedAt, 'evaluatedAt');
  if (Date.parse(asOf) > Date.parse(evaluatedAt)) {
    invalid('asOf', 'El corte no puede ser posterior a la evaluación.');
  }

  const seriesSymbol = CoreEvaluationContextSchema.shape.symbol.safeParse(context.seriesSymbol);
  if (!seriesSymbol.success || seriesSymbol.data !== context.symbol) {
    invalid('seriesSymbol', 'El símbolo de la serie debe coincidir con el contexto.');
  }
  const timeframe = context.timeframe;
  if (timeframe !== '1Day' && timeframe !== '1Hour') {
    invalid('timeframe', 'C04 admite únicamente 1Day o 1Hour.');
  }
  if (context.seriesTimeframe !== timeframe) {
    invalid('seriesTimeframe', 'La temporalidad de la serie debe coincidir con el contexto.');
  }
  const source = context.source;
  if (typeof source !== 'string' || source.trim().length === 0) {
    invalid('source', 'Se requiere la procedencia de los datos.');
  }
  const priceAdjustment = context.priceAdjustment;
  if (priceAdjustment !== 'RAW' && priceAdjustment !== 'SPLIT_ADJUSTED') {
    invalid('priceAdjustment', 'Indicar RAW o SPLIT_ADJUSTED.');
  }
  const freshnessLimitSeconds = context.freshnessLimitSeconds;
  if (typeof freshnessLimitSeconds !== 'number'
    || !Number.isFinite(freshnessLimitSeconds) || freshnessLimitSeconds <= 0) {
    invalid('freshnessLimitSeconds', 'El límite debe ser positivo y finito.');
  }
  if (!Array.isArray(context.bars) || context.bars.length > 1000) {
    invalid('bars', 'Se requiere un arreglo de hasta 1000 velas, sin truncamiento.');
  }

  let parameters: IndicadoresParameters | undefined;
  if (context.parameters !== undefined) {
    const issue = validateIndicadoresParameters(context.parameters)[0];
    if (issue) invalid(issue.path, issue.message);
    parameters = resolveIndicadoresParameters(context.parameters as Partial<IndicadoresParameters>);
  }

  const bars: ClosedIndicatorCandle[] = [];
  let previousStart = -Infinity;
  let previousClose = -Infinity;
  for (const [index, item] of context.bars.entries()) {
    const path = `bars.${index}`;
    if (typeof item !== 'object' || item === null || Array.isArray(item)) {
      invalid(path, 'Se requiere una vela con cierre explícito.');
    }
    const bar = item as Record<string, unknown>;
    const parsedCandle = CandleSchema.safeParse(bar.candle);
    if (!parsedCandle.success) {
      const field = parsedCandle.error.issues[0]?.path.map(String).join('.');
      invalid(`${path}.candle${field ? `.${field}` : ''}`, 'Vela OHLCV inválida.');
    }
    const candle = parsedCandle.data;
    if (candle.low > Math.min(candle.open, candle.close)
      || candle.high < Math.max(candle.open, candle.close) || candle.low > candle.high) {
      invalid(`${path}.candle`, 'El mínimo y máximo deben contener la apertura y el cierre.');
    }
    const start = Date.parse(candle.timestamp);
    if (candle.time !== Math.floor(start / 1000)) {
      invalid(`${path}.candle.time`, 'time debe corresponder al timestamp en segundos.');
    }
    const closedAt = parseTimestamp(bar.closedAt, `${path}.closedAt`);
    const close = Date.parse(closedAt);
    if (close < start) invalid(`${path}.closedAt`, 'El cierre no puede preceder a la apertura.');
    if (start <= previousStart || close <= previousClose || previousClose > start) {
      invalid(path, 'Las velas deben estar ordenadas, sin duplicados ni solapamientos.');
    }
    bars.push({ candle, closedAt });
    previousStart = start;
    previousClose = close;
  }

  return {
    symbol: context.symbol,
    strategy: context.strategy,
    timeframe,
    asOf,
    evaluatedAt,
    bars,
    source: source.trim(),
    seriesSymbol: seriesSymbol.data,
    seriesTimeframe: timeframe,
    priceAdjustment,
    freshnessLimitSeconds,
    ...(parameters ? { parameters } : {}),
  };
}

/** Recibe una entrada validada; conserva solo velas cerradas en el corte solicitado. */
export function selectClosedCandles(input: IndicadoresInput): readonly ClosedIndicatorCandle[] {
  const cutoff = Date.parse(input.asOf);
  return input.bars.filter((bar) => Date.parse(bar.closedAt) <= cutoff);
}
