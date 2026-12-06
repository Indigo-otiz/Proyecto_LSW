import { describe, expect, it } from 'vitest';
import { available, unavailable } from '@sixseven/contracts';
import { evaluateStrategyPropia, STRATEGY_PROPIA_VERSION } from '../../../../projects/packages/quant-core/src/cores/strategyPropia/evaluator.js';
import { ccFixture, cspFixture } from './fixtures.js';

/** v2-integridad-estrategia-propia-cartera: [EP-16] y [EP-17]; rev. 6: la aceptación CSP queda fuera de [EP-11]. */
const metadata = (observedAt = '2026-11-07T12:00:00.000Z') => ({ symbol: 'TEST', source: 'FIXTURE', observedAt });
const userInput = { symbol: 'TEST', source: 'USER_INPUT', observedAt: '2026-11-07T11:59:00.000Z' };
const missingCash = unavailable('NOT_PROVIDED', 'Falta cuenta.availableCash; null no equivale a cero.');

function evidence(result: ReturnType<typeof evaluateStrategyPropia>, metric: string) {
  const found = result.evidence.find(e => e.metric === metric);
  if (!found) throw new Error(`Missing evidence ${metric}`);
  return found;
}

describe('[EP-16] Aceptación de asignación separada de la caja', () => {
  /** [EP-10]/[EP-16] rev. 6: la aceptación es evidencia informativa, sin `outcome`, fuera de la agregación. */
  function acceptance(result: ReturnType<typeof evaluateStrategyPropia>) {
    const found = evidence(result, 'EP-10.willingToOwn');
    expect('outcome' in found).toBe(false);
    expect(found.thresholdValue).toBe('ORDER_CONFIRMATION');
    return found.observedValue;
  }

  it('EP-16-A: caja ausente con aceptación declarada deja el resultado UNAVAILABLE por la caja', () => {
    const fixture = cspFixture();
    const context = { ...fixture, strategyInput: { ...fixture.strategyInput, account: missingCash,
      declaration: available({ ...userInput, willingToOwn: true }) } };
    const result = evaluateStrategyPropia(context);
    expect(acceptance(result)).toBe('true');
    expect(evidence(result, 'EP-07.availableCash').outcome).toBe('UNAVAILABLE');
    expect(evidence(result, 'EP-12.declaration.source').observedValue).toBe('USER_INPUT');
    expect(evidence(result, 'EP-12.declaration.observedAt').observedValue).toBe(userInput.observedAt);
    expect([result.status, result.score, result.confidence, result.signal]).toEqual(['UNAVAILABLE', 0, 0, 'NONE']);
    expect(result.limitations.some(l => l.startsWith('account: NOT_PROVIDED'))).toBe(true);
  });

  it('EP-16-B / EP-10-D: caja suficiente sin aceptación da PASS/1/1/SELL con la aceptación pendiente', () => {
    const fixture = cspFixture();
    const context = { ...fixture, strategyInput: { ...fixture.strategyInput,
      account: available({ ...metadata(), availableCash: 9500 }) } };
    const result = evaluateStrategyPropia(context);
    expect(evidence(result, 'EP-07.availableCash').outcome).toBe('PASS');
    expect(acceptance(result)).toBe('NOT_PROVIDED');
    expect([result.status, result.score, result.confidence, result.signal]).toEqual(['PASS', 1, 1, 'SELL']);
    expect(result.evidence.some(e => e.metric === 'EP-12.issue.account.value.willingToOwn')).toBe(false);
    expect(result.limitations).toContain('La aceptación de asignación CSP no forma parte de este análisis: se exige al confirmar la orden.');
    expect(result.version).toBe('1.3.0');
  });

  it('EP-16-C: negativa explícita con datos completos no cambia el PASS financiero', () => {
    const fixture = cspFixture();
    const context = { ...fixture, strategyInput: { ...fixture.strategyInput,
      account: available({ ...metadata(), availableCash: 9500 }),
      declaration: available({ ...userInput, willingToOwn: false }) } };
    const result = evaluateStrategyPropia(context);
    expect(acceptance(result)).toBe('false');
    expect([result.status, result.score, result.confidence, result.signal]).toEqual(['PASS', 1, 1, 'SELL']);
  });

  it('EP-16-C: aceptación separada con datos completos da PASS/1/1/SELL', () => {
    const fixture = cspFixture();
    const context = { ...fixture, strategyInput: { ...fixture.strategyInput,
      account: available({ ...metadata(), availableCash: 9500 }),
      declaration: available({ ...userInput, willingToOwn: true }) } };
    const result = evaluateStrategyPropia(context);
    expect([result.status, result.score, result.confidence, result.signal]).toEqual(['PASS', 1, 1, 'SELL']);
    expect(result.version).toBe(STRATEGY_PROPIA_VERSION);
  });

  it('EP-16-D / EP-11-C: fuentes contradictorias constan como INVALID_DATA sin alterar el resultado', () => {
    const fixture = cspFixture();
    const context = { ...fixture, strategyInput: { ...fixture.strategyInput,
      account: available({ ...metadata(), availableCash: 9500, willingToOwn: false }),
      declaration: available({ ...userInput, willingToOwn: true }) } };
    const result = evaluateStrategyPropia(context);
    expect(acceptance(result)).toBe('INVALID_DATA');
    expect(evidence(result, 'EP-10.willingToOwn.issue.declaration').observedValue).toBe('INVALID_DATA');
    expect(result.evidence.some(e => e.metric === 'EP-12.issue.declaration')).toBe(false);
    expect(result.status).toBe('PASS');
  });

  it('EP-11-C: una aceptación antigua no vuelve UNAVAILABLE un análisis completo', () => {
    const fixture = cspFixture();
    const context = { ...fixture, strategyInput: { ...fixture.strategyInput,
      account: available({ ...metadata(), availableCash: 9500 }),
      declaration: available({ ...userInput, observedAt: '2026-10-01T00:00:00.000Z', willingToOwn: true }) } };
    const result = evaluateStrategyPropia(context);
    expect(acceptance(result)).toBe('STALE_DATA');
    expect(result.status).toBe('PASS');
  });

  it('la aceptación declarada nunca sustituye a la caja: sin caja no hay PASS', () => {
    const fixture = cspFixture();
    const context = { ...fixture, strategyInput: { ...fixture.strategyInput, account: missingCash,
      declaration: available({ ...userInput, willingToOwn: true }) } };
    expect(evaluateStrategyPropia(context).status).not.toBe('PASS');
  });

  it('el sobre heredado completo sigue produciendo el mismo resultado', () => {
    expect(evaluateStrategyPropia(cspFixture()).status).toBe('PASS');
  });
});

