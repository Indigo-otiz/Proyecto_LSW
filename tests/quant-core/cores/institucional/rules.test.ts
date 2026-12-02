import { describe, expect, it } from 'vitest';
import {
  computePcr,
  pcrOpenInterestRule,
  pcrVolumeRule,
  positioningRule,
  unusualVolumeRule,
} from '../../../../projects/packages/quant-core/src/cores/institucional/rules.js';
import { evaluateInstitucional } from '../../../../projects/packages/quant-core/src/cores/institucional/evaluator.js';
import { TEST_POLICY, institutionalFixture } from './fixtures.js';

const ccChain = (strike95CallOi: number) => [
  { strike: 95, callOi: strike95CallOi, putOi: 0 },
  { strike: 105, callOi: 100, putOi: 0 },
  { strike: 115, callOi: 0, putOi: 100 },
];

describe('C05 institutional rules', () => {
  describe('INS-02 Put/Call Ratio', () => {
    it('INS-02-A putVolume 15000 / callVolume 10000 is exactly 1.50', () => {
      expect(computePcr(15000, 10000)).toEqual({ kind: 'VALUE', value: 1.5 });
      const rule = pcrVolumeRule(computePcr(15000, 10000), TEST_POLICY);
      expect(rule.checks[0]).toMatchObject({ metric: 'PCR_VOLUME', observedValue: 1.5, thresholdValue: 1.3 });
    });
    it('INS-02 zero puts with positive calls is a finite 0.0, not an error', () => {
      expect(computePcr(0, 10)).toEqual({ kind: 'VALUE', value: 0 });
    });
    it('INS-02-B zero call volume with puts records ZERO_CALL_VOLUME, FAILs and never yields Infinity or NaN', () => {
      const pcr = computePcr(5000, 0);
      expect(pcr).toEqual({ kind: 'ZERO_CALL' });
      const rule = pcrVolumeRule(pcr, TEST_POLICY);
      expect(rule.outcome).toBe('FAIL');
      expect(rule.checks[0]).toMatchObject({
        metric: 'PCR_VOLUME', observedValue: 'ZERO_CALL_VOLUME', thresholdValue: 1.3,
        interpretation: 'Volumen de calls nulo con presencia de puts; sesgo bajista extremo sin soporte en llamadas',
      });
      expect(JSON.stringify(rule)).not.toMatch(/Infinity|NaN|999/);
    });
    it('INS-02-B zero call Open Interest with puts records ZERO_CALL_OI and FAILs', () => {
      const rule = pcrOpenInterestRule(computePcr(12000, 0), TEST_POLICY);
      expect(rule.outcome).toBe('FAIL');
      expect(rule.checks[0]).toMatchObject({ metric: 'PCR_OPEN_INTEREST', observedValue: 'ZERO_CALL_OI', thresholdValue: 1.3 });
      expect(pcrOpenInterestRule(computePcr(12000, 0), undefined).checks[0]?.thresholdValue).toBe('EXPLICIT_APPROVED_POLICY_REQUIRED');
    });
    it('INS-02-B end to end: zero call volume is FAIL for both strategies without non-finite values', () => {
      for (const strategy of ['CASH_SECURED_PUT', 'COVERED_CALL'] as const) {
        const dto = evaluateInstitucional(
          institutionalFixture({ strategy, market: { callVolume: 0, putVolume: 5000, currentTotalVolume: 5000, selectedStrike: 110 } }),
        );
        expect(dto.status, strategy).toBe('FAIL');
        expect(dto.evidence.some(e => e.observedValue === 'ZERO_CALL_VOLUME')).toBe(true);
        const numbers = dto.evidence.map(e => e.observedValue).filter(v => typeof v === 'number');
        expect(numbers.every(Number.isFinite)).toBe(true);
      }
      const putOnlyChain = [90, 100, 110].map(strike => ({ strike, callOi: 0, putOi: 100 }));
      const oi = evaluateInstitucional(
        institutionalFixture({ market: { callOpenInterest: 0, putOpenInterest: 12000, strikes: putOnlyChain } }),
      );
      expect(oi.status).toBe('FAIL');
      expect(oi.evidence.some(e => e.observedValue === 'ZERO_CALL_OI')).toBe(true);
    });
    it('INS-02-C 0/0 volume is UNAVAILABLE with INSUFFICIENT_OPTION_VOLUME (and OI with INSUFFICIENT_OPEN_INTEREST)', () => {
      expect(computePcr(0, 0)).toEqual({ kind: 'ZERO_BOTH' });
      const dto = evaluateInstitucional(institutionalFixture({ market: { callVolume: 0, putVolume: 0, currentTotalVolume: 0 } }));
      expect(dto.status).toBe('UNAVAILABLE');
      expect(dto.evidence.some(e => e.observedValue === 'INSUFFICIENT_OPTION_VOLUME')).toBe(true);
      const oi = evaluateInstitucional(institutionalFixture({ market: { callOpenInterest: 0, putOpenInterest: 0 } }));
      expect(oi.status).toBe('UNAVAILABLE');
      expect(oi.evidence.some(e => e.observedValue === 'INSUFFICIENT_OPEN_INTEREST')).toBe(true);
    });
  });

  describe('INS-04 unusual volume', () => {
    it('INS-04-A volume 30000 against an average of 10000 raises an alert with observedValue 3.0 and threshold 2.0', () => {
      const { rule, alert, ratio } = unusualVolumeRule(30000, 10000, TEST_POLICY);
      expect(ratio).toBe(3);
      expect(alert).toBe(true);
      expect(rule.checks[0]).toMatchObject({ observedValue: 3, thresholdValue: 2 });
      const dto = evaluateInstitucional(
        institutionalFixture({ input: { contractVolume: { contractSymbol: 'TEST261218P00095000', avgDailyVolume20D: 10000, sessionCount: 20, currentVolume: 30000, currentSessionDate: '2026-11-07' } } }),
      );
      expect(dto.evidence.find(e => e.metric === 'INS-04.alert')?.observedValue).toBe('UNUSUAL_VOLUME');
    });
    it('INS-04 the alert is evidence only and does not change the status', () => {
      const normal = evaluateInstitucional(institutionalFixture());
      const alerted = evaluateInstitucional(
        institutionalFixture({ input: { contractVolume: { contractSymbol: 'TEST261218P00095000', avgDailyVolume20D: 10000, sessionCount: 20, currentVolume: 30000, currentSessionDate: '2026-11-07' } } }),
      );
      expect(normal.status).toBe('PASS');
      expect(alerted.status).toBe('PASS');
    });
    it('INS-04-B ratio 1.10 is normal without an alert; the threshold is inclusive', () => {
      const normal = unusualVolumeRule(11000, 10000, TEST_POLICY);
      expect(normal.alert).toBe(false);
      expect(normal.ratio).toBeCloseTo(1.1, 12);
      expect(unusualVolumeRule(20000, 10000, TEST_POLICY).alert).toBe(true);
    });
    it('INS-04 without a supplied threshold the rule is UNAVAILABLE, never a silent default', () => {
      expect(unusualVolumeRule(30000, 10000, undefined).rule.outcome).toBe('UNAVAILABLE');
    });
  });

  describe('INS-05 positioning', () => {
    const csp = (selectedStrike: number, maxPain: number, put: number, call: number) =>
      positioningRule({
        strategy: 'CASH_SECURED_PUT', spotPrice: 100, selectedStrike, maxPainStrike: maxPain,
        pcrVolume: computePcr(put, call), strikes: ccChain(0), callOpenInterest: 0, policy: TEST_POLICY,
      });
    const cc = (spot: number, selectedStrike: number, maxPain: number, strike95CallOi: number, policy = TEST_POLICY) =>
      positioningRule({
        strategy: 'COVERED_CALL', spotPrice: spot, selectedStrike, maxPainStrike: maxPain,
        pcrVolume: computePcr(1, 1), strikes: ccChain(strike95CallOi), callOpenInterest: 10000, policy,
      });

    it('INS-05-A CSP spot 100, strike 95, Max Pain 100, PCR 0.90 passes', () => {
      expect(csp(95, 100, 9000, 10000).outcome).toBe('PASS');
      expect(evaluateInstitucional(institutionalFixture()).status).toBe('PASS');
    });
    it('INS-05-B CSP spot 100, strike 105, Max Pain 100, PCR 1.50 fails', () => {
      expect(csp(105, 100, 15000, 10000).outcome).toBe('FAIL');
      const dto = evaluateInstitucional(
        institutionalFixture({ market: { selectedStrike: 105, putVolume: 15000, callVolume: 10000, currentTotalVolume: 25000 } }),
      );
      expect(dto.status).toBe('FAIL');
    });
    it('INS-05 CSP fails on either condition alone and the PCR threshold is inclusive', () => {
      expect(csp(105, 100, 9000, 10000).outcome).toBe('FAIL'); // strike above Max Pain, PCR ok
      expect(csp(95, 100, 15000, 10000).outcome).toBe('FAIL'); // strike ok, PCR above 1.3
      expect(csp(100, 100, 13000, 10000).outcome).toBe('PASS'); // strike == Max Pain, PCR == 1.3
    });
    it('INS-05 CSP without maxPcrCsp is UNAVAILABLE', () => {
      const { maxPcrCsp: _omit, ...policy } = TEST_POLICY;
      const rule = positioningRule({
        strategy: 'CASH_SECURED_PUT', spotPrice: 100, selectedStrike: 95, maxPainStrike: 100,
        pcrVolume: computePcr(9, 10), strikes: ccChain(0), callOpenInterest: 0, policy,
      });
      expect(rule.outcome).toBe('UNAVAILABLE');
    });
    it('INS-05-C CC spot 100, strike 110, Max Pain 100 passes', () => {
      expect(cc(100, 110, 100, 0).outcome).toBe('PASS');
      expect(cc(100, 100, 100, 0).outcome).toBe('PASS'); // strike == Max Pain
    });
    it('INS-05-D CC below Max Pain with a 30% Call OI barrier at 95 passes and records the barrier', () => {
      const rule = cc(90, 98, 105, 3000);
      expect(rule.outcome).toBe('PASS');
      const barrier = rule.checks.find(c => c.metric === 'INS-05.callOiBarrierConcentration');
      expect(barrier?.observedValue).toBe(0.3);
      expect(barrier?.interpretation).toContain('strike 95');
    });
    it('INS-05-E CC below Max Pain with only a 10% Call OI barrier fails', () => {
      const rule = cc(90, 98, 105, 1000);
      expect(rule.outcome).toBe('FAIL');
      const barrier = rule.checks.find(c => c.metric === 'INS-05.callOiBarrierConcentration');
      expect(barrier?.observedValue).toBe(0.1); // highest concentration observed, below the 25% threshold
      expect(barrier?.thresholdValue).toBe(0.25);
      expect(barrier?.interpretation).toContain('Sin barrera suficiente');
      expect(barrier?.interpretation).toContain('10.00% en el strike 95');
    });
    it('INS-05 barrier frontiers: exactly 25% passes; a strike at or below spot or above the selected strike does not count', () => {
      expect(cc(90, 98, 105, 2500).outcome).toBe('PASS');
      expect(cc(95, 98, 105, 3000).outcome).toBe('FAIL'); // barrier at 95 == spot: not strictly above
      expect(cc(90, 94, 105, 3000).outcome).toBe('FAIL'); // barrier at 95 > selected strike 94
      expect(cc(90, 95, 105, 3000).outcome).toBe('PASS'); // barrier at 95 == selected strike
    });
    it('INS-05 CC without the barrier fraction is UNAVAILABLE only when a barrier is needed', () => {
      const { minCallOiConcentrationFraction: _omit, ...policy } = TEST_POLICY;
      expect(cc(90, 98, 105, 3000, policy as typeof TEST_POLICY).outcome).toBe('UNAVAILABLE');
      expect(cc(100, 110, 100, 0, policy as typeof TEST_POLICY).outcome).toBe('PASS');
    });
    it('INS-05 a chain without Call OI cannot create a barrier and never divides by zero', () => {
      const rule = positioningRule({
        strategy: 'COVERED_CALL', spotPrice: 90, selectedStrike: 98, maxPainStrike: 105,
        pcrVolume: computePcr(1, 1), strikes: ccChain(0), callOpenInterest: 0, policy: TEST_POLICY,
      });
      expect(rule.outcome).toBe('FAIL');
      expect(rule.checks.every(c => typeof c.observedValue !== 'number' || Number.isFinite(c.observedValue))).toBe(true);
    });
  });

  describe('S-4 Call OI barrier evidence reports the highest concentration observed', () => {
    const run = (strikes: { strike: number; callOi: number; putOi: number }[], fraction = 0.25, selectedStrike = 98) =>
      positioningRule({
        strategy: 'COVERED_CALL', spotPrice: 90, selectedStrike, maxPainStrike: 105,
        pcrVolume: computePcr(1, 1), strikes, callOpenInterest: 10000,
        policy: { ...TEST_POLICY, minCallOiConcentrationFraction: fraction },
      });
    const evidence = (rule: ReturnType<typeof run>) => rule.checks.find(c => c.metric === 'INS-05.callOiBarrierConcentration');

    it('shows the strongest sub-threshold strike (ties: lower strike) without changing the FAIL decision', () => {
      const rule = run([
        { strike: 92, callOi: 1500, putOi: 0 },
        { strike: 95, callOi: 2000, putOi: 0 },
        { strike: 97, callOi: 2000, putOi: 0 },
      ]);
      expect(rule.outcome).toBe('FAIL');
      expect(evidence(rule)?.observedValue).toBe(0.2);
      expect(evidence(rule)?.interpretation).toContain('20.00% en el strike 95');
    });

    it('the decision depends only on reaching the threshold: the same chain passes with a lower fraction', () => {
      const chain = [{ strike: 95, callOi: 2000, putOi: 0 }, { strike: 105, callOi: 0, putOi: 0 }, { strike: 115, callOi: 0, putOi: 0 }];
      expect(run(chain, 0.25).outcome).toBe('FAIL');
      expect(run(chain, 0.2).outcome).toBe('PASS');
      expect(evidence(run(chain, 0.2))?.observedValue).toBe(0.2);
      expect(evidence(run(chain, 0.2))?.interpretation).toContain('Barrera de Call OI en el strike 95');
    });

    it('ignores strikes outside (spot, selectedStrike] when choosing the observed maximum', () => {
      const rule = run([
        { strike: 90, callOi: 9000, putOi: 0 }, // at spot: excluded
        { strike: 95, callOi: 500, putOi: 0 },
        { strike: 105, callOi: 9000, putOi: 0 }, // above the selected strike: excluded
      ]);
      expect(evidence(rule)?.observedValue).toBe(0.05);
      expect(rule.outcome).toBe('FAIL');
    });

    it('explains a window with no listed strikes and reports 0 without dividing by zero', () => {
      const none = run([{ strike: 85, callOi: 100, putOi: 0 }, { strike: 105, callOi: 100, putOi: 0 }, { strike: 115, callOi: 0, putOi: 100 }]);
      expect(evidence(none)).toMatchObject({ observedValue: 0, thresholdValue: 0.25 });
      expect(evidence(none)?.interpretation).toContain('no hay strikes listados');
      expect(none.outcome).toBe('FAIL');
      const zeroTotal = positioningRule({
        strategy: 'COVERED_CALL', spotPrice: 90, selectedStrike: 98, maxPainStrike: 105,
        pcrVolume: computePcr(1, 1), strikes: [{ strike: 95, callOi: 0, putOi: 0 }], callOpenInterest: 0, policy: TEST_POLICY,
      });
      expect(evidence(zeroTotal)?.observedValue).toBe(0);
      expect(zeroTotal.outcome).toBe('FAIL');
    });
  });
});
