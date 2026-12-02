import { describe, expect, it } from 'vitest';
import type { NewsArticle } from './input.js';
import { canonicalUrl, dedupeKey, normalizeText, unifyArticles, unifyEligibleArticles } from './unify.js';
import { AS_OF, hoursBefore } from './fixtures.mjs';

function a(partial: Partial<NewsArticle> & { id: string }): NewsArticle {
  return { source: 'ALPACA', headline: 'Headline', symbols: ['AAPL'], publishedAt: hoursBefore(AS_OF, 1), ...partial };
}

describe('NWS-02 corte temporal (ruta real: unifyEligibleArticles)', () => {
  it('NWS-02-B incluye fronteras exactas y excluye 1 ms antes del inicio y 1 ms después del corte', () => {
    const start = hoursBefore(AS_OF, 72);
    const items = [
      a({ id: 'end', headline: 'End', publishedAt: AS_OF }),
      a({ id: 'start', headline: 'Start', publishedAt: start }),
      a({ id: 'before', headline: 'Before', publishedAt: new Date(Date.parse(start) - 1).toISOString() }),
      a({ id: 'future', headline: 'Future', publishedAt: new Date(Date.parse(AS_OF) + 1).toISOString() }),
    ];
    expect(unifyEligibleArticles(items, 'AAPL', AS_OF, 72).articles.map(x => x.id)).toEqual(['start', 'end']);
  });
  it('filtra por símbolo normalizado', () => {
    const items = [a({ id: 'x', headline: 'X', symbols: ['MSFT'] }), a({ id: 'y', headline: 'Y', symbols: ['MSFT', 'AAPL'] })];
    expect(unifyEligibleArticles(items, 'AAPL', AS_OF, 72).articles.map(x => x.id)).toEqual(['y']);
  });
  it('S3: dos historias distintas con la misma URL genérica no se fusionan', () => {
    const items = [
      a({ id: 'old', headline: 'Apple fraud probe', url: 'https://feed.example/news', publishedAt: hoursBefore(AS_OF, 100) }),
      a({ id: 'new', headline: 'Apple beats estimates', url: 'https://feed.example/news', publishedAt: hoursBefore(AS_OF, 1) }),
    ];
    const unified = unifyEligibleArticles(items, 'AAPL', AS_OF, 72);
    expect(unified.articles.map(x => x.id)).toEqual(['new']);
    expect(dedupeKey(items[0]!)).not.toBe(dedupeKey(items[1]!));
  });
});

describe('NWS-03 unificación', () => {
  it('canonicaliza URL: utm, fragmento, barra final y mayúsculas del host', () => {
    expect(canonicalUrl('HTTPS://News.Example.com/a/b/?utm_source=x&id=7#top')).toBe('https://news.example.com/a/b?id=7');
    expect(canonicalUrl('https://news.example.com/')).toBe('https://news.example.com');
  });
  it('normaliza titulares por mayúsculas, puntuación y espacios', () => {
    expect(normalizeText('  Apple BEATS  estimates!!! ')).toBe('apple beats estimates');
    expect(normalizeText('Ｆｕｌｌ-width')).toBe('full width');
  });
  it('NWS-03-A fusiona la misma URL de dos fuentes y conserva la más temprana', () => {
    const result = unifyArticles([
      a({ id: '1', source: 'FINNHUB', url: 'https://n.example/s?utm_medium=f', publishedAt: hoursBefore(AS_OF, 2) }),
      a({ id: '2', source: 'ALPACA', url: 'https://n.example/s', publishedAt: hoursBefore(AS_OF, 1) }),
    ]);
    expect(result.articles.map(x => x.id)).toEqual(['1']);
    expect(result.duplicatesMerged).toBe(1);
    expect(result.mergedSources).toEqual(['ALPACA']);
  });
  it('NWS-03-B titulares equivalentes sin URL se fusionan; desempate ALPACA > FINNHUB > RSS y luego id', () => {
    const t = hoursBefore(AS_OF, 3);
    const result = unifyArticles([
      a({ id: 'r', source: 'RSS:wsj', headline: 'Same story', publishedAt: t }),
      a({ id: 'f', source: 'FINNHUB', headline: 'same story.', publishedAt: t }),
      a({ id: 'b', source: 'ALPACA', headline: 'SAME  story', publishedAt: t }),
      a({ id: 'a', source: 'ALPACA', headline: 'Same Story', publishedAt: t }),
    ]);
    expect(result.articles.map(x => x.id)).toEqual(['a']);
    expect(result.duplicatesMerged).toBe(3);
    expect(result.mergedSources).toEqual(['ALPACA', 'FINNHUB', 'RSS:wsj']);
  });
  it('un artículo con URL no se fusiona por titular con otro sin URL (limitación aceptada S5, revisión 4)', () => {
    const result = unifyArticles([
      a({ id: '1', headline: 'Same', url: 'https://n.example/1' }),
      a({ id: '2', headline: 'Same' }),
    ]);
    expect(result.articles).toHaveLength(2);
    expect(result.duplicatesMerged).toBe(0);
  });
});