describe('[EP-17] Acciones libres evaluadas con independencia del costo', () => {
  it('EP-17-A: 0 acciones libres y costo desconocido → regla FAIL, costo UNAVAILABLE, global FAIL conclusivo (EP-11 1.3.0)', () => {
    const fixture = ccFixture();
    const context = { ...fixture, strategyInput: { ...fixture.strategyInput,
      account: available({ ...metadata(), availableShares: 0 }) } };
    const result = evaluateStrategyPropia(context);
    expect(evidence(result, 'EP-07.availableShares').interpretation).toBe('FAIL');
    expect(evidence(result, 'EP-06.costProtection').interpretation).toBe('UNAVAILABLE');
    expect([result.status, result.score, result.confidence, result.signal]).toEqual(['FAIL', 0, 0, 'NONE']);
    expect(result.limitations.some(l => l.startsWith('account'))).toBe(true); // la evidencia faltante sigue declarada
  });

  it('EP-17-B: 50 acciones libres con costo conocido → FAIL/0/1/NONE', () => {
    const fixture = ccFixture();
    const context = { ...fixture, strategyInput: { ...fixture.strategyInput,
      account: available({ ...metadata(), availableShares: 50, averageCostPerShare: 100 }) } };
    const result = evaluateStrategyPropia(context);
    expect(evidence(result, 'EP-07.availableShares').interpretation).toBe('FAIL');
    expect([result.status, result.score, result.confidence, result.signal]).toEqual(['FAIL', 0, 1, 'NONE']);
  });

  it('EP-17-B: costo como observación independiente da el mismo veredicto', () => {
    const fixture = ccFixture();
    const context = { ...fixture, strategyInput: { ...fixture.strategyInput,
      account: available({ ...metadata(), availableShares: 50 }),
      costBasis: available({ ...metadata(), averageCostPerShare: 100 }) } };
    expect(evaluateStrategyPropia(context).status).toBe('FAIL');
  });

  it('EP-17-C: sin acciones libres verificadas la regla es UNAVAILABLE (no se usan totales)', () => {
    const fixture = ccFixture();
    const context = { ...fixture, strategyInput: { ...fixture.strategyInput,
      account: unavailable('NOT_PROVIDED', 'qty_available no informado; 300 en propiedad no acreditan disponibilidad'),
      costBasis: available({ ...metadata(), averageCostPerShare: 100 }) } };
    const result = evaluateStrategyPropia(context);
    expect(evidence(result, 'EP-07.availableShares').interpretation).toBe('UNAVAILABLE');
    expect(evidence(result, 'EP-07.availableShares').observedValue).toBe('NOT_PROVIDED');
    expect(evidence(result, 'EP-06.costProtection').interpretation).toBe('PASS');
    expect(result.status).toBe('UNAVAILABLE');
  });

  it('EP-17-D: 100 acciones libres sin costo → acciones PASS, costo UNAVAILABLE, global UNAVAILABLE', () => {
    const fixture = ccFixture();
    const context = { ...fixture, strategyInput: { ...fixture.strategyInput,
      account: available({ ...metadata(), availableShares: 100 }) } };
    const result = evaluateStrategyPropia(context);
    expect(evidence(result, 'EP-07.availableShares').interpretation).toBe('PASS');
    expect(evidence(result, 'EP-06.costProtection').interpretation).toBe('UNAVAILABLE');
    expect(result.status).toBe('UNAVAILABLE');
  });

  it('costo independiente contradictorio con el sobre es INVALID_DATA', () => {
    const fixture = ccFixture();
    const context = { ...fixture, strategyInput: { ...fixture.strategyInput,
      costBasis: available({ ...metadata(), averageCostPerShare: 90 }) } };
    const result = evaluateStrategyPropia(context);
    expect(evidence(result, 'EP-12.issue.costBasis').observedValue).toBe('INVALID_DATA');
    expect(result.status).toBe('UNAVAILABLE');
  });

  it('el sobre heredado completo sigue dando PASS', () => {
    expect(evaluateStrategyPropia(ccFixture()).status).toBe('PASS');
  });
});

