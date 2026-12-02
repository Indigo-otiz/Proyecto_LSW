/**
 * Equivalencia con la versión anterior a `v2-umbrales-editables-cores` ([IND-15-A]): sin parámetros declarados el
 * CoreResultDTO debe ser idéntico, campo a campo, al grabado en `equivalence.golden.json` desde `main` (173b90d4).
 * La referencia se grabó una vez desde ese commit; no se regenera para hacer pasar una prueba.
 */
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import { evaluateIndicadores } from './evaluator.js';
import { context, SERIES } from './testSeries.mjs';

const GOLDEN = fileURLToPath(new URL('./equivalence.golden.json', import.meta.url));

const CASES: Record<string, () => unknown> = {};
for (const strategy of ['COVERED_CALL', 'CASH_SECURED_PUT'] as const) {
  for (const length of [150, 199, 200, 225, 260]) {
    CASES[`A-${strategy}-${length}`] = () => context(strategy, SERIES.seriesA(length));
    CASES[`B-${strategy}-${length}`] = () => context(strategy, SERIES.seriesB(length));
    CASES[`C-${strategy}-${length}`] = () => context(strategy, SERIES.seriesC(length));
  }
  CASES[`stale-${strategy}`] = () => ({ ...context(strategy, SERIES.seriesA(260)), freshnessLimitSeconds: 1 });
}

describe('IND-15-A equivalencia sin parámetros', () => {
  const actual = Object.fromEntries(Object.entries(CASES).map(([name, make]) =>
    [name, JSON.parse(JSON.stringify(evaluateIndicadores(make())))]));
  const golden = JSON.parse(readFileSync(GOLDEN, 'utf8')) as Record<string, unknown>;
  it('cubre los mismos casos que la referencia', () => {
    expect(Object.keys(actual).sort()).toEqual(Object.keys(golden).sort());
  });
  it.each(Object.keys(CASES))('%s idéntico a la referencia', (name) => {
    expect(actual[name]).toEqual(golden[name]);
  });
});
