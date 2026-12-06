// Bandas EP-04 (DTE) y EP-05 (|Delta|) de ESTRATEGIA_PROPIA como entradas validadas de la política. Con los predeterminados
// (30–45 DTE; |Delta| 0.20–0.35, CALL positivo y PUT negativo) el resultado es exactamente el anterior a la parametrización.
import { describe, expect, it } from 'vitest';
import { CoreResultDTOSchema, type CoreResultDTO } from '@sixseven/contracts';
import { evaluateStrategyPropia, STRATEGY_PROPIA_DEFAULT_BANDS } from '../../../../projects/packages/quant-core/src/cores/strategyPropia/index.js';
import { ccFixture, cspFixture, fixtureValue } from './fixtures.js';

const metric = (r: CoreResultDTO, name: string) => r.evidence.find((e) => e.metric === name)!;
const withPolicy = (fixture: ReturnType<typeof cspFixture>, patch: Record<string, unknown>) =>
  evaluateStrategyPropia({ ...fixture, strategyInput: { ...fixture.strategyInput, policy: { ...fixture.strategyInput.policy, ...patch } } });

describe('predeterminados', () => {
  it('son los valores que el evaluador usaba antes de ser configurables', () => {
    expect(STRATEGY_PROPIA_DEFAULT_BANDS).toEqual({ dteMin: 30, dteMax: 45, deltaMin: 0.2, deltaMax: 0.35 });
  });
  it('sin campos de banda y con los predeterminados explícitos el resultado es idéntico (CSP y CC) con el mismo texto de umbral', () => {
    for (const make of [cspFixture, ccFixture]) {
      const implicit = evaluateStrategyPropia(make());
      const explicit = withPolicy(make(), { ...STRATEGY_PROPIA_DEFAULT_BANDS });
      expect(JSON.stringify(explicit)).toBe(JSON.stringify(implicit));
      expect(metric(implicit, 'EP-04.dte').thresholdValue).toBe('[30,45] calendar UTC days');
    }
    expect(metric(evaluateStrategyPropia(cspFixture()), 'EP-05.deltaUnitLong').thresholdValue).toBe('[-0.35,-0.20]');
    expect(metric(evaluateStrategyPropia(ccFixture()), 'EP-05.deltaUnitLong').thresholdValue).toBe('[0.20,0.35]');
  });
});

describe('DTE', () => {
  it('una banda que excluye el DTE del contrato lo hace fallar y una que lo incluye lo aprueba (EP-04 independiente)', () => {
    for (const make of [cspFixture, ccFixture]) {
      const base = evaluateStrategyPropia(make());
      const dte = Number(metric(base, 'EP-04.dte').observedValue);
      expect(base.status).toBe('PASS');
      const out = withPolicy(make(), { dteMin: dte + 1, dteMax: dte + 20 });
      expect(metric(out, 'EP-04.dte').interpretation).toBe('FAIL');
      expect(metric(out, 'EP-04.dte').thresholdValue).toBe(`[${dte + 1},${dte + 20}] calendar UTC days`);
      expect(out.status).toBe('FAIL');
      expect(withPolicy(make(), { dteMin: dte, dteMax: dte }).status).toBe('PASS'); // límites inclusivos
      expect(withPolicy(make(), { dteMin: 1, dteMax: dte - 1 }).status).toBe('FAIL');
    }
  });
});

describe('Delta con el signo de cada tipo de opción', () => {
  it('CALL: la banda se aplica en positivo', () => {
    const base = evaluateStrategyPropia(ccFixture());
    const delta = Number(metric(base, 'EP-05.deltaUnitLong').observedValue);
    expect(delta).toBeGreaterThan(0);
    const narrow = withPolicy(ccFixture(), { deltaMin: delta + 0.01, deltaMax: 0.9 });
    expect(metric(narrow, 'EP-05.deltaUnitLong').interpretation).toBe('FAIL');
    expect(metric(narrow, 'EP-05.deltaUnitLong').thresholdValue).toBe(`[${delta + 0.01},0.9]`);
    expect(withPolicy(ccFixture(), { deltaMin: delta, deltaMax: delta }).status).toBe('PASS');
    const wrongSign = ccFixture();
    fixtureValue(wrongSign.strategyInput.market).deltaUnitLong = -delta;
    expect(metric(evaluateStrategyPropia(wrongSign), 'EP-05.deltaUnitLong').interpretation).toBe('FAIL');
    expect(metric(withPolicy(wrongSign, { deltaMin: 0.05, deltaMax: 0.95 }), 'EP-05.deltaUnitLong').interpretation).toBe('FAIL');
  });
  it('PUT: la misma magnitud se aplica en negativo', () => {
    const base = evaluateStrategyPropia(cspFixture());
    const delta = Number(metric(base, 'EP-05.deltaUnitLong').observedValue);
    expect(delta).toBeLessThan(0);
    const mag = -delta;
    const narrow = withPolicy(cspFixture(), { deltaMin: mag + 0.01, deltaMax: 0.9 });
    expect(metric(narrow, 'EP-05.deltaUnitLong').interpretation).toBe('FAIL');
    expect(metric(narrow, 'EP-05.deltaUnitLong').thresholdValue).toBe(`[-0.9,${-(mag + 0.01)}]`);
    expect(withPolicy(cspFixture(), { deltaMin: mag, deltaMax: mag }).status).toBe('PASS');
    const wrongSign = cspFixture();
    fixtureValue(wrongSign.strategyInput.market).deltaUnitLong = mag;
    expect(metric(withPolicy(wrongSign, { deltaMin: 0.05, deltaMax: 0.95 }), 'EP-05.deltaUnitLong').interpretation).toBe('FAIL');
  });
});

describe('validación de la política: nunca un PASS por una banda inválida', () => {
  it.each([
    { dteMin: 50 }, { dteMax: 29 }, { dteMin: 46, dteMax: 40 }, { dteMin: -1 }, { dteMax: 40.5 }, { dteMin: Number.NaN }, { dteMax: Number.POSITIVE_INFINITY },
    { deltaMin: 0.4 }, { deltaMax: 0.1 }, { deltaMin: 0 }, { deltaMax: 1.2 }, { deltaMin: -0.2 }, { deltaMax: Number.NaN },
  ])('%j → UNAVAILABLE', (patch) => {
    for (const make of [cspFixture, ccFixture]) {
      const result = withPolicy(make(), patch);
      expect(result.status).toBe('UNAVAILABLE');
      expect(result.status).not.toBe('PASS');
      expect(CoreResultDTOSchema.safeParse(result).success).toBe(true);
      expect(result.evidence.some((e) => /^EP-12\.issue\.policy/.test(e.metric))).toBe(true);
    }
  });
});