/** Rev. 6 · validación pedida por la responsable (puntos 1–6), sin aceptación de asignación en el análisis. */
describe('[EP-10]/[EP-11] rev. 6: resultado financiero antes de confirmar la orden', () => {
  const cash = (availableCash: number) => available({ ...metadata(), availableCash });
  const csp = (account: unknown) => { const f = cspFixture(); return evaluateStrategyPropia({ ...f, strategyInput: { ...f.strategyInput, account } }); };
  const cc = (account: unknown) => { const f = ccFixture(); return evaluateStrategyPropia({ ...f, strategyInput: { ...f.strategyInput, account } }); };
  const shares = (availableShares: number) => available({ ...metadata(), availableShares, averageCostPerShare: 90 });

  it('1. CSP con efectivo suficiente y aceptación no otorgada: PASS', () => {
    const r = csp(cash(9500));
    expect([r.status, r.score, r.confidence, r.signal]).toEqual(['PASS', 1, 1, 'SELL']);
    expect(evidence(r, 'EP-10.willingToOwn').observedValue).toBe('NOT_PROVIDED');
  });

  it('2. CSP con efectivo insuficiente: FAIL por EP-07', () => {
    const r = csp(cash(9499.99));
    expect(evidence(r, 'EP-07.availableCash').outcome).toBe('FAIL');
    expect([r.status, r.score, r.confidence, r.signal]).toEqual(['FAIL', 0, 1, 'NONE']);
  });

  it('3. CSP sin evidencia de efectivo: UNAVAILABLE', () => {
    const r = csp(missingCash);
    expect(evidence(r, 'EP-07.availableCash').outcome).toBe('UNAVAILABLE');
    expect([r.status, r.score, r.confidence, r.signal]).toEqual(['UNAVAILABLE', 0, 0, 'NONE']);
  });

  it('4. CC con acciones libres suficientes: PASS sin ninguna aceptación', () => {
    const r = cc(shares(100));
    expect(evidence(r, 'EP-07.availableShares').outcome).toBe('PASS');
    expect(r.evidence.some(e => e.metric === 'EP-10.willingToOwn')).toBe(false);
    expect([r.status, r.score, r.confidence, r.signal]).toEqual(['PASS', 1, 1, 'SELL']);
  });

  it('5. CC con acciones insuficientes: FAIL por EP-07', () => {
    const r = cc(shares(99));
    expect(evidence(r, 'EP-07.availableShares').outcome).toBe('FAIL');
    expect([r.status, r.score, r.confidence, r.signal]).toEqual(['FAIL', 0, 1, 'NONE']);
  });

  it('6. CC sin acciones verificables: UNAVAILABLE', () => {
    const r = cc(unavailable('NOT_PROVIDED', 'Falta cuenta.availableShares; null no equivale a cero.'));
    expect(evidence(r, 'EP-07.availableShares').outcome).toBe('UNAVAILABLE');
    expect([r.status, r.score, r.confidence, r.signal]).toEqual(['UNAVAILABLE', 0, 0, 'NONE']);
  });
});

