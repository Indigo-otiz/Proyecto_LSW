import { describe, expect, it } from 'vitest';
import { validateStrategyInput } from '../../../../projects/packages/quant-core/src/cores/strategyPropia/input.js';
import { calculatePremiumMetrics, evaluateStrategyRules } from '../../../../projects/packages/quant-core/src/cores/strategyPropia/rules.js';
import { ccFixture, cspFixture, fixtureValue } from './fixtures.js';

function check(context: unknown, metric: string) {
  const result = evaluateStrategyRules(validateStrategyInput(context));
  const found = result.checks.find(rule => rule.metric === metric);
  if (!found) throw new Error(`Missing rule ${metric}`);
  return found;
}

describe('C02 strategy rules', () => {
  it.each([29, 30, 45, 46, 60, 0, -1])('EP-04-A/B DTE boundary %s for CC and CSP', dte => {
    for (const fixture of [ccFixture(), cspFixture()]) {
      fixtureValue(fixture.strategyInput.market).expirationDate = new Date(Date.parse('2026-11-07T00:00:00Z') + dte * 86_400_000).toISOString().slice(0, 10);
      expect(check(fixture, 'EP-04.dte').outcome).toBe(dte >= 30 && dte <= 45 ? 'PASS' : 'FAIL');
      const result = evaluateStrategyRules(validateStrategyInput(fixture));
      expect(result.issues).toEqual([]);
      if (dte <= 0) {
        expect(result.metrics?.annualizedReturn).toBeUndefined();
        expect(check(fixture, 'EP-09.annualizedReturn').outcome).toBe('NOT_APPLICABLE');
      }
    }
  });

  it.each([0.20, 0.35, 0.199999999, 0.350000001, -0.25])('EP-05-A CC signed LONG delta %s', delta => {
    const fixture = ccFixture();
    fixtureValue(fixture.strategyInput.market).deltaUnitLong = delta;
    expect(check(fixture, 'EP-05.deltaUnitLong').outcome).toBe(delta >= .20 && delta <= .35 ? 'PASS' : 'FAIL');
  });

  it.each([-0.35, -0.20, -0.350000001, -0.199999999, 0.25])('EP-05-A/B CSP signed LONG delta %s', delta => {
    const fixture = cspFixture();
    fixtureValue(fixture.strategyInput.market).deltaUnitLong = delta;
    expect(check(fixture, 'EP-05.deltaUnitLong').outcome).toBe(delta >= -.35 && delta <= -.20 ? 'PASS' : 'FAIL');
  });

  it.each([99, 100, 101])('EP-06-A strict OTM at strike %s', strike => {
    for (const fixture of [ccFixture(), cspFixture()]) {
      fixtureValue(fixture.strategyInput.market).strike = strike;
      expect(check(fixture, 'EP-06.otm').outcome).toBe((fixture.strategy === 'COVERED_CALL' ? strike > 100 : strike < 100) ? 'PASS' : 'FAIL');
    }
  });

  it.each([104.99, 105, 105.01])('EP-06-B strike relative to average cost %s', cost => {
    const fixture = ccFixture();
    fixtureValue(fixture.strategyInput.account).averageCostPerShare = cost;
    expect(check(fixture, 'EP-06.costProtection').outcome).toBe(cost <= 105 ? 'PASS' : 'FAIL');
  });

  it.each([99, 100, 100.5])('EP-07-A CC available shares %s', shares => {
    const fixture = ccFixture();
    fixtureValue(fixture.strategyInput.account).availableShares = shares;
    expect(check(fixture, 'EP-07.availableShares').outcome).toBe(shares >= 100 ? 'PASS' : 'FAIL');
  });

  it.each([9499.99, 9500, 9500.01])('EP-07-B CSP available cash %s without future premium', cash => {
    const fixture = cspFixture();
    fixtureValue(fixture.strategyInput.account).availableCash = cash;
    expect(check(fixture, 'EP-07.availableCash').outcome).toBe(cash >= 9500 ? 'PASS' : 'FAIL');
  });

  it('EP-02-A/EP-07 scales both collateral and premium by explicit quantity and multiplier', () => {
    const fixture = cspFixture();
    fixture.strategyInput.contractQuantity = 2;
    fixture.strategyInput.contractMultiplier = 10;
    const metrics = evaluateStrategyRules(validateStrategyInput(fixture)).metrics;
    expect(metrics?.grossPremium).toBe(30);
    expect(metrics?.referenceCapital).toBe(1900);
  });

  it('EP-08-A independent premium and reference-capital oracle', () => {
    const metrics = evaluateStrategyRules(validateStrategyInput(ccFixture())).metrics;
    expect(metrics).toMatchObject({ grossPremium: 200, netPremium: 199, referenceCapital: 10500 });
    expect(metrics?.annualizedReturn).toBeCloseTo(0.2305873015873016, 14);
    expect(metrics?.monthlyEquivalent).toBeCloseTo(0.019215608465608465, 14);
    expect(metrics?.periodReturn).toBeCloseTo(0.018952380952380953, 14);
  });

  it.each([0, 200, 201])('EP-08-B distinguishes gross and net premium, fees=%s', fees => {
    const fixture = ccFixture();
    fixture.strategyInput.totalFees = fees;
    expect(check(fixture, 'EP-08.netPremium').outcome).toBe(fees < 200 ? 'PASS' : 'FAIL');
    if (fees === 201) expect(evaluateStrategyRules(validateStrategyInput(fixture)).metrics?.netPremium).toBe(-1);
    fixtureValue(fixture.strategyInput.market).marketPremiumPerUnit = 0;
    expect(check(fixture, 'EP-08.netPremium').outcome).toBe('FAIL');
  });

  it.each([0.539999999, 0.54, 0.540000001])('EP-09-A inclusive CC yield boundary without rounding: premium %s', premium => {
    const fixture = ccFixture();
    fixture.strategyInput.totalFees = 0;
    Object.assign(fixtureValue(fixture.strategyInput.market), { spot: 35, strike: 36.5, marketPremiumPerUnit: premium });
    expect(check(fixture, 'EP-09.annualizedReturn').outcome).toBe(premium >= .54 ? 'PASS' : 'FAIL');
    if (premium === .54) expect(evaluateStrategyRules(validateStrategyInput(fixture)).metrics?.annualizedReturn).toBeCloseTo(.18, 15);
  });

  it('EP-09-B/C requires explicit CSP policy and never reuses CC 18%', () => {
    const fixture = cspFixture();
    const yieldValue = evaluateStrategyRules(validateStrategyInput(fixture)).metrics!.annualizedReturn!;
    fixture.strategyInput.policy.cspMinAnnualizedReturn = yieldValue;
    expect(check(fixture, 'EP-09.annualizedReturn').outcome).toBe('PASS');
    fixture.strategyInput.policy.cspMinAnnualizedReturn = yieldValue + 1e-9;
    expect(check(fixture, 'EP-09.annualizedReturn').outcome).toBe('FAIL');
    const policy = { ...fixture.strategyInput.policy, cspMinAnnualizedReturn: undefined };
    const missing = { ...fixture, strategyInput: { ...fixture.strategyInput, policy } };
    expect(check(missing, 'EP-09.annualizedReturn').outcome).toBe('UNAVAILABLE');
    // A named test policy of zero is explicit; it is not a production approval.
    fixture.strategyInput.policy.cspMinAnnualizedReturn = 0;
    expect(check(fixture, 'EP-09.annualizedReturn').outcome).toBe('PASS');
  });

  it.each([0, 1, 2, 3])('EP-10-A/C independent support tests: %s', tests => {
    const fixture = cspFixture();
    fixtureValue(fixture.strategyInput.technical).supportTestCount = tests;
    expect(check(fixture, 'EP-10.supportTestCount').outcome).toBe(tests >= 2 ? 'PASS' : 'FAIL');
  });

  it.each([94, 95, 95.01])('EP-10-C support strictly above strike: %s', support => {
    const fixture = cspFixture();
    fixtureValue(fixture.strategyInput.technical).majorSupport = support;
    expect(check(fixture, 'EP-10.majorSupport').outcome).toBe(support > 95 ? 'PASS' : 'FAIL');
  });

  it('EP-10-B rejects explicit ineligibility; unwillingness is an order-confirmation condition, not a rule', () => {
    const fixture = cspFixture();
    fixtureValue(fixture.strategyInput.fundamental).eligibleToOwn = false;
    fixtureValue(fixture.strategyInput.account).willingToOwn = false;
    expect(check(fixture, 'EP-10.eligibleToOwn').outcome).toBe('FAIL');
    const rules = evaluateStrategyRules(validateStrategyInput(fixture));
    expect(rules.checks.some(rule => rule.metric === 'EP-10.willingToOwn')).toBe(false);
    expect(rules.operational).toEqual([expect.objectContaining({ metric: 'EP-10.willingToOwn', observedValue: 'false', thresholdValue: 'ORDER_CONFIRMATION' })]);
    const cc = ccFixture();
    fixtureValue(cc.strategyInput.technical).trend = 'OTHER';
    expect(check(cc, 'EP-10.trend').outcome).toBe('FAIL');
    fixtureValue(cc.strategyInput.technical).trend = 'SLIGHTLY_BULLISH';
    expect(check(cc, 'EP-10.trend').outcome).toBe('PASS');
  });

  it('EP-10-B retains a known rule rejection when evidence from another core is absent', () => {
    const fixture = cspFixture();
    fixtureValue(fixture.strategyInput.market).deltaUnitLong = 0.25;
    const result = evaluateStrategyRules(validateStrategyInput({ ...fixture, strategyInput: { ...fixture.strategyInput, fundamental: undefined } }));
    expect(result.checks.find(rule => rule.metric === 'EP-05.deltaUnitLong')?.outcome).toBe('FAIL');
    expect(result.issues.length).toBeGreaterThan(0);
  });

  it('EP-02-B rejects overflowing derived metrics, not Infinity in evidence', () => {
    const fixture = ccFixture();
    fixtureValue(fixture.strategyInput.market).marketPremiumPerUnit = Number.MAX_VALUE;
    expect(evaluateStrategyRules(validateStrategyInput(fixture)).issues).toContainEqual(expect.objectContaining({ path: 'premiumMetrics', code: 'INVALID_DATA' }));
    expect(calculatePremiumMetrics(2, Number.MIN_VALUE, 1, 0, 30)).toBeUndefined();
  });

  it('EP-13 evaluates rules without mutating the validated input', () => {
    const fixture = ccFixture();
    const input = validateStrategyInput(fixture);
    const before = structuredClone(input);
    expect(evaluateStrategyRules(input)).toEqual(evaluateStrategyRules(input));
    expect(input).toEqual(before);
  });
});
