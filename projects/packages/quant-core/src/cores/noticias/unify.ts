import { sourceKindOf, type NewsArticle, type SourceKind } from './input.js';
import { normalizeText } from './text.js';

export { normalizeText };

/** Prioridad de desempate según la matriz de proveedores §5: primaria, secundaria, RSS. */
export const SOURCE_PRIORITY: Readonly<Record<SourceKind, number>> = { ALPACA: 0, FINNHUB: 1, FMP: 2, RSS: 3 };

const HOUR_MS = 3_600_000;

/** URL canónica: sin fragmento, sin parámetros utm_* y sin barra final; esquema/host en minúsculas. */
export function canonicalUrl(url: string): string {
  const parsed = new URL(url);
  parsed.hash = '';
  for (const key of [...parsed.searchParams.keys()]) {
    if (key.toLowerCase().startsWith('utm_')) parsed.searchParams.delete(key);
  }
  const path = parsed.pathname.length > 1 ? parsed.pathname.replace(/\/+$/, '') : '';
  const search = parsed.searchParams.toString();
  return `${parsed.protocol}//${parsed.host}${path}${search ? `?${search}` : ''}`;
}

/**
 * Clave de deduplicación: URL canónica más titular normalizado si hay URL; si no, solo el titular.
 * Incluir el titular evita fusionar historias distintas que comparten una URL genérica
 * (por ejemplo, la portada de un feed RSS) (hallazgo S3 de la tercera revisión).
 */
export function dedupeKey(article: NewsArticle): string {
  const headline = normalizeText(article.headline);
  return article.url !== undefined ? `url:${canonicalUrl(article.url)}|${headline}` : `headline:${headline}`;
}

function compareRepresentative(a: NewsArticle, b: NewsArticle): number {
  const time = Date.parse(a.publishedAt) - Date.parse(b.publishedAt);
  if (time !== 0) return time;
  const priority = SOURCE_PRIORITY[sourceKindOf(a.source) ?? 'RSS'] - SOURCE_PRIORITY[sourceKindOf(b.source) ?? 'RSS'];
  if (priority !== 0) return priority;
  if (a.source !== b.source) return a.source < b.source ? -1 : 1;
  return a.id < b.id ? -1 : a.id > b.id ? 1 : 0;
}

export interface UnifiedArticles {
  readonly articles: readonly NewsArticle[];
  readonly duplicatesMerged: number;
  readonly mergedSources: readonly string[];
}

/**
 * Une las noticias del símbolo publicadas hasta asOf y después conserva solo las historias cuya
 * primera publicación cae en la ventana. Así, una noticia vieja republicada hoy por otra fuente no
 * cuenta como reciente (hallazgo S3). Los artículos posteriores a asOf se descartan antes de unir.
 */
export function unifyEligibleArticles(
  articles: readonly NewsArticle[],
  symbol: string,
  asOf: string,
  lookbackHours: number,
): UnifiedArticles {
  const end = Date.parse(asOf);
  const start = end - lookbackHours * HOUR_MS;
  const candidates = articles.filter(article => Date.parse(article.publishedAt) <= end && article.symbols.includes(symbol));
  return unifyArticles(candidates, representative => Date.parse(representative.publishedAt) >= start);
}

/**
 * Fusiona duplicados conservando el más temprano; empate por prioridad de fuente y luego id.
 * `keep` permite descartar historias completas según su representante.
 */
export function unifyArticles(
  articles: readonly NewsArticle[],
  keep: (representative: NewsArticle) => boolean = () => true,
): UnifiedArticles {
  const groups = new Map<string, NewsArticle[]>();
  for (const article of articles) {
    const key = dedupeKey(article);
    const group = groups.get(key);
    if (group) group.push(article);
    else groups.set(key, [article]);
  }
  const kept: NewsArticle[] = [];
  const mergedSources = new Set<string>();
  let duplicatesMerged = 0;
  for (const group of groups.values()) {
    const sorted = [...group].sort(compareRepresentative);
    if (!keep(sorted[0]!)) continue;
    kept.push(sorted[0]!);
    duplicatesMerged += sorted.length - 1;
    for (const dropped of sorted.slice(1)) mergedSources.add(dropped.source);
  }
  kept.sort(compareRepresentative);
  return { articles: kept, duplicatesMerged, mergedSources: [...mergedSources].sort() };
}
