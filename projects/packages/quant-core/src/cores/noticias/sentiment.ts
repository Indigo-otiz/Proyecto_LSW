import type { NewsArticle } from './input.js';
import { matchTerms, type TermMatch } from './lexicon.js';

export const HEADLINE_WEIGHT = 2;
export const SUMMARY_WEIGHT = 1;
export const HALF_LIFE_HOURS = 24;

export interface ScoredArticle {
  readonly article: NewsArticle;
  /** (P − N)/(P + N) en [-1, 1]; 0 si no hay términos. */
  readonly score: number;
  readonly positive: number;
  readonly negative: number;
  readonly hasTerms: boolean;
  readonly matches: readonly TermMatch[];
}

/** Puntaje por artículo (D04): titular peso 2, resumen peso 1. */
export function scoreArticle(article: NewsArticle): ScoredArticle {
  const headline = matchTerms(article.headline);
  const summary = matchTerms(article.summary ?? '');
  const positive = HEADLINE_WEIGHT * headline.positive + SUMMARY_WEIGHT * summary.positive;
  const negative = HEADLINE_WEIGHT * headline.negative + SUMMARY_WEIGHT * summary.negative;
  const total = positive + negative;
  return {
    article,
    score: total === 0 ? 0 : (positive - negative) / total,
    positive,
    negative,
    hasTerms: total > 0,
    matches: [...headline.matches, ...summary.matches],
  };
}

/** Peso de recencia w = 0.5^(edad en horas / 24), con edad medida hasta asOf. */
export function recencyWeight(publishedAt: string, asOf: string): number {
  const ageHours = (Date.parse(asOf) - Date.parse(publishedAt)) / 3_600_000;
  return 0.5 ** (ageHours / HALF_LIFE_HOURS);
}

export interface AggregateSentiment {
  /** S = Σ w·s / Σ w, en [-1, 1]; 0 sin artículos (neutral observado). */
  readonly value: number;
  readonly weightSum: number;
  readonly weights: readonly number[];
}

export function aggregateSentiment(scored: readonly ScoredArticle[], asOf: string): AggregateSentiment {
  const weights = scored.map(item => recencyWeight(item.article.publishedAt, asOf));
  const weightSum = weights.reduce((sum, w) => sum + w, 0);
  if (scored.length === 0 || weightSum === 0) return { value: 0, weightSum, weights };
  const weighted = scored.reduce((sum, item, index) => sum + weights[index]! * item.score, 0);
  return { value: normalizeSentiment(weighted / weightSum), weightSum, weights };
}

/** Decimales conservados en S: elimina el ruido binario (p. ej. −0.20000000000000004) sin alterar la escala. */
export const SENTIMENT_DECIMALS = 12;

/**
 * Redondea S a 12 decimales y lo acota a [-1, 1]. Sin esto, w·(−0.2)/w puede dar −0.20000000000000004
 * y una frontera exacta del umbral fallaría según la edad del artículo (hallazgo W1 de la revisión).
 */
export function normalizeSentiment(raw: number): number {
  const factor = 10 ** SENTIMENT_DECIMALS;
  const rounded = Math.round(raw * factor) / factor;
  return Math.min(1, Math.max(-1, rounded)) + 0; // + 0 convierte −0 en 0.
}
