import { describe, expect, it } from 'vitest';
import { MonteCarloInputError, parseIdentity, validateMonteCarloInput } from './input.js';
import { fixture, setHorizon } from './fixtures.mjs';

const identity = () => ({ symbol: ' aapl ', strategy: 'CASH_SECURED_PUT', timeframe: '1Day',
  asOf: '2026-11-08T12:00:00Z', evaluatedAt: '2026-11-08T12:00:01Z' });

describe('MC-02 identidad', () => {
  it('normaliza símbolo e instantes equivalentes sin depender de TZ', () => {
    expect(parseIdentity(identity())).toEqual(parseIdentity({ ...identity(),
      asOf: '2026-11-08T06:00:00-06:00', evaluatedAt: '2026-11-08T06:00:01-06:00' }));
    expect(parseIdentity(identity()).symbol).toBe('AAPL');
  });
  it.each(['symbol', 'strategy', 'timeframe', 'asOf', 'evaluatedAt'])('exige %s', field => {
    const input: Record<string, unknown> = identity();
    delete input[field];
    expect(() => parseIdentity(input)).toThrow(MonteCarloInputError);
  });
  it.each([null, [], {}, { ...identity(), asOf: 'secret-value' },
    { ...identity(), evaluatedAt: '2026-11-08T11:00:00Z' },
    { ...identity(), timeframe: '   ' }])('rechaza contexto inválido sin exponerlo', input => {
    try { parseIdentity(input); expect.fail('Debe rechazar'); }
    catch (error) {
      expect(error).toBeInstanceOf(MonteCarloInputError);
      expect((error as MonteCarloInputError).code).toBe('INVALID_INPUT');
      expect((error as Error).message).not.toContain('secret-value');
    }
  });
});

function change(path: string, value: unknown) {
  const input = fixture();
  let target: Record<string, unknown> = input as unknown as Record<string, unknown>;
  const parts = path.split('.');
  for (const part of parts.slice(0, -1)) target = target[part] as Record<string, unknown>;
  target[parts.at(-1)!] = value;
  return input;
}

describe('MC-03/07 snapshot y unidades', () => {
  it.each(['CASH_SECURED_PUT', 'COVERED_CALL'] as const)('acepta snapshot explícito %s', strategy => {
    const result = validateMonteCarloInput(fixture(strategy));
    expect(result.status).toBe('READY');
    expect(result.input?.units).toBe(100);
    expect(result.issues).toEqual([]);
  });
  it.each([
    ['contractMultiplier', undefined], ['contractMultiplier', 1.5], ['contractMultiplier', 0],
    ['contractQuantity', Number.MAX_SAFE_INTEGER], ['currency', 'EUR'], ['optionType', 'CALL'],
    ['seed', 0], ['seed', 1.2], ['seed', 2147483647], ['totalFees', -1], ['totalFees', Infinity],
    ['policy.minPoP', undefined], ['policy.minPoP', 1.01], ['policy.approvalRef', ''],
    ['policy.maxObservationAgeSeconds', 0], ['policy.maxObservationAgeSeconds', NaN],
    ['market.value.spot', -1], ['market.value.strike', 0], ['market.value.premiumPerUnit', -1],
    ['market.value.contractId', 'another'], ['market.value.symbol', 'MSFT'],
    ['market.value.optionType', 'CALL'], ['market.value.currency', 'EUR'],
    ['market.value.expirationAt', '2026-12-09T12:00:00Z'],
    ['volatility.value.annualIV', NaN], ['volatility.value.annualIV', -0.1],
    ['volatility.value.source', ''], ['volatility.value.contractId', 'another'],
    ['drift.value.annualRate', Infinity], ['drift.value.symbol', 'OTHER'],
  ])('rechaza %s=%s sin fallback', (field, value) => {
    const result = validateMonteCarloInput(change(`monteCarloInput.${field}`, value));
    expect(result.status).toBe('UNAVAILABLE');
    expect(result.input).toBeNull();
    expect(result.issues.length).toBeGreaterThan(0);
  });
  it.each([0, 25])('IV %s es fracción explícita; nunca transforma porcentaje', sigma => {
    expect(validateMonteCarloInput(change('monteCarloInput.volatility.value.annualIV', sigma))
      .input?.volatility.annualIV).toBe(sigma);
  });
  it('mantiene multiplicador10 y permite drift negativo', () => {
    const input = fixture();
    input.monteCarloInput.contractMultiplier = 10;
    input.monteCarloInput.drift.value.annualRate = -0.01;
    expect(validateMonteCarloInput(input).input?.units).toBe(10);
  });
  it('preserva Availability ausente y rechaza envelopes contradictorios', () => {
    const absent = change('monteCarloInput.volatility',
      { availability: 'UNAVAILABLE', value: null, reason: { code: 'DEPENDENCY_UNAVAILABLE' } });
    expect(validateMonteCarloInput(absent).issues).toContainEqual({
      path: 'monteCarloInput.volatility', code: 'DEPENDENCY_UNAVAILABLE' });
    for (const invalid of [null, { availability: 'AVAILABLE', value: null, reason: null },
      { availability: 'UNAVAILABLE', value: null, reason: null },
      { availability: 'UNAVAILABLE', value: 3, reason: { code: 'NOT_PROVIDED' } }]) {
      expect(validateMonteCarloInput(change('monteCarloInput.volatility', invalid)).status).toBe('UNAVAILABLE');
    }
  });
  it('distingue snapshot no provisto de snapshot con tipo inválido', () => {
    const missing = validateMonteCarloInput(change('monteCarloInput', undefined));
    const invalid = validateMonteCarloInput(change('monteCarloInput', 3));
    expect(missing.issues[0]).toEqual({ path: 'monteCarloInput', code: 'NOT_PROVIDED' });
    expect(invalid.issues[0]).toEqual({ path: 'monteCarloInput', code: 'INVALID_INPUT' });
  });
});

