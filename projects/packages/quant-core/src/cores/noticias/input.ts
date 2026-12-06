import {
  CoreEvaluationContextSchema,
  CoreResultDTOSchema,
  type CoreEvaluationContext,
} from '@sixseven/contracts';
import { normalizeText } from './text.js';

/** Límites de recursos propuestos en D02; se rechaza el exceso, nunca se trunca. */
export const MAX_ARTICLES = 500;
export const MAX_SOURCES = 10;
export const MAX_TEXT_LENGTH = 2000;
export const MAX_LOOKBACK_HOURS = 720;
export const ERROR_CODE_PATTERN = /^[A-Z0-9_]{1,64}$/;
export const PROVIDER_PATTERN = /^[A-Z][A-Z0-9_]{0,31}(:[A-Za-z0-9._-]{1,64})?$/;

export type SourceKind = 'ALPACA' | 'FINNHUB' | 'FMP' | 'RSS';
export type SourceState = 'OK' | 'UNAVAILABLE';
export type EarningsStatus = 'SCHEDULED' | 'NONE_SCHEDULED' | 'UNKNOWN';
export type EarningsTiming = 'BMO' | 'AMC' | 'UNKNOWN';

export interface NewsArticle {
  readonly id: string;
  readonly source: string;
  readonly url?: string;
  readonly headline: string;
  readonly summary?: string;
  readonly symbols: readonly string[];
  readonly publishedAt: string;
}

export interface SourceStatus {
  readonly source: string;
  readonly status: SourceState;
  readonly observedAt: string;
  readonly errorCode?: string;
}

export interface EarningsDate {
  readonly date: string;
  readonly timing: EarningsTiming;
}

export interface EarningsSnapshot {
  readonly status: EarningsStatus;
  readonly dates: readonly EarningsDate[];
  readonly source: string;
  readonly observedAt: string;
  /**
   * Última fecha (YYYY-MM-DD) que cubrió la consulta del proveedor. Obligatoria salvo en UNKNOWN:
   * sin ella no se puede afirmar que no hay earnings antes del vencimiento (hallazgo W3 de la cuarta revisión).
   */
  readonly coverageEnd?: string;
}

export interface NoticiasInput extends CoreEvaluationContext {
  readonly asOf: string;
  readonly evaluatedAt: string;
  readonly expirationDate: string;
  readonly articles: readonly NewsArticle[];
  readonly sources: readonly SourceStatus[];
  readonly earnings: EarningsSnapshot;
  readonly lookbackHours: number;
  readonly freshnessLimitSeconds: number;
}

export class NoticiasInputError extends Error {
  readonly code = 'INVALID_INPUT';

  constructor(readonly path: string, message: string) {
    super(`${path}: ${message}`);
    this.name = 'NoticiasInputError';
  }
}

