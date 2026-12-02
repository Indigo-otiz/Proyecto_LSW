import { describe, expect, it } from 'vitest';
import { available, unavailable } from '@sixseven/contracts/common';
import { UnderlyingComboRequestSchema } from '@sixseven/contracts/strategies';
import { evaluateUnderlyingComboStrategy } from '@sixseven/quant-core';
import { rawRequest, references, terminal, mtm, type Spec } from './fixtures.js';

const covered = references[0]!.spec;
const run = (raw: unknown) => evaluateUnderlyingComboStrategy(raw as never);
const invalid = { category: 'VALIDATION', reasonCode: 'INVALID_INPUT' };

describe('UCS-02/03: global preconditions', () => {
  it.each(['LONG_CALL', 'LONG_PUT', 'SHORT_CALL', 'SHORT_PUT'])('UCS-02-A: F1 kind %s is rejected globally', kind => {
    const raw = rawRequest(covered); raw.composition.kind = kind;
    expect(run(raw)).toMatchObject(invalid);
  });

  it('UCS-03-A: pending premium, cost basis, fees or funding context are rejected; explicit zero is valid', () => {
    const premium = rawRequest(covered); premium.composition.legs[0].entryPremiumPerUnit = unavailable('NOT_PROVIDED');
    const cost = rawRequest(covered); cost.composition.underlyingPosition.value.costBasisPerUnit = unavailable('NOT_PROVIDED');
    const fees = rawRequest(covered); delete fees.fees;
    const funding = rawRequest(covered); delete funding.fundingContext;
    for (const raw of [premium, cost, fees, funding]) expect(run(raw)).toMatchObject(invalid);
    const zero = rawRequest(covered); zero.composition.legs[0].entryPremiumPerUnit = available(0);
    zero.composition.underlyingPosition.value.costBasisPerUnit = available(0); zero.fees.amount = 0;
    expect(run(zero)).toHaveProperty('context');
  });

  it('UCS-03-B: empty or duplicate scenarios fail; an unknown contract version is distinguished', () => {
    const empty = rawRequest(covered); empty.scenarios = [];
    const duplicate = rawRequest(covered); duplicate.scenarios = [terminal(60, 1), terminal(70, 1)];
    expect(run(empty)).toMatchObject(invalid);
    expect(run(duplicate)).toMatchObject(invalid);
    const version = rawRequest(covered); version.contractVersion = '9.9.9';
    expect(run(version)).toEqual({ category: 'VALIDATION', reasonCode: 'UNSUPPORTED_CONTRACT_VERSION' });
  });

  it('UCS-03-C: valuationAt after the common expiration is rejected', () => {
    const raw = rawRequest(covered); raw.valuationAt = '2027-02-01T00:00:00.000Z';
    expect(run(raw)).toMatchObject(invalid);
  });

  it('UCS-03: scenario-level engine rules are enforced on the F2 boundary', () => {
    const early = rawRequest(covered); early.scenarios = [{ ...terminal(60, 1), scenarioAt: '2026-12-01T00:00:00.000Z' }];
    const badSpot = rawRequest(covered); badSpot.scenarios = [mtm(0, 1)];
    const wrongExpiry = rawRequest(covered); wrongExpiry.scenarios = [{ ...terminal(60, 1), expirationAt: '2027-02-01T00:00:00.000Z' }];
    const beforeValuation = rawRequest(covered); beforeValuation.scenarios = [{ ...mtm(60, 1), scenarioAt: '2026-05-01T00:00:00.000Z' }];
    for (const raw of [early, badSpot, wrongExpiry, beforeValuation]) {
      expect(UnderlyingComboRequestSchema.safeParse(raw).success).toBe(false);
      expect(run(raw)).toMatchObject(invalid);
    }
  });

  it('UCS-03: schema issue paths point to the original scenario index', () => {
    const raw = rawRequest(covered); raw.scenarios = [terminal(60, 1), mtm(0, 2)];
    const parsed = UnderlyingComboRequestSchema.safeParse(raw);
    expect(parsed.success).toBe(false);
    if (!parsed.success) expect(parsed.error.issues.some(i => i.path[0] === 'scenarios' && i.path[1] === 1)).toBe(true);
  });

  it('UCS-03: currency and funding currency must match the composition', () => {
    const fees = rawRequest(covered); fees.fees.currency = 'EUR';
    const funding = rawRequest(covered); funding.fundingContext.reservedCash = available({ amount: 1, currency: 'EUR' });
    for (const raw of [fees, funding]) expect(run(raw)).toMatchObject(invalid);
  });

  it('UCS-13-C: a Collar with different expirations is rejected globally', () => {
    const spec: Spec = { kind: 'COLLAR', underlying: { quantity: 100, cost: 50 }, legs: [
      { type: 'PUT', side: 'LONG', strike: 45, premium: 1 }, { type: 'CALL', side: 'SHORT', strike: 60, premium: 2, expiry: '2027-02-01T00:00:00.000Z' }] };
    expect(run(rawRequest(spec))).toMatchObject(invalid);
  });

  it('UCS-13: incomplete or reversed compositions never reach the evaluator', () => {
    const missingLeg = rawRequest(references[3]!.spec); missingLeg.composition.legs.pop();
    const noUnderlying = rawRequest(covered); noUnderlying.composition.underlyingPosition = unavailable('NOT_PROVIDED');
    const strikes = rawRequest(references[3]!.spec); strikes.composition.legs[0].contract.strike = 70;
    const csp = rawRequest(references[1]!.spec); csp.composition.underlyingPosition = available({ underlyingSymbol: 'SPY', side: 'LONG', quantity: 1, currency: 'USD',
      costBasisPerUnit: available(1), openedAt: unavailable('NOT_PROVIDED') });
    for (const raw of [missingLeg, noUnderlying, strikes, csp]) expect(run(raw)).toMatchObject(invalid);
  });

  it('UCS-03: failures never fabricate context and carry no partial result', () => {
    const raw = rawRequest(covered); delete raw.fees;
    const output = run(raw);
    expect(output).not.toHaveProperty('context');
    expect(output).not.toHaveProperty('result');
  });
});