describe('MC-04 tiempo y frescura', () => {
  it.each([0, 366])('acepta horizonte %s días', days => {
    const input = fixture();
    setHorizon(input, days);
    expect(validateMonteCarloInput(input).input?.timeToExpiryYears).toBe(days / 365);
  });
  it.each([-1 / 86_400_000, 366 + 1 / 86_400_000])('rechaza horizonte %s sin truncar', days => {
    const input = fixture();
    setHorizon(input, days);
    expect(validateMonteCarloInput(input).issues).toContainEqual({
      path: 'monteCarloInput.expirationAt', code: 'INVALID_INPUT' });
  });
  it.each([['2026-11-08T11:59:00Z', 'READY'], ['2026-11-08T11:58:59.999Z', 'DEGRADED'],
    ['2026-11-08T12:00:00.001Z', 'UNAVAILABLE']])('edad %s: %s', (observedAt, status) => {
    const input = change('monteCarloInput.market.value.observedAt', observedAt);
    const result = validateMonteCarloInput(input);
    expect(result.status).toBe(status);
    expect(result.observations[0]?.source).toBe('EXPLICIT_TEST_FIXTURE');
    if (status !== 'READY') expect(result.input).toBeNull();
  });
  it('ausencia domina stale y se exige IV incluso en T0', () => {
    const input = fixture();
    setHorizon(input, 0);
    Object.assign(input.monteCarloInput, { volatility:
      { availability: 'UNAVAILABLE', value: null, reason: { code: 'NOT_PROVIDED' } } });
    input.monteCarloInput.market.value.observedAt = '2026-11-07T00:00:00Z';
    const result = validateMonteCarloInput(input);
    expect(result.status).toBe('UNAVAILABLE');
    expect(result.issues.map(x => x.code)).toContain('STALE_DATA');
    expect(result.issues.map(x => x.code)).toContain('NOT_PROVIDED');
  });
  it('Availability UNAVAILABLE/STALE_DATA sigue siendo ausencia, no snapshot completo antiguo', () => {
    const input = change('monteCarloInput.volatility',
      { availability: 'UNAVAILABLE', value: null, reason: { code: 'STALE_DATA' } });
    expect(validateMonteCarloInput(input).status).toBe('UNAVAILABLE');
    expect(validateMonteCarloInput(input).issues).toContainEqual({
      path: 'monteCarloInput.volatility', code: 'STALE_DATA' });
  });
});