function invalid(path: string, message: string): never {
  throw new NoticiasInputError(path, message);
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function parseTimestamp(value: unknown, path: string): string {
  const parsed = CoreResultDTOSchema.shape.asOf.safeParse(value);
  if (!parsed.success) invalid(path, 'Se requiere una fecha ISO8601 con offset.');
  return parsed.data;
}

function parseText(value: unknown, path: string, maxLength: number): string {
  if (typeof value !== 'string' || value.trim().length === 0) invalid(path, 'Se requiere texto no vacío.');
  if (value.length > maxLength) invalid(path, `El texto excede ${maxLength} caracteres.`);
  return value;
}

function parsePositive(value: unknown, path: string, max = Number.MAX_VALUE): number {
  if (typeof value !== 'number' || !Number.isFinite(value) || value <= 0 || value > max) {
    invalid(path, `Se requiere un número positivo, finito y <= ${max}.`);
  }
  return value;
}

function parseArray(value: unknown, path: string, max: number): readonly unknown[] {
  if (!Array.isArray(value)) invalid(path, 'Se requiere un arreglo.');
  if (value.length > max) invalid(path, `Se admiten como máximo ${max} elementos.`);
  return value;
}

/** Fecha calendario YYYY-MM-DD real; rechaza desbordes como 2026-02-30. */
export function parseCalendarDate(value: unknown, path: string): string {
  if (typeof value !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(value)) {
    invalid(path, 'Se requiere una fecha YYYY-MM-DD.');
  }
  const instant = Date.parse(`${value}T00:00:00.000Z`);
  if (!Number.isFinite(instant) || new Date(instant).toISOString().slice(0, 10) !== value) {
    invalid(path, 'La fecha no existe en el calendario.');
  }
  return value;
}

/** Fecha calendario UTC de un instante; aproximación declarada de la fecha de mercado (D05). */
export function utcDateOf(instant: string): string {
  return new Date(Date.parse(instant)).toISOString().slice(0, 10);
}

/**
 * Clasifica el nombre de fuente; solo se admiten las fuentes de la matriz §5 y FMP, el proveedor del calendario de earnings
 * que el catálogo ya admite para CORPORATE_ACTIONS (FmpAdapter). FMP se declara como fuente consultada (OK o UNAVAILABLE) pero
 * no publica noticias. Los nombres de capacidad del catálogo (NEWS, CORPORATE_ACTIONS) nunca son una fuente.
 */
export function sourceKindOf(source: string): SourceKind | undefined {
  if (source === 'ALPACA' || source === 'FINNHUB' || source === 'FMP' || source === 'RSS') return source;
  if (/^RSS:[A-Za-z0-9._-]{1,64}$/.test(source)) return 'RSS';
  return undefined;
}

function parseSymbol(value: unknown, path: string): string {
  const parsed = CoreEvaluationContextSchema.shape.symbol.safeParse(value);
  if (!parsed.success) invalid(path, 'Símbolo inválido.');
  return parsed.data;
}

function parseSources(value: unknown, evaluatedAtMs: number): SourceStatus[] {
  const raw = parseArray(value, 'sources', MAX_SOURCES);
  if (raw.length === 0) invalid('sources', 'Se requiere al menos una fuente consultada.');
  const seen = new Set<string>();
  return raw.map((item, index) => {
    const path = `sources.${index}`;
    if (!isRecord(item)) invalid(path, 'Se requiere un objeto.');
    const source = parseText(item.source, `${path}.source`, 80);
    if (sourceKindOf(source) === undefined) invalid(`${path}.source`, 'Fuente no admitida.');
    if (seen.has(source)) invalid(`${path}.source`, 'Fuente duplicada.');
    seen.add(source);
    const status = item.status;
    if (status !== 'OK' && status !== 'UNAVAILABLE') invalid(`${path}.status`, 'Indicar OK o UNAVAILABLE.');
    const observedAt = parseTimestamp(item.observedAt, `${path}.observedAt`);
    if (Date.parse(observedAt) > evaluatedAtMs) invalid(`${path}.observedAt`, 'Observación posterior a la evaluación.');
    const result: SourceStatus = { source, status, observedAt };
    // NWS-08: una fuente UNAVAILABLE exige un código saneado (p. ej. TIMEOUT, HTTP_429); una fuente OK no lo admite.
    if (status === 'OK') {
      if (item.errorCode !== undefined) invalid(`${path}.errorCode`, 'Una fuente OK no admite errorCode.');
      return result;
    }
    if (typeof item.errorCode !== 'string' || !ERROR_CODE_PATTERN.test(item.errorCode)) {
      invalid(`${path}.errorCode`, 'Una fuente UNAVAILABLE requiere un código saneado [A-Z0-9_], de 1 a 64 caracteres.');
    }
    return { ...result, errorCode: item.errorCode };
  });
}

function parseArticles(value: unknown, sources: readonly SourceStatus[]): NewsArticle[] {
  const raw = parseArray(value, 'articles', MAX_ARTICLES);
  const states = new Map(sources.map(s => [s.source, s.status]));
  const ids = new Set<string>();
  return raw.map((item, index) => {
    const path = `articles.${index}`;
    if (!isRecord(item)) invalid(path, 'Se requiere un objeto.');
    const id = parseText(item.id, `${path}.id`, 200);
    const source = parseText(item.source, `${path}.source`, 80);
    const state = states.get(source);
    if (state === undefined) invalid(`${path}.source`, 'La fuente del artículo no fue declarada.');
    if (state !== 'OK') invalid(`${path}.source`, 'Una fuente UNAVAILABLE no puede aportar artículos.');
    const key = `${source}\u0000${id}`;
    if (ids.has(key)) invalid(`${path}.id`, 'Id duplicado dentro de la misma fuente.');
    ids.add(key);
    const headline = parseText(item.headline, `${path}.headline`, MAX_TEXT_LENGTH);
    // Un titular sin letras ni dígitos ("!!!") produciría una clave de deduplicación vacía compartida.
    if (normalizeText(headline).length === 0) invalid(`${path}.headline`, 'El titular debe contener letras o dígitos.');
    const symbolsRaw = parseArray(item.symbols, `${path}.symbols`, 50);
    if (symbolsRaw.length === 0) invalid(`${path}.symbols`, 'Se requiere al menos un símbolo.');
    const symbols = symbolsRaw.map((s, i) => parseSymbol(s, `${path}.symbols.${i}`));
    const publishedAt = parseTimestamp(item.publishedAt, `${path}.publishedAt`);
    let article: NewsArticle = { id, source, headline, symbols, publishedAt };
    if (item.url !== undefined) {
      const url = parseText(item.url, `${path}.url`, MAX_TEXT_LENGTH);
      let parsed: URL;
      try {
        parsed = new URL(url);
      } catch {
        invalid(`${path}.url`, 'URL inválida.');
      }
      if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') invalid(`${path}.url`, 'Se requiere http o https.');
      article = { ...article, url };
    }
    if (item.summary !== undefined) {
      if (typeof item.summary !== 'string' || item.summary.length > MAX_TEXT_LENGTH) {
        invalid(`${path}.summary`, `Resumen inválido o mayor a ${MAX_TEXT_LENGTH} caracteres.`);
      }
      article = { ...article, summary: item.summary };
    }
    return article;
  });
}

function parseEarnings(value: unknown, evaluatedAtMs: number): EarningsSnapshot {
  if (!isRecord(value)) invalid('earnings', 'Se requiere el snapshot de earnings.');
  const status = value.status;
  if (status !== 'SCHEDULED' && status !== 'NONE_SCHEDULED' && status !== 'UNKNOWN') {
    invalid('earnings.status', 'Indicar SCHEDULED, NONE_SCHEDULED o UNKNOWN.');
  }
  const datesRaw = parseArray(value.dates, 'earnings.dates', 20);
  if (status === 'SCHEDULED' && datesRaw.length === 0) invalid('earnings.dates', 'SCHEDULED requiere fechas.');
  if (status !== 'SCHEDULED' && datesRaw.length > 0) invalid('earnings.dates', `${status} no admite fechas.`);
  const seenDates = new Set<string>();
  const dates = datesRaw.map((item, index): EarningsDate => {
    const path = `earnings.dates.${index}`;
    if (!isRecord(item)) invalid(path, 'Se requiere un objeto.');
    const date = parseCalendarDate(item.date, `${path}.date`);
    if (seenDates.has(date)) invalid(`${path}.date`, 'Fecha de earnings duplicada.');
    seenDates.add(date);
    const timing = item.timing;
    if (timing !== 'BMO' && timing !== 'AMC' && timing !== 'UNKNOWN') invalid(`${path}.timing`, 'Indicar BMO, AMC o UNKNOWN.');
    return { date, timing };
  });
  // Identificador cerrado de proveedor (p. ej. FINNHUB, NASDAQ, RSS:feed): nunca texto libre (hallazgo S1).
  if (typeof value.source !== 'string' || !PROVIDER_PATTERN.test(value.source)) {
    invalid('earnings.source', 'Se requiere un identificador de proveedor [A-Z][A-Z0-9_] (opcional :feed).');
  }
  const source = value.source;
  const observedAt = parseTimestamp(value.observedAt, 'earnings.observedAt');
  if (Date.parse(observedAt) > evaluatedAtMs) invalid('earnings.observedAt', 'Observación posterior a la evaluación.');
  if (status === 'UNKNOWN') {
    if (value.coverageEnd !== undefined) invalid('earnings.coverageEnd', 'UNKNOWN no admite coverageEnd.');
    return { status, dates, source, observedAt };
  }
  const coverageEnd = parseCalendarDate(value.coverageEnd, 'earnings.coverageEnd');
  return { status, dates, source, observedAt, coverageEnd };
}

/** Valida y copia la entrada (D02) sin mutar el original ni fabricar resultados. */
export function parseNoticiasInput(value: unknown): NoticiasInput {
  const parsed = CoreEvaluationContextSchema.safeParse(value);
  if (!parsed.success) {
    const path = parsed.error.issues[0]?.path.map(String).join('.') || 'context';
    invalid(path, 'Contexto de evaluación inválido.');
  }
  const context = parsed.data;
  const asOf = parseTimestamp(context.asOf, 'asOf');
  const evaluatedAt = parseTimestamp(context.evaluatedAt, 'evaluatedAt');
  const evaluatedAtMs = Date.parse(evaluatedAt);
  if (Date.parse(asOf) > evaluatedAtMs) invalid('asOf', 'El corte no puede ser posterior a la evaluación.');
  const expirationDate = parseCalendarDate(context.expirationDate, 'expirationDate');
  if (expirationDate < utcDateOf(asOf)) invalid('expirationDate', 'El vencimiento no puede ser anterior al corte.');
  const lookbackHours = parsePositive(context.lookbackHours, 'lookbackHours', MAX_LOOKBACK_HOURS);
  const freshnessLimitSeconds = parsePositive(context.freshnessLimitSeconds, 'freshnessLimitSeconds');
  const sources = parseSources(context.sources, evaluatedAtMs);
  const articles = parseArticles(context.articles, sources);
  const earnings = parseEarnings(context.earnings, evaluatedAtMs);
  return {
    symbol: context.symbol,
    strategy: context.strategy,
    timeframe: context.timeframe,
    asOf,
    evaluatedAt,
    expirationDate,
    articles,
    sources,
    earnings,
    lookbackHours,
    freshnessLimitSeconds,
  };
}
