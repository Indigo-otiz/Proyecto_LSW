/**
 * Equivalencia de FUNDAMENTAL e INSTITUCIONAL con la política académica C05 vigente ([POL-02-B]): con la política
 * sin modificar, el resultado debe ser idéntico al grabado desde `main` (173b90d4). La referencia se grabó una
 * vez desde ese commit. `v2-evidencia-resultado-umbral` añade únicamente `outcome` a esa referencia; la comparación
 * estructural sin ese campo conserva todos sus valores y decisiones, incluidos los resultados de antigüedad FND/INS.
 */
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import { ACADEMIC_POLICY_C05 } from '../../../../projects/packages/quant-core/src/cores/policies/academicC05.js';
import { evaluateFundamental } from '../../../../projects/packages/quant-core/src/cores/fundamental/index.js';
import { evaluateInstitucional } from '../../../../projects/packages/quant-core/src/cores/institucional/index.js';
import { fundamentalFixture } from '../fundamental/fixtures.js';
import { institutionalFixture } from '../institucional/fixtures.js';

const GOLDEN = fileURLToPath(new URL('./c05Equivalence.golden.json', import.meta.url));
const fp = { ...ACADEMIC_POLICY_C05.fundamental };
const ip = { ...ACADEMIC_POLICY_C05.institucional };
const fresh = { input: { publishedAt: '2026-09-15T00:00:00.000Z' } };
const dated = { market: { quoteAsOf: '2026-11-07T11:30:00.000Z', openInterestDate: '2026-11-06' } };

const CASES: Record<string, () => unknown> = {
  'FND CSP sano': () => evaluateFundamental(fundamentalFixture({ policy: fp, ...fresh })),
  'FND CC sano': () => evaluateFundamental(fundamentalFixture({ strategy: 'COVERED_CALL', policy: fp, ...fresh })),
  'FND CSP zona 3': () => evaluateFundamental(fundamentalFixture({ policy: fp, ...fresh, metrics: { currentRatio: 0.6, quickRatio: 0.4 } })),
  'FND CSP zona 2': () => evaluateFundamental(fundamentalFixture({ policy: fp, ...fresh, metrics: { currentRatio: 0.9, quickRatio: 0.7 } })),
  'FND CC excepción D/E': () => evaluateFundamental(fundamentalFixture({ strategy: 'COVERED_CALL', policy: fp, ...fresh, metrics: { debtToEquity: 2.5, operatingMargin: 0.13 } })),
  'FND CSP sobreendeudado': () => evaluateFundamental(fundamentalFixture({ policy: fp, ...fresh, metrics: { debtToEquity: 2.5 } })),
  'FND sin política': () => evaluateFundamental(fundamentalFixture({ policy: null })),
  'INS CSP': () => evaluateInstitucional(institutionalFixture({ policy: ip, ...dated })),
  'INS CC': () => evaluateInstitucional(institutionalFixture({ strategy: 'COVERED_CALL', policy: ip, ...dated })),
  'INS sin política': () => evaluateInstitucional(institutionalFixture({ policy: null })),
};

describe('Equivalencia C05 con la política vigente', () => {
  const actual = Object.fromEntries(Object.entries(CASES).map(([name, make]) => [name, JSON.parse(JSON.stringify(make()))]));
  const golden = JSON.parse(readFileSync(GOLDEN, 'utf8')) as Record<string, unknown>;
  it('cubre los mismos casos que la referencia', () => {
    expect(Object.keys(actual).sort()).toEqual(Object.keys(golden).sort());
  });
  it.each(Object.keys(CASES))('%s idéntico a la referencia', (name) => {
    expect(actual[name]).toEqual(golden[name]);
  });
});