/** Rev. 8 · W1 de la revisión técnica: un `willingToOwn` mal tipado dentro de `account` es evidencia informativa inválida y NO anula el análisis. */
describe('[EP-16] aceptación inválida dentro del sobre account', () => {
  it.each([['yes'], [null], [1], [{}]])('willingToOwn=%j: la caja se evalúa, el resultado sigue siendo PASS y la causa consta como INVALID_DATA', (bad) => {
    const fixture = cspFixture();
    const context = { ...fixture, strategyInput: { ...fixture.strategyInput, account: available({ ...metadata(), availableCash: 9500, willingToOwn: bad }) } };
    const result = evaluateStrategyPropia(context);
    expect(evidence(result, 'EP-07.availableCash').outcome).toBe('PASS');
    expect(evidence(result, 'EP-10.willingToOwn').observedValue).toBe('INVALID_DATA');
    expect('outcome' in evidence(result, 'EP-10.willingToOwn')).toBe(false);
    expect(evidence(result, 'EP-10.willingToOwn.issue.account.value.willingToOwn').observedValue).toBe('INVALID_DATA');
    expect(result.evidence.some(e => e.metric === 'EP-12.issue.account.value.willingToOwn')).toBe(false);
    expect([result.status, result.score, result.confidence, result.signal]).toEqual(['PASS', 1, 1, 'SELL']);
  });

  it('un valor inválido nunca se convierte en aceptación ni oculta una caja insuficiente: con caja de 9499.99 el resultado es FAIL', () => {
    const fixture = cspFixture();
    const context = { ...fixture, strategyInput: { ...fixture.strategyInput, account: available({ ...metadata(), availableCash: 9499.99, willingToOwn: 'yes' }) } };
    const result = evaluateStrategyPropia(context);
    expect(evidence(result, 'EP-07.availableCash').outcome).toBe('FAIL');
    expect(evidence(result, 'EP-10.willingToOwn').observedValue).toBe('INVALID_DATA');
    expect(result.status).toBe('FAIL');
  });

  it('con la caja ausente el resultado sigue siendo UNAVAILABLE por la caja, no por la aceptación inválida', () => {
    const fixture = cspFixture();
    const context = { ...fixture, strategyInput: { ...fixture.strategyInput, account: missingCash, declaration: undefined } };
    expect(evaluateStrategyPropia(context).status).toBe('UNAVAILABLE');
  });
});

describe('[EP-11] 1.3.0: un incumplimiento demostrado no se oculta tras evidencia de cartera independiente', () => {
  const failingSupport = (fixture: ReturnType<typeof cspFixture>, extra: Record<string, unknown> = {}) => ({ ...fixture,
    strategyInput: { ...fixture.strategyInput, technical: available({ ...metadata(), majorSupport: 90, supportTestCount: 2 }), ...extra } });

  it('CSP: soporte mayor por debajo del strike (EP-10) + caja ausente → FAIL, con la caja aún UNAVAILABLE y declarada', () => {
    const fixture = cspFixture();
    const result = evaluateStrategyPropia(failingSupport(fixture, { account: missingCash }));
    expect(evidence(result, 'EP-10.majorSupport').outcome).toBe('FAIL');
    expect(evidence(result, 'EP-07.availableCash').outcome).toBe('UNAVAILABLE');
    expect([result.status, result.score, result.signal]).toEqual(['FAIL', 0, 'NONE']);
    expect(result.explanation).toContain('Incumplimiento demostrado');
    expect(result.evidence.some(e => e.metric.startsWith('EP-12.issue.account'))).toBe(true);
  });
  it('sin ningún incumplimiento, la caja ausente sigue dando UNAVAILABLE (nunca PASS ni FAIL inventado)', () => {
    const result = evaluateStrategyPropia({ ...cspFixture(), strategyInput: { ...cspFixture().strategyInput, account: missingCash } });
    expect([result.status, result.signal]).toEqual(['UNAVAILABLE', 'NONE']);
  });
  it('si falta evidencia que puede poner en duda la regla (técnico, mercado o política) UNAVAILABLE sigue dominando', () => {
    const base = cspFixture();
    const noTechnical = evaluateStrategyPropia({ ...base, strategyInput: { ...base.strategyInput, account: missingCash,
      technical: unavailable('NOT_PROVIDED', 'sin técnico'), fundamental: available({ ...metadata(), eligibleToOwn: false }) } });
    expect(noTechnical.status).toBe('UNAVAILABLE');
    const badPolicy = evaluateStrategyPropia(failingSupport(base, { policy: { ...base.strategyInput.policy, dteMin: 50 } }));
    expect(badPolicy.status).toBe('UNAVAILABLE');
    const noMarket = evaluateStrategyPropia(failingSupport(base, { market: unavailable('NOT_PROVIDED', 'sin mercado') }));
    expect(noMarket.status).toBe('UNAVAILABLE');
  });
});
