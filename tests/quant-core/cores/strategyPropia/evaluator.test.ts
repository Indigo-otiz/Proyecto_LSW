import { describe, expect, it, vi } from 'vitest';
import { CoreResultDTOSchema, unavailable, type CoreResultDTO } from '@sixseven/contracts';
import { coreRegistry } from '@sixseven/quant-core';
import { strategyPropiaCore, evaluateStrategyPropia } from '../../../../projects/packages/quant-core/src/cores/strategyPropia/index.js';
import { ccFixture, cspFixture, fixtureValue } from './fixtures.js';

function metric(result: CoreResultDTO, name: string) {
  const evidence = result.evidence.find(item => item.metric === name);
  if (!evidence) throw new Error(`Missing evidence ${name}`);
  return evidence;
}

describe('C02 output and isolation', () => {
  it('EP-01-A/EP-11-A emits a C00 validated PASS for complete CC and configured CSP', () => {
    for (const fixture of [ccFixture(), cspFixture()]) {
      const result = evaluateStrategyPropia(fixture);
      expect(result).toMatchObject({ coreId: 'ESTRATEGIA_PROPIA', status: 'PASS', score: 1, confidence: 1, signal: 'SELL', source: 'LocalEngine' });
      expect(CoreResultDTOSchema.safeParse(result).success).toBe(true);
      expect(result.freshnessSeconds).toBe(60);
      expect(result.limitations.join(' ')).toContain('no certeza de mercado');
    }
  });

  it('EP-11-A emits FAIL, with complete evidence confidence rather than financial certainty', () => {
    const fixture = ccFixture();
    fixtureValue(fixture.strategyInput.account).availableShares = 99;
    const result = evaluateStrategyPropia(fixture);
    expect(result).toMatchObject({ status: 'FAIL', score: 0, confidence: 1, signal: 'NONE' });
    expect(metric(result, 'EP-07.availableShares').interpretation).toBe('FAIL');
    expect(result.explanation).toContain('nunca probabilidad');
  });

  it('EP-11-B gives UNAVAILABLE precedence while retaining a known failure', () => {
    const fixture = cspFixture();
    fixtureValue(fixture.strategyInput.market).deltaUnitLong = 0.25;
    const result = evaluateStrategyPropia({ ...fixture, strategyInput: { ...fixture.strategyInput, fundamental: undefined } });
    expect(result).toMatchObject({ status: 'UNAVAILABLE', score: 0, confidence: 0, signal: 'NONE' });
    expect(metric(result, 'EP-05.deltaUnitLong').interpretation).toBe('FAIL');
    expect(result.limitations.join(' ')).toContain('NOT_PROVIDED');
  });

  it.each(['market', 'account', 'technical', 'policy', 'currency', 'totalFees', 'inputId', 'contractId'])('EP-11/EP-12-B never approves absent %s', field => {
    const fixture = ccFixture();
    const result = evaluateStrategyPropia({ ...fixture, strategyInput: { ...fixture.strategyInput, [field]: undefined } });
    expect(result).toMatchObject({ status: 'UNAVAILABLE', score: 0, confidence: 0, signal: 'NONE' });
    expect(CoreResultDTOSchema.safeParse(result).success).toBe(true);
    expect(result.evidence.some(item => item.observedValue === 'NOT_PROVIDED')).toBe(true);
  });

  it('EP-09-B missing CSP threshold/approval reference never becomes a default or PASS', () => {
    for (const patch of [{ cspMinAnnualizedReturn: undefined }, { id: undefined }, { approvalRef: undefined }]) {
      const fixture = cspFixture();
      const result = evaluateStrategyPropia({ ...fixture, strategyInput: {
        ...fixture.strategyInput, policy: { ...fixture.strategyInput.policy, ...patch },
      } });
      expect(result).toMatchObject({ status: 'UNAVAILABLE', score: 0, signal: 'NONE' });
    }
  });

  it('EP-10-B preserves unavailable fundamental reason rather than approving a neutral default', () => {
    const fixture = cspFixture();
    const result = evaluateStrategyPropia({ ...fixture, strategyInput: { ...fixture.strategyInput, fundamental: unavailable('DEPENDENCY_UNAVAILABLE') } });
    expect(result.status).toBe('UNAVAILABLE');
    expect(metric(result, 'EP-12.issue.fundamental').observedValue).toBe('DEPENDENCY_UNAVAILABLE');
  });

  it('EP-12-A preserves contract, input, policy, units, timestamps, sources and each applicable rule', () => {
    const fixture = cspFixture();
    const result = evaluateStrategyPropia(fixture);
    for (const name of ['inputId', 'contractId', 'policyId', 'approvalRef', 'market.source', 'market.observedAt', 'market.symbol', 'account.source', 'technical.source', 'fundamental.source']) {
      expect(metric(result, `EP-12.${name}`).observedValue).not.toBe('NOT_PROVIDED');
    }
    expect(metric(result, 'EP-08.referenceBasis').observedValue).toBe('STRIKE_NOTIONAL');
    expect(metric(result, 'EP-08.referenceCapital').observedValue).toBe(9500);
    expect(metric(result, 'EP-08.grossPremium').observedValue).toBe(150);
    expect(metric(result, 'EP-08.totalFees').observedValue).toBe(1);
    expect(metric(result, 'EP-02.contractMultiplier').observedValue).toBe(100);
  });

  it('EP-03-B/EP-12 retains stale provenance and the actual age without fabricating market freshness', () => {
    const fixture = ccFixture();
    fixtureValue(fixture.strategyInput.market).observedAt = '2026-11-07T11:00:00Z';
    const result = evaluateStrategyPropia(fixture);
    expect(result.status).toBe('UNAVAILABLE');
    expect(metric(result, 'EP-12.market.observedAt').observedValue).toBe('2026-11-07T11:00:00.000Z');
    expect(metric(result, 'EP-03.market.ageSeconds').observedValue).toBe(3600);
    expect(result.limitations.join(' ')).toContain('STALE_DATA');
  });

  it('EP-02-B does not leak non-finite computed numbers into a valid DTO', () => {
    const fixture = ccFixture();
    fixtureValue(fixture.strategyInput.market).marketPremiumPerUnit = Number.MAX_VALUE;
    const result = evaluateStrategyPropia(fixture);
    expect(result.status).toBe('UNAVAILABLE');
    expect(CoreResultDTOSchema.safeParse(result).success).toBe(true);
    expect(JSON.stringify(result)).not.toContain('Infinity');
    expect(result.limitations.join(' ')).toContain('premiumMetrics: INVALID_DATA');
  });

  it('EP-04-B handles expired contracts as complete failures without annualizing zero days', () => {
    const fixture = ccFixture();
    fixtureValue(fixture.strategyInput.market).expirationDate = '2026-11-07';
    const result = evaluateStrategyPropia(fixture);
    expect(result.status).toBe('FAIL');
    expect(metric(result, 'EP-09.annualizedReturn').observedValue).toBe('NOT_APPLICABLE');
  });

  it('EP-13-A same snapshot is reproducible and unmodified without network, env, clock or randomness', () => {
    const fixture = cspFixture();
    const before = structuredClone(fixture);
    const first = evaluateStrategyPropia(fixture);
    const guard = () => { throw new Error('External effect forbidden'); };
    const clock = vi.spyOn(Date, 'now').mockImplementation(guard);
    const random = vi.spyOn(Math, 'random').mockImplementation(guard);
    const fetch = vi.spyOn(globalThis, 'fetch').mockImplementation(guard);
    try {
      expect(evaluateStrategyPropia(fixture)).toEqual(first);
      expect(fixture).toEqual(before);
      expect(clock).not.toHaveBeenCalled();
      expect(random).not.toHaveBeenCalled();
      expect(fetch).not.toHaveBeenCalled();
    } finally {
      clock.mockRestore(); random.mockRestore(); fetch.mockRestore();
    }
  });

  it('EP-14-B local plugin satisfies C00 without mutating the central registry', () => {
    const before = coreRegistry.getAllIds();
    expect(strategyPropiaCore.id).toBe('ESTRATEGIA_PROPIA');
    expect(strategyPropiaCore.evaluate(ccFixture()).status).toBe('PASS');
    expect(coreRegistry.getAllIds()).toEqual(before);
    expect(Object.isFrozen(strategyPropiaCore)).toBe(true);
  });

  it('[COR-05]-A/I conserva outcome de checks (PASS, FAIL, UNAVAILABLE, NOT_APPLICABLE) y omite en record', () => {
    const passResult = evaluateStrategyPropia(cspFixture());
    expect(metric(passResult, 'EP-04.dte').outcome).toBe('PASS');
    expect(metric(passResult, 'EP-09.annualizedReturn').outcome).toBe('PASS');
    for (const name of ['EP-12.inputId', 'EP-12.contractId', 'EP-02.currency', 'EP-08.referenceBasis']) {
      expect('outcome' in metric(passResult, name), name).toBe(false);
    }

    const failFixture = ccFixture();
    fixtureValue(failFixture.strategyInput.account).availableShares = 99;
    expect(metric(evaluateStrategyPropia(failFixture), 'EP-07.availableShares').outcome).toBe('FAIL');

    const unavailFixture = cspFixture();
    const unavailResult = evaluateStrategyPropia({ ...unavailFixture, strategyInput: { ...unavailFixture.strategyInput, fundamental: undefined } });
    expect(metric(unavailResult, 'EP-10.eligibleToOwn').outcome).toBe('UNAVAILABLE');

    const expiredFixture = ccFixture();
    fixtureValue(expiredFixture.strategyInput.market).expirationDate = '2026-11-07';
    expect(metric(evaluateStrategyPropia(expiredFixture), 'EP-09.annualizedReturn').outcome).toBe('NOT_APPLICABLE');
  });
});
