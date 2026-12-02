import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { scoreArticle } from './sentiment.js';

/**
 * Criterio de aceptación objetivo del léxico (W1 de la tercera revisión).
 * Ambos corpus los escribió un agente aparte que no tuvo acceso al código ni al léxico:
 * - corpus-dev.json: 50 titulares usados para ajustar reglas generales.
 * - corpus-holdout.json: 50 titulares reservados al principio; desde el léxico v3 también se usaron para
 *   ajustar reglas generales, así que ya no son una prueba ciega. Las mediciones ciegas posteriores se hicieron
 *   con corpus nuevos fuera del repositorio (ver «Limitaciones conocidas» en design.md).
 * Umbrales: 0 inversiones (positivo leído como negativo o al revés) y al menos 85 % de aciertos de signo.
 */
interface LabeledHeadline {
  readonly headline: string;
  readonly label: -1 | 0 | 1;
  readonly note: string;
}

const MIN_ACCURACY = 0.85;

function load(name: string): LabeledHeadline[] {
  return JSON.parse(readFileSync(new URL(name, import.meta.url), 'utf8')) as LabeledHeadline[];
}

function evaluate(corpus: readonly LabeledHeadline[]) {
  const results = corpus.map(item => {
    const sign = Math.sign(scoreArticle({
      id: 'corpus', source: 'ALPACA', headline: item.headline, symbols: ['X'], publishedAt: '2026-01-01T00:00:00.000Z',
    }).score);
    return { ...item, sign };
  });
  const correct = results.filter(r => r.sign === r.label).length;
  const inversions = results.filter(r => r.sign !== 0 && r.label !== 0 && r.sign !== r.label);
  return { accuracy: correct / corpus.length, inversions, misses: results.filter(r => r.sign !== r.label) };
}

describe.each(['corpus-dev.json', 'corpus-holdout.json'])('corpus etiquetado independiente: %s', file => {
  const corpus = load(file);
  it('tiene 50 titulares con las tres etiquetas', () => {
    expect(corpus).toHaveLength(50);
    expect(new Set(corpus.map(c => c.label))).toEqual(new Set([-1, 0, 1]));
  });
  it('no invierte ningún titular', () => {
    expect(evaluate(corpus).inversions.map(r => `${r.label} → ${r.sign}: ${r.headline}`)).toEqual([]);
  });
  it(`acierta el signo en al menos ${MIN_ACCURACY * 100} %`, () => {
    const { accuracy, misses } = evaluate(corpus);
    expect(accuracy, misses.map(r => `${r.label} → ${r.sign}: ${r.headline}`).join('\n')).toBeGreaterThanOrEqual(MIN_ACCURACY);
  });
});
