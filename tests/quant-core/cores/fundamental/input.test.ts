import { describe, expect, it } from 'vitest';
import { FundamentalInputError, validateFundamentalInput } from '../../../../projects/packages/quant-core/src/cores/fundamental/input.js';
import { evaluateFundamental } from '../../../../projects/packages/quant-core/src/cores/fundamental/evaluator.js';
import { fundamentalFixture } from './fixtures.js';

const codes = (context: unknown) => validateFundamentalInput(context).issues.map(issue => issue.code);

describe('C05 fundamental input (FND-01)', () => {
  it('FND-01-A accepts a snapshot with finite metrics and consistent UTC dates', () => {
    const result = validateFundamentalInput(fundamentalFixture({ strategy: 'COVERED_CALL' }));
    expect(result.issues).toEqual([]);
    expect(result.identity.symbol).toBe('TEST');
    expect(result.ageSeconds).toBe(Date.parse('2026-11-07T12:00:00Z') / 1000 - Date.parse('2026-09-30T00:00:00Z') / 1000);
    const dto = evaluateFundamental(fundamentalFixture());
    expect(dto.status).not.toBe('UNAVAILABLE');
  });

  it('FND-01-A normalizes the symbol through C00', () => {
    const context = fundamentalFixture();
    context.symbol = ' test ';
    expect(validateFundamentalInput(context).identity.symbol).toBe('TEST');
  });

  it.each([
    ['missing asOf', { asOf: undefined }],
    ['missing evaluatedAt', { evaluatedAt: undefined }],
    ['unparseable asOf', { asOf: 'ayer' }],
    ['impossible calendar date', { asOf: '2026-02-30T00:00:00Z' }],
    ['empty symbol', { symbol: '' }],
    ['invalid strategy', { strategy: 'COLLAR' }],
  ])('FND-01 throws FundamentalInputError without fabricating a DTO: %s', (_name, override) => {
    const context = { ...fundamentalFixture(), ...override };
    expect(() => evaluateFundamental(context as never)).toThrow(FundamentalInputError);
  });

  it('FND-01 does not read the system clock for validation or freshness', () => {
    const realNow = Date.now;
    Date.now = () => { throw new Error('system clock must not be used'); };
    try {
      expect(evaluateFundamental(fundamentalFixture()).freshnessSeconds).toBe(60);
    } finally {
      Date.now = realNow;
    }
  });

  it('FND-01 asOf after evaluatedAt yields UNAVAILABLE/INVALID_DATA, not a throw', () => {
    const context = fundamentalFixture({ context: { evaluatedAt: '2026-11-07T11:00:00.000Z' } });
    const dto = evaluateFundamental(context);
    expect(dto.status).toBe('UNAVAILABLE');
    expect(dto.freshnessSeconds).toBe(0);
    expect(dto.evidence.some(e => e.observedValue === 'INVALID_DATA')).toBe(true);
  });

  it('FND-01 observedAt after asOf yields UNAVAILABLE/INVALID_DATA', () => {
    const context = fundamentalFixture({ input: { observedAt: '2026-11-08T00:00:00.000Z' } });
    expect(codes(context)).toContain('INVALID_DATA');
    expect(evaluateFundamental(context).status).toBe('UNAVAILABLE');
  });

  it('FND-01-B reports MISSING_DATA for absent metrics, observedAt or the whole envelope', () => {
    const noEps = fundamentalFixture();
    delete (noEps.fundamentalInput!.metrics as Record<string, unknown>).eps;
    expect(codes(noEps)).toContain('MISSING_DATA');
    const noObserved = fundamentalFixture();
    delete noObserved.fundamentalInput!.observedAt;
    expect(codes(noObserved)).toContain('MISSING_DATA');
    const noEnvelope = fundamentalFixture();
    delete noEnvelope.fundamentalInput;
    const dto = evaluateFundamental(noEnvelope as never);
    expect(dto.status).toBe('UNAVAILABLE');
    expect(dto.evidence.some(e => e.observedValue === 'MISSING_DATA')).toBe(true);
  });

  it('FND-01-B reports STALE_DATA when age exceeds maxObservationAgeSeconds', () => {
    const context = fundamentalFixture({ policy: { maxObservationAgeSeconds: 86_400 } });
    const dto = evaluateFundamental(context);
    expect(dto.status).toBe('UNAVAILABLE');
    expect(dto.evidence.some(e => e.observedValue === 'STALE_DATA')).toBe(true);
    expect(dto.limitations.some(l => l.includes('STALE_DATA'))).toBe(true);
  });

  it('FND-01-B age exactly at the supplied maximum is not stale', () => {
    const age = (Date.parse('2026-11-07T12:00:00Z') - Date.parse('2026-09-30T00:00:00Z')) / 1000;
    expect(codes(fundamentalFixture({ policy: { maxObservationAgeSeconds: age } }))).toEqual([]);
  });

  it.each([NaN, Infinity, -Infinity])('FND-01-C rejects non-finite metric %s as INVALID_DATA without propagating it', bad => {
    for (const name of ['eps', 'revenueGrowthYoY', 'debtToEquity', 'operatingMargin', 'currentRatio', 'quickRatio']) {
      const context = fundamentalFixture({ metrics: { [name]: bad } });
      const dto = evaluateFundamental(context);
      expect(dto.status, name).toBe('UNAVAILABLE');
      expect(dto.evidence.some(e => e.observedValue === 'INVALID_DATA'), name).toBe(true);
      const numbers = [dto.score, dto.confidence, dto.freshnessSeconds, ...dto.evidence.map(e => e.observedValue).filter(v => typeof v === 'number')];
      expect(numbers.every(Number.isFinite), name).toBe(true);
    }
  });

  it('FND-01-C rejects negative ratios but accepts 0.0 as a valid critical observation', () => {
    expect(codes(fundamentalFixture({ metrics: { currentRatio: -0.1 } }))).toContain('INVALID_DATA');
    expect(codes(fundamentalFixture({ metrics: { quickRatio: -1 } }))).toContain('INVALID_DATA');
    expect(codes(fundamentalFixture({ metrics: { debtToEquity: -1 } }))).toContain('INVALID_DATA');
    expect(codes(fundamentalFixture({ metrics: { currentRatio: 0, quickRatio: 0 } }))).toEqual([]);
  });

  it('rejects an incoherent policy instead of guessing', () => {
    expect(codes(fundamentalFixture({ policy: { vetoCurrentRatio: 2.0 } }))).toContain('INVALID_DATA');
    expect(codes(fundamentalFixture({ policy: { ccMaxDebtToEquity: 1.0 } }))).toContain('INVALID_DATA');
  });

  it('S-1 maxObservationAgeSeconds is mandatory and never defaulted for a complete evaluation', () => {
    for (const observedAt of ['2026-11-07T11:59:00.000Z', '2000-01-01T00:00:00.000Z']) {
      const context = fundamentalFixture({ input: { observedAt }, policy: { maxObservationAgeSeconds: undefined } });
      const dto = evaluateFundamental(context);
      expect(dto.status, observedAt).toBe('UNAVAILABLE');
      expect(dto.evidence).toContainEqual({
        metric: 'FND-01.maxObservationAgeSeconds',
        observedValue: 'NO_POLICY_SUPPLIED',
        thresholdValue: 'EXPLICIT_APPROVED_POLICY_REQUIRED',
        interpretation: 'No se suministró una política explícita aprobada para este umbral',
        outcome: 'UNAVAILABLE',
      });
      // No hidden default age was applied: the ancient snapshot is not reported as STALE_DATA.
      expect(dto.evidence.some(e => e.observedValue === 'STALE_DATA')).toBe(false);
    }
    expect(evaluateFundamental(fundamentalFixture()).status).toBe('PASS');
  });

  describe('S-6 insolvency-veto safeguard: 0 < veto <= min', () => {
    const strategies = ['CASH_SECURED_PUT', 'COVERED_CALL'] as const;
    const rejected = (dto: ReturnType<typeof evaluateFundamental>, path: string) => {
      expect(dto.status).toBe('UNAVAILABLE');
      expect(dto.score).toBe(0);
      expect(dto.signal).toBe('NONE');
      expect(dto.evidence).toContainEqual(expect.objectContaining({ metric: `FND-01.issue.${path}`, observedValue: 'INVALID_DATA' }));
    };

    it.each(strategies)('veto limits equal to zero are INVALID_DATA, never PASS (%s)', strategy => {
      for (const policy of [{ vetoCurrentRatio: 0 }, { vetoQuickRatio: 0 }, { vetoCurrentRatio: 0, vetoQuickRatio: 0 }]) {
        const context = fundamentalFixture({ strategy, policy });
        expect(codes(context)).toContain('INVALID_DATA');
        const dto = evaluateFundamental(context);
        rejected(dto, Object.keys(policy)[0] === 'vetoCurrentRatio' ? 'policy.vetoCurrentRatio' : 'policy.vetoQuickRatio');
      }
      // Even with min = 0 (which would otherwise be Zone 1 -> PASS) a zero veto is rejected.
      const zeroes = { vetoCurrentRatio: 0, vetoQuickRatio: 0, minCurrentRatio: 0, minQuickRatio: 0 };
      rejected(evaluateFundamental(fundamentalFixture({ strategy, policy: zeroes })), 'policy.vetoCurrentRatio');
      rejected(evaluateFundamental(fundamentalFixture({ strategy, policy: zeroes, metrics: { currentRatio: 0, quickRatio: 0 } })), 'policy.vetoQuickRatio');
    });

    it('a negative veto limit is INVALID_DATA', () => {
      rejected(evaluateFundamental(fundamentalFixture({ policy: { vetoCurrentRatio: -0.1 } })), 'policy.vetoCurrentRatio');
    });

    it('a partially invalid policy (one valid and one invalid boundary) is rejected as a whole', () => {
      rejected(evaluateFundamental(fundamentalFixture({ policy: { vetoCurrentRatio: 0.8, vetoQuickRatio: 0 } })), 'policy.vetoQuickRatio');
      rejected(evaluateFundamental(fundamentalFixture({ policy: { vetoCurrentRatio: 0, vetoQuickRatio: 0.5 } })), 'policy.vetoCurrentRatio');
      rejected(evaluateFundamental(fundamentalFixture({ policy: { vetoCurrentRatio: 0.8, vetoQuickRatio: 0.9 } })), 'policy.vetoQuickRatio');
      rejected(evaluateFundamental(fundamentalFixture({ policy: { vetoCurrentRatio: 1.1, vetoQuickRatio: 0.5 } })), 'policy.vetoCurrentRatio');
    });

    it('an invalid veto policy never applies the Covered Call liquidity exception', () => {
      // Zone 2 would pass through the operating-margin exception (score cap 0.70) with a valid policy.
      const zone2 = { currentRatio: 0.9, quickRatio: 0.6 };
      const valid = evaluateFundamental(fundamentalFixture({ strategy: 'COVERED_CALL', metrics: zone2 }));
      expect(valid).toMatchObject({ status: 'PASS', score: 0.7 });
      const dto = evaluateFundamental(fundamentalFixture({ strategy: 'COVERED_CALL', metrics: zone2, policy: { vetoCurrentRatio: 0 } }));
      rejected(dto, 'policy.vetoCurrentRatio');
      expect(dto.limitations.join(' ')).not.toContain('liquidez ajustada');
      expect(dto.evidence.some(e => e.metric === 'FND-04.liquidityZone')).toBe(false);
    });

    it('observed ratios equal to zero with a valid policy are Zone 3: FAIL, score 0, no signal', () => {
      for (const strategy of strategies) {
        const dto = evaluateFundamental(fundamentalFixture({ strategy, metrics: { currentRatio: 0, quickRatio: 0 } }));
        expect(dto).toMatchObject({ status: 'FAIL', score: 0, signal: 'NONE' });
      }
    });

    it('inclusive boundaries: veto == min is valid and an observed ratio equal to the veto is not Zone 3', () => {
      const policy = { vetoCurrentRatio: 1.0, vetoQuickRatio: 0.8 };
      expect(codes(fundamentalFixture({ policy }))).toEqual([]);
      const atBoundary = evaluateFundamental(fundamentalFixture({ policy, metrics: { currentRatio: 1.0, quickRatio: 0.8 } }));
      expect(atBoundary.status).toBe('PASS');
      const below = evaluateFundamental(fundamentalFixture({ policy, metrics: { currentRatio: 0.99, quickRatio: 0.8 } }));
      expect(below).toMatchObject({ status: 'FAIL', score: 0 });
      // The smallest positive veto is accepted.
      expect(codes(fundamentalFixture({ policy: { vetoCurrentRatio: Number.MIN_VALUE, vetoQuickRatio: Number.MIN_VALUE } }))).toEqual([]);
    });
  });
});
