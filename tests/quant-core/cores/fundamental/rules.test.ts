import { describe, expect, it } from 'vitest';
import {
  CC_DEBT_EXCEPTION_SCORE_CAP,
  CC_LIQUIDITY_EXCEPTION_SCORE,
  FAIL_SCORE_CEILING,
  evaluateFundamentalRules,
  liquidityRule,
  profitabilityRule,
  solvencyRule,
} from '../../../../projects/packages/quant-core/src/cores/fundamental/rules.js';
import { evaluateFundamental } from '../../../../projects/packages/quant-core/src/cores/fundamental/evaluator.js';
import { HEALTHY_METRICS, TEST_POLICY, fundamentalFixture } from './fixtures.js';

const metrics = (override: Record<string, number> = {}) => ({ ...HEALTHY_METRICS, ...override });

describe('C05 fundamental rules', () => {
  describe('FND-02 profitability', () => {
    it('FND-02-A EPS 2.50 and margin 0.15 pass', () => {
      const rule = profitabilityRule(metrics({ eps: 2.5, operatingMargin: 0.15 }));
      expect(rule.outcome).toBe('PASS');
    });
    it('FND-02-B negative EPS or negative margin fail', () => {
      expect(profitabilityRule(metrics({ eps: -0.45 })).outcome).toBe('FAIL');
      expect(profitabilityRule(metrics({ operatingMargin: -0.01 })).outcome).toBe('FAIL');
    });
    it('FND-02 frontier: zero EPS and zero margin fail (strictly positive)', () => {
      expect(profitabilityRule(metrics({ eps: 0 })).outcome).toBe('FAIL');
      expect(profitabilityRule(metrics({ operatingMargin: 0 })).outcome).toBe('FAIL');
    });
  });

  describe('FND-03 solvency', () => {
    it('FND-03-A D/E 1.20 versus ceiling 2.0 passes in both strategies', () => {
      for (const strategy of ['COVERED_CALL', 'CASH_SECURED_PUT'] as const) {
        expect(solvencyRule(strategy, metrics({ debtToEquity: 1.2 }), TEST_POLICY).outcome).toBe('PASS');
      }
    });
    it('FND-03 frontier: D/E exactly at the ceiling passes', () => {
      expect(solvencyRule('CASH_SECURED_PUT', metrics({ debtToEquity: 2.0 }), TEST_POLICY).outcome).toBe('PASS');
    });
    it('FND-03-B D/E 2.40 in CSP fails without exception', () => {
      const rule = solvencyRule('CASH_SECURED_PUT', metrics({ debtToEquity: 2.4 }), TEST_POLICY);
      expect(rule.outcome).toBe('FAIL');
      expect(rule.exceptionApplied).toBe(false);
    });
    it('FND-03-C D/E 2.40, margin 0.15 and positive EPS pass in CC with a score penalty', () => {
      const rule = solvencyRule('COVERED_CALL', metrics({ debtToEquity: 2.4, operatingMargin: 0.15 }), TEST_POLICY);
      expect(rule.outcome).toBe('PASS');
      expect(rule.exceptionApplied).toBe(true);
      const dto = evaluateFundamental(fundamentalFixture({ strategy: 'COVERED_CALL', metrics: { debtToEquity: 2.4 } }));
      expect(dto.status).toBe('PASS');
      expect(dto.score).toBe(0.85);
      expect(dto.limitations.some(l => l.includes('Penalización de score'))).toBe(true);
    });
    it('FND-03 CC exception frontiers: margin below 0.12, D/E above 3.0 or EPS <= 0 fail', () => {
      expect(solvencyRule('COVERED_CALL', metrics({ debtToEquity: 2.4, operatingMargin: 0.119 }), TEST_POLICY).outcome).toBe('FAIL');
      expect(solvencyRule('COVERED_CALL', metrics({ debtToEquity: 3.01 }), TEST_POLICY).outcome).toBe('FAIL');
      expect(solvencyRule('COVERED_CALL', metrics({ debtToEquity: 3.0, operatingMargin: 0.12 }), TEST_POLICY).outcome).toBe('PASS');
      expect(solvencyRule('COVERED_CALL', metrics({ debtToEquity: 2.4, eps: 0 }), TEST_POLICY).outcome).toBe('FAIL');
    });
    it('FND-03 no approved policy yields UNAVAILABLE with explicit evidence, never a silent default', () => {
      const rule = solvencyRule('CASH_SECURED_PUT', metrics(), undefined);
      expect(rule.outcome).toBe('UNAVAILABLE');
      expect(rule.checks[0]).toMatchObject({
        thresholdValue: 'EXPLICIT_APPROVED_POLICY_REQUIRED',
        observedValue: 'NO_POLICY_SUPPLIED',
      });
    });
    it('FND-03 CC exception is opt-in: absent => general rule FAIL; half-supplied => UNAVAILABLE', () => {
      const { ccMaxDebtToEquity: _a, ccMinOperatingMargin: _b, ...noException } = TEST_POLICY;
      expect(solvencyRule('COVERED_CALL', metrics({ debtToEquity: 2.4 }), noException).outcome).toBe('FAIL');
      const { ccMinOperatingMargin: _c, ...half } = TEST_POLICY;
      expect(solvencyRule('COVERED_CALL', metrics({ debtToEquity: 2.4 }), half).outcome).toBe('UNAVAILABLE');
    });
  });

  describe('FND-04 liquidity zones', () => {
    it('FND-04-A zone 3 (0.65/0.40 and the 0.0/0.0 frontier) vetoes with FAIL, score 0.0 and signal NONE', () => {
      for (const ratios of [{ currentRatio: 0.65, quickRatio: 0.4 }, { currentRatio: 0, quickRatio: 0 }]) {
        const rule = liquidityRule('COVERED_CALL', metrics(ratios), TEST_POLICY);
        expect(rule.zone).toBe(3);
        expect(rule.veto).toBe(true);
        const dto = evaluateFundamental(fundamentalFixture({ strategy: 'COVERED_CALL', metrics: ratios }));
        expect(dto).toMatchObject({ status: 'FAIL', score: 0, signal: 'NONE' });
        expect(dto.limitations.some(l => l.includes('liquidez crítica'))).toBe(true);
      }
    });
    it('FND-04 zone 3 triggers on either ratio and ignores a healthy EPS/margin', () => {
      expect(liquidityRule('COVERED_CALL', metrics({ currentRatio: 0.79 }), TEST_POLICY).zone).toBe(3);
      expect(liquidityRule('COVERED_CALL', metrics({ quickRatio: 0.49 }), TEST_POLICY).zone).toBe(3);
      expect(liquidityRule('COVERED_CALL', metrics({ currentRatio: 0.8, quickRatio: 0.5 }), TEST_POLICY).zone).toBe(2);
    });
    it('FND-04-B zone 2 (0.90/0.70) fails in CSP and globally', () => {
      const rule = liquidityRule('CASH_SECURED_PUT', metrics({ currentRatio: 0.9, quickRatio: 0.7 }), TEST_POLICY);
      expect(rule.zone).toBe(2);
      expect(rule.outcome).toBe('FAIL');
      const dto = evaluateFundamental(fundamentalFixture({ metrics: { currentRatio: 0.9, quickRatio: 0.7 } }));
      expect(dto.status).toBe('FAIL');
      expect(dto.score).toBeGreaterThan(0);
      expect(dto.score).toBeLessThanOrEqual(0.49);
    });
    it('FND-04-C zone 1 (1.50/1.10) passes; thresholds are inclusive', () => {
      expect(liquidityRule('CASH_SECURED_PUT', metrics({ currentRatio: 1.5, quickRatio: 1.1 }), TEST_POLICY).outcome).toBe('PASS');
      expect(liquidityRule('CASH_SECURED_PUT', metrics({ currentRatio: 1.0, quickRatio: 0.8 }), TEST_POLICY).zone).toBe(1);
    });
    it('FND-04 missing liquidity policy yields UNAVAILABLE evidence per missing threshold', () => {
      const { vetoQuickRatio: _v, ...partial } = TEST_POLICY;
      const rule = liquidityRule('CASH_SECURED_PUT', metrics(), partial);
      expect(rule.outcome).toBe('UNAVAILABLE');
      expect(rule.checks.filter(c => c.outcome === 'UNAVAILABLE').map(c => c.metric)).toEqual(['FND-04.policy.vetoQuickRatio']);
    });
  });

  describe('FND-05 strategy aggregation and non-annulment', () => {
    it('FND-05-A CSP with positive EPS, quick 1.0 and low leverage passes with HOLD and score >= 0.70', () => {
      const dto = evaluateFundamental(fundamentalFixture({ metrics: { quickRatio: 1.0, debtToEquity: 0.5 } }));
      expect(dto).toMatchObject({ status: 'PASS', signal: 'HOLD' });
      expect(dto.score).toBeGreaterThanOrEqual(0.7);
    });
    it('FND-05-B CSP with quick ratio below the safety threshold fails', () => {
      const dto = evaluateFundamental(fundamentalFixture({ metrics: { quickRatio: 0.7 } }));
      expect(dto.status).toBe('FAIL');
      expect(dto.signal).toBe('NONE');
    });
    it('FND-05-C CC in zone 2 with margin 0.18 and positive EPS passes with a documented tight-liquidity warning', () => {
      const dto = evaluateFundamental(
        fundamentalFixture({ strategy: 'COVERED_CALL', metrics: { currentRatio: 0.9, quickRatio: 0.7, operatingMargin: 0.18 } }),
      );
      expect(dto.status).toBe('PASS');
      expect(dto.score).toBe(0.7);
      expect(dto.limitations.some(l => l.includes('liquidez ajustada'))).toBe(true);
    });
    it('FND-05 CC in zone 2 whose margin does not compensate fails', () => {
      const dto = evaluateFundamental(
        fundamentalFixture({ strategy: 'COVERED_CALL', metrics: { currentRatio: 0.9, quickRatio: 0.7, operatingMargin: 0.14 } }),
      );
      expect(dto.status).toBe('FAIL');
    });
    it('FND-05 invariant: a CC debt exception never overrides EPS <= 0 or the zone 3 veto', () => {
      const lossMaking = evaluateFundamental(
        fundamentalFixture({ strategy: 'COVERED_CALL', metrics: { debtToEquity: 2.4, eps: -0.45 } }),
      );
      expect(lossMaking.status).toBe('FAIL');
      const insolvent = evaluateFundamental(
        fundamentalFixture({ strategy: 'COVERED_CALL', metrics: { debtToEquity: 2.4, currentRatio: 0.3 } }),
      );
      expect(insolvent).toMatchObject({ status: 'FAIL', score: 0 });
    });
    it('FND-05 combined CC exceptions keep PASS within [0.70, 1.0]', () => {
      const dto = evaluateFundamental(
        fundamentalFixture({ strategy: 'COVERED_CALL', metrics: { debtToEquity: 2.4, currentRatio: 0.9, quickRatio: 0.7, operatingMargin: 0.18 } }),
      );
      expect(dto.status).toBe('PASS');
      expect(dto.score).toBeGreaterThanOrEqual(0.7);
      expect(dto.score).toBeLessThanOrEqual(1);
    });
    it('UNAVAILABLE dominates FAIL: a known failure plus a missing policy threshold is UNAVAILABLE', () => {
      const dto = evaluateFundamental(fundamentalFixture({ metrics: { eps: -1 }, policy: { maxDebtToEquity: undefined } }));
      expect(dto.status).toBe('UNAVAILABLE');
      expect(dto.score).toBe(0);
    });
    it('evaluates every rule independently (rules tuple order is profitability, solvency, liquidity)', () => {
      const { rules } = evaluateFundamentalRules('CASH_SECURED_PUT', metrics(), TEST_POLICY);
      expect(rules.map(rule => rule.id)).toEqual(['FND-02', 'FND-03', 'FND-04']);
    });
  });

  describe('S-2 zone 3 veto under UNAVAILABLE precedence', () => {
    const zone3 = { currentRatio: 0.3, quickRatio: 0.2 };
    const veto = (dto: ReturnType<typeof evaluateFundamental>) => dto.evidence.find(e => e.metric === 'FND-04.insolvencyVeto');

    it.each([
      ['solvency policy missing', { policy: { maxDebtToEquity: undefined } }],
      ['maxObservationAgeSeconds missing', { policy: { maxObservationAgeSeconds: undefined } }],
      ['stale observation', { policy: { maxObservationAgeSeconds: 1 } }],
    ])('keeps UNAVAILABLE, score 0 and no signal while preserving the veto in evidence: %s', (_name, extra) => {
      for (const strategy of ['CASH_SECURED_PUT', 'COVERED_CALL'] as const) {
        const dto = evaluateFundamental(fundamentalFixture({ strategy, metrics: zone3, ...extra }));
        expect(dto, strategy).toMatchObject({ status: 'UNAVAILABLE', signal: 'NONE', score: 0 });
        expect(veto(dto), strategy).toMatchObject({ observedValue: 'ACTIVE', thresholdValue: 'liquidity zone 3' });
        expect(veto(dto)?.interpretation).toContain('UNAVAILABLE prevalece');
        expect(dto.limitations.some(l => l.includes('liquidez crítica'))).toBe(true);
        expect(dto.explanation).toContain('veto de insolvencia');
      }
    });

    it('records the same veto row when the result is FAIL, and no row outside zone 3', () => {
      const failing = evaluateFundamental(fundamentalFixture({ metrics: zone3 }));
      expect(failing).toMatchObject({ status: 'FAIL', score: 0, signal: 'NONE' });
      expect(veto(failing)?.interpretation).toContain('FAIL con score 0.0');
      expect(veto(evaluateFundamental(fundamentalFixture()))).toBeUndefined();
      expect(veto(evaluateFundamental(fundamentalFixture({ metrics: { currentRatio: 0.9, quickRatio: 0.7 } })))).toBeUndefined();
    });

    it('cannot identify the veto when the liquidity policy itself is missing', () => {
      const dto = evaluateFundamental(fundamentalFixture({ metrics: zone3, policy: { vetoCurrentRatio: undefined } }));
      expect(dto.status).toBe('UNAVAILABLE');
      expect(veto(dto)).toBeUndefined();
    });
  });

  describe('S-5 ratified policy fields and score conventions', () => {
    it('vetoCurrentRatio and vetoQuickRatio are configurable policy fields, not hard-coded 0.8/0.5', () => {
      const ratios = metrics({ currentRatio: 0.85, quickRatio: 0.6 });
      expect(liquidityRule('CASH_SECURED_PUT', ratios, TEST_POLICY).zone).toBe(2);
      expect(liquidityRule('CASH_SECURED_PUT', ratios, { ...TEST_POLICY, vetoCurrentRatio: 0.9 }).zone).toBe(3);
      expect(liquidityRule('CASH_SECURED_PUT', ratios, { ...TEST_POLICY, vetoQuickRatio: 0.65 }).zone).toBe(3);
      expect(liquidityRule('CASH_SECURED_PUT', ratios, { ...TEST_POLICY, vetoCurrentRatio: 0.5, vetoQuickRatio: 0.3 }).zone).toBe(2);
    });
    it('0.85, 0.70 and 0.49 are the ratified technical score conventions (subject to future review)', () => {
      expect([CC_DEBT_EXCEPTION_SCORE_CAP, CC_LIQUIDITY_EXCEPTION_SCORE, FAIL_SCORE_CEILING]).toEqual([0.85, 0.7, 0.49]);
    });
  });
});
