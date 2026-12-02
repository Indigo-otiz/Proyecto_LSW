import { describe, expect, it } from 'vitest';
import { unavailable } from '@sixseven/contracts';
import { calculateDte, ExpirationDateSchema, validateStrategyInput } from '../../../../projects/packages/quant-core/src/cores/strategyPropia/input.js';
import { ccFixture, cspFixture, fixtureValue } from './fixtures.js';

describe('C02 input contracts', () => {
  it('EP-01-A accepts CC/CSP and normalizes identity through C00', () => {
    for (const context of [ccFixture(), cspFixture()]) {
      context.symbol = ' test ';
      const result = validateStrategyInput(context);
      expect(result.identity.symbol).toBe('TEST');
      expect(result.issues).toEqual([]);
    }
  });

  it.each([
    { symbol: '' }, { strategy: 'COLLAR' }, { asOf: undefined },
    { asOf: '2026-02-30T00:00:00Z' }, { evaluatedAt: 'invalid' },
    { evaluatedAt: '2026-11-06T12:00:00Z' },
  ])('EP-01-B rejects base identity %j without a fabricated DTO', override => {
    expect(() => validateStrategyInput({ ...ccFixture(), ...override })).toThrow();
  });

  it('EP-02-A preserves explicit quantity/multiplier without default 100', () => {
    const fixture = ccFixture();
    fixture.strategyInput.contractQuantity = 2;
    fixture.strategyInput.contractMultiplier = 10;
    expect(validateStrategyInput(fixture).units).toBe(20);
  });

  it.each([
    ['currency', undefined], ['currency', 'EUR'], ['contractMultiplier', undefined],
    ['contractMultiplier', 0], ['contractQuantity', 1.5], ['contractQuantity', -1],
    ['contractQuantity', Number.MAX_SAFE_INTEGER + 1], ['totalFees', NaN],
    ['totalFees', Infinity], ['totalFees', -1], ['totalFees', undefined],
  ])('EP-02-B rejects %s=%s explicitly', (key, value) => {
    const fixture = ccFixture();
    const result = validateStrategyInput({ ...fixture, strategyInput: { ...fixture.strategyInput, [key]: value } });
    expect(result.issues.length).toBeGreaterThan(0);
  });

  it('EP-02-B rejects unsafe products of otherwise valid integers', () => {
    const fixture = ccFixture();
    fixture.strategyInput.contractQuantity = Number.MAX_SAFE_INTEGER;
    expect(validateStrategyInput(fixture).issues).toContainEqual(expect.objectContaining({ path: 'units', code: 'INVALID_DATA' }));
  });

  it('EP-02-C never substitutes entry premium for missing selected market premium', () => {
    const fixture = ccFixture();
    const market = fixtureValue(fixture.strategyInput.market);
    const result = validateStrategyInput({ ...fixture, strategyInput: {
      ...fixture.strategyInput, market: { availability: 'AVAILABLE', reason: null,
        value: { ...market, marketPremiumPerUnit: undefined, entryPremiumPerUnit: 2 } },
    } });
    expect(result.market).toBeUndefined();
    expect(result.issues).toContainEqual(expect.objectContaining({ path: 'market.value.marketPremiumPerUnit', code: 'NOT_PROVIDED' }));
  });

  it('EP-03-A calculates calendar UTC days across offsets/DST', () => {
    expect(calculateDte('2026-11-07T23:00:00-08:00', '2026-12-08')).toBe(30);
    expect(calculateDte('2026-11-08T07:00:00Z', '2026-12-08')).toBe(30);
    expect(calculateDte('2026-03-07T20:00:00-08:00', '2026-04-07')).toBe(30);
  });

  it('EP-03-B rejects future observations and mismatched symbols', () => {
    for (const patch of [{ observedAt: '2026-11-07T12:00:01Z' }, { symbol: 'OTHER' }]) {
      const fixture = ccFixture();
      Object.assign(fixtureValue(fixture.strategyInput.market), patch);
      expect(validateStrategyInput(fixture).issues).toContainEqual(expect.objectContaining({ path: 'market', code: 'INVALID_DATA' }));
    }
  });

  it('EP-03-C accepts age exactly at max and rejects strictly older evidence', () => {
    const fixture = ccFixture();
    const market = fixtureValue(fixture.strategyInput.market);
    market.observedAt = '2026-11-07T11:59:00Z';
    expect(validateStrategyInput(fixture).issues).toEqual([]);
    market.observedAt = '2026-11-07T11:58:59.999Z';
    expect(validateStrategyInput(fixture).issues).toContainEqual(expect.objectContaining({ code: 'STALE_DATA' }));
  });

  it('EP-03 rejects impossible dates rather than rolling them into March', () => {
    expect(ExpirationDateSchema.safeParse('2026-02-30').success).toBe(false);
    expect(ExpirationDateSchema.safeParse('2028-02-29').success).toBe(true);
    const fixture = ccFixture();
    fixtureValue(fixture.strategyInput.market).expirationDate = '2026-02-30';
    expect(validateStrategyInput(fixture).issues[0]?.code).toBe('INVALID_DATA');
  });

  it('EP-05-B rejects option type incompatible with strategy', () => {
    const fixture = cspFixture();
    fixtureValue(fixture.strategyInput.market).optionType = 'CALL';
    expect(validateStrategyInput(fixture).issues).toContainEqual(expect.objectContaining({ path: 'market.optionType', code: 'INVALID_DATA' }));
  });

  it('EP-09-B has no implicit CSP threshold, including when policy itself is absent', () => {
    for (const policy of [undefined, ccFixture().strategyInput.policy]) {
      const fixture = cspFixture();
      const result = validateStrategyInput({ ...fixture, strategyInput: { ...fixture.strategyInput, policy } });
      expect(result.issues.length).toBeGreaterThan(0);
    }
  });

  it('EP-10-B preserves explicit unavailable reasons and ignores non-applicable CSP inputs for CC', () => {
    const fixture = ccFixture();
    const result = validateStrategyInput({ ...fixture, strategyInput: {
      ...fixture.strategyInput, technical: unavailable('DEPENDENCY_UNAVAILABLE'),
    } });
    expect(result.issues).toEqual([{ path: 'technical', code: 'DEPENDENCY_UNAVAILABLE', message: 'Required observation unavailable' }]);
    expect(validateStrategyInput(fixture).fundamental).toBeUndefined();
  });

  it('EP-12-B treats an absent financial payload as missing data', () => {
    const fixture = ccFixture();
    expect(validateStrategyInput({ ...fixture, strategyInput: undefined }).issues.length).toBeGreaterThan(0);
  });

  it.each([
    ['spot', 0], ['strike', -1], ['deltaUnitLong', 1.01],
    ['deltaUnitLong', NaN], ['marketPremiumPerUnit', -1],
    ['source', ' '], ['observedAt', 'invalid'], ['expirationDate', '2026-2-1'],
  ])('EP-02-B/EP-03 validates market %s=%s', (key, value) => {
    const fixture = ccFixture();
    Object.assign(fixtureValue(fixture.strategyInput.market), { [key]: value });
    expect(validateStrategyInput(fixture).issues.length).toBeGreaterThan(0);
  });

  it.each([
    ['maxObservationAgeSeconds', undefined], ['maxObservationAgeSeconds', -1],
    ['maxObservationAgeSeconds', Infinity], ['approvalRef', ' '],
    ['cspMinAnnualizedReturn', -0.1], ['cspMinAnnualizedReturn', NaN],
  ])('EP-09-B validates explicit policy %s=%s', (key, value) => {
    const fixture = cspFixture();
    const policy = { ...fixture.strategyInput.policy, [key]: value };
    expect(validateStrategyInput({ ...fixture, strategyInput: { ...fixture.strategyInput, policy } }).issues.length).toBeGreaterThan(0);
  });

  it.each([
    { availability: 'AVAILABLE', value: null, reason: null },
    { availability: 'UNAVAILABLE', value: 0, reason: { code: 'NOT_PROVIDED' } },
    { availability: 'AVAILABLE', value: 42, reason: null },
  ])('EP-02/EP-12 rejects malformed Availability envelopes %j', market => {
    const fixture = ccFixture();
    expect(validateStrategyInput({ ...fixture, strategyInput: { ...fixture.strategyInput, market } }).issues.length).toBeGreaterThan(0);
  });
});
