import { describe, expect, it } from 'vitest';
import { InstitutionalInputError, marketDateOf, validateInstitutionalInput } from '../../../../projects/packages/quant-core/src/cores/institucional/input.js';
import { evaluateInstitucional } from '../../../../projects/packages/quant-core/src/cores/institucional/evaluator.js';
import { institutionalFixture } from './fixtures.js';

const codes = (context: unknown) => validateInstitutionalInput(context).issues.map(issue => issue.code);
const hasEvidenceCode = (context: ReturnType<typeof institutionalFixture>, code: string) =>
  evaluateInstitucional(context).evidence.some(e => e.observedValue === code);

describe('C05 institutional input (INS-01)', () => {
  it('INS-01-A accepts a consistent single-expiration chain', () => {
    const result = validateInstitutionalInput(institutionalFixture());
    expect(result.issues).toEqual([]);
    expect(result.market?.strikes).toHaveLength(3);
    expect(result.market?.expirationDate).toBe('2026-12-18');
    expect(evaluateInstitucional(institutionalFixture()).status).toBe('PASS');
  });

  it.each([
    ['empty list', []],
    ['one strike', [{ strike: 100, callOi: 1, putOi: 1 }]],
    ['two strikes', [{ strike: 90, callOi: 1, putOi: 1 }, { strike: 100, callOi: 1, putOi: 1 }]],
  ])('INS-01-B %s is UNAVAILABLE with INVALID_OPTION_CHAIN', (_name, strikes) => {
    const context = institutionalFixture({ market: { strikes } });
    expect(codes(context)).toContain('INVALID_OPTION_CHAIN');
    const dto = evaluateInstitucional(context);
    expect(dto.status).toBe('UNAVAILABLE');
    expect(hasEvidenceCode(context, 'INVALID_OPTION_CHAIN')).toBe(true);
  });

  it('INS-01-B a missing or non-array strikes property is also INVALID_OPTION_CHAIN', () => {
    expect(codes(institutionalFixture({ market: { strikes: undefined } }))).toContain('INVALID_OPTION_CHAIN');
    expect(codes(institutionalFixture({ market: { strikes: 'abc' } }))).toContain('INVALID_OPTION_CHAIN');
  });

  it.each(['2026-02-30', '2026-13-01', '2026/12/18', '18-12-2026', '2026-12-18T00:00:00Z', ''])(
    'INS-01-C expiration %j is UNAVAILABLE with INVALID_DATA',
    expirationDate => {
      const context = institutionalFixture({ market: { expirationDate } });
      expect(codes(context)).toContain('INVALID_DATA');
      expect(evaluateInstitucional(context).status).toBe('UNAVAILABLE');
      expect(hasEvidenceCode(context, 'INVALID_DATA')).toBe(true);
    },
  );

  it('INS-01 a missing expiration is MISSING_DATA', () => {
    expect(codes(institutionalFixture({ market: { expirationDate: undefined } }))).toContain('MISSING_DATA');
  });

  it('INS-01 rejects negative, fractional or non-finite Open Interest, volume and prices', () => {
    const bad = (market: Record<string, unknown>) => codes(institutionalFixture({ market }));
    expect(bad({ strikes: [{ strike: 90, callOi: -1, putOi: 1 }, { strike: 100, callOi: 1, putOi: 1 }, { strike: 110, callOi: 1, putOi: 1 }] })).toContain('INVALID_DATA');
    expect(bad({ strikes: [{ strike: 90, callOi: 1.5, putOi: 1 }, { strike: 100, callOi: 1, putOi: 1 }, { strike: 110, callOi: 1, putOi: 1 }] })).toContain('INVALID_DATA');
    expect(bad({ spotPrice: 0 })).toContain('INVALID_DATA');
    expect(bad({ spotPrice: NaN })).toContain('INVALID_DATA');
    expect(bad({ selectedStrike: Infinity })).toContain('INVALID_DATA');
    expect(bad({ putVolume: -5, currentTotalVolume: 9995 })).toContain('INVALID_DATA');
    expect(bad({ avgDailyVolume20D: 0 })).toContain('INVALID_DATA');
  });

  it('INS-01 requires strictly ascending unique strikes and a coherent total volume', () => {
    const unsorted = [{ strike: 100, callOi: 1, putOi: 1 }, { strike: 90, callOi: 1, putOi: 1 }, { strike: 110, callOi: 1, putOi: 1 }];
    expect(codes(institutionalFixture({ market: { strikes: unsorted } }))).toContain('INVALID_DATA');
    const duplicated = [{ strike: 90, callOi: 1, putOi: 1 }, { strike: 90, callOi: 1, putOi: 1 }, { strike: 110, callOi: 1, putOi: 1 }];
    expect(codes(institutionalFixture({ market: { strikes: duplicated } }))).toContain('INVALID_DATA');
    expect(codes(institutionalFixture({ market: { currentTotalVolume: 1 } }))).toContain('INVALID_DATA');
  });

  it.each([
    ['missing asOf', { asOf: undefined }],
    ['missing evaluatedAt', { evaluatedAt: undefined }],
    ['unparseable evaluatedAt', { evaluatedAt: 'luego' }],
    ['empty symbol', { symbol: '' }],
    ['invalid strategy', { strategy: 'COLLAR' }],
  ])('INS-01 throws InstitutionalInputError without inventing dates: %s', (_name, override) => {
    expect(() => evaluateInstitucional({ ...institutionalFixture(), ...override } as never)).toThrow(InstitutionalInputError);
  });

  it('INS-01 never reads the system clock', () => {
    const realNow = Date.now;
    Date.now = () => { throw new Error('system clock must not be used'); };
    try {
      expect(evaluateInstitucional(institutionalFixture()).freshnessSeconds).toBe(60);
    } finally {
      Date.now = realNow;
    }
  });

  it('INS-01 asOf after evaluatedAt and observedAt after asOf are UNAVAILABLE/INVALID_DATA', () => {
    const reversed = institutionalFixture({ context: { evaluatedAt: '2026-11-07T11:00:00.000Z' } });
    expect(evaluateInstitucional(reversed)).toMatchObject({ status: 'UNAVAILABLE', freshnessSeconds: 0 });
    const future = institutionalFixture({ input: { observedAt: '2026-11-07T12:00:01.000Z' } });
    expect(codes(future)).toContain('INVALID_DATA');
  });

  it('INS-01 a stale snapshot is UNAVAILABLE with STALE_DATA; the exact limit is fresh', () => {
    expect(codes(institutionalFixture({ policy: { maxObservationAgeSeconds: 3599 } }))).toContain('STALE_DATA');
    expect(codes(institutionalFixture({ policy: { maxObservationAgeSeconds: 3600 } }))).toEqual([]);
  });

  it('INS-01 without an approved policy the result is UNAVAILABLE with explicit evidence', () => {
    const dto = evaluateInstitucional(institutionalFixture({ policy: null }));
    expect(dto.status).toBe('UNAVAILABLE');
    expect(dto.evidence.some(e => e.thresholdValue === 'EXPLICIT_APPROVED_POLICY_REQUIRED' && e.observedValue === 'NO_POLICY_SUPPLIED')).toBe(true);
  });

  describe('INS-01 aggregate Open Interest/volume versus the listed strikes (VERIFY correction)', () => {
    // Strikes may be a subset of the expiration (aggregate >= sum) but never exceed the aggregate.
    const chain = (c95: number) => [
      { strike: 95, callOi: c95, putOi: 0 },
      { strike: 105, callOi: 0, putOi: 5000 },
      { strike: 115, callOi: 0, putOi: 5000 },
    ];
    const cc = (market: Record<string, unknown>) =>
      institutionalFixture({ strategy: 'COVERED_CALL', market: { spotPrice: 90, selectedStrike: 98, putOpenInterest: 10000, ...market } });

    it('INS-05-D end to end: aggregate 10000 above the listed sum keeps a 30% barrier and passes', () => {
      const dto = evaluateInstitucional(cc({ callOpenInterest: 10000, strikes: chain(3000) }));
      expect(dto.status).toBe('PASS');
      expect(dto.evidence.find(e => e.metric === 'INS-05.callOiBarrierConcentration')?.observedValue).toBe(0.3);
    });
    it('INS-05-E end to end: a 10% barrier fails', () => {
      expect(evaluateInstitucional(cc({ callOpenInterest: 10000, strikes: chain(1000) })).status).toBe('FAIL');
    });
    it.each([
      ['callOpenInterest', { callOpenInterest: 100, strikes: chain(1000) }],
      ['putOpenInterest', { callOpenInterest: 10000, putOpenInterest: 9999, strikes: chain(1000) }],
    ])('an aggregate %s below the sum of the strikes is INVALID_DATA, never a false barrier', (name, market) => {
      const context = cc(market);
      expect(validateInstitutionalInput(context).issues.map(issue => issue.path)).toContain(`market.${name}`);
      expect(evaluateInstitucional(context).status).toBe('UNAVAILABLE');
    });
    it('an aggregate equal to the sum of the strikes is accepted', () => {
      expect(codes(cc({ callOpenInterest: 1000, strikes: chain(1000) }))).toEqual([]);
    });
    it('per-strike volumes above the aggregate volume are INVALID_DATA', () => {
      const strikes = [
        { strike: 90, callOi: 1, putOi: 1, callVolume: 6000, putVolume: 0 },
        { strike: 100, callOi: 1, putOi: 1, callVolume: 6000, putVolume: 0 },
        { strike: 110, callOi: 1, putOi: 1 },
      ];
      expect(codes(institutionalFixture({ market: { strikes } }))).toContain('INVALID_DATA');
    });
  });

  it('INS-01 a missing envelope is UNAVAILABLE/MISSING_DATA, not a throw', () => {
    const context = institutionalFixture();
    delete context.institutionalInput;
    expect(evaluateInstitucional(context as never).status).toBe('UNAVAILABLE');
  });

  it('S-1 maxObservationAgeSeconds is mandatory and never defaulted for a complete evaluation', () => {
    for (const observedAt of ['2026-11-07T11:59:00.000Z', '2000-01-01T00:00:00.000Z']) {
      const context = institutionalFixture({ input: { observedAt }, policy: { maxObservationAgeSeconds: undefined } });
      const dto = evaluateInstitucional(context);
      expect(dto.status, observedAt).toBe('UNAVAILABLE');
      expect(dto.evidence).toContainEqual({
        metric: 'INS-01.maxObservationAgeSeconds',
        observedValue: 'NO_POLICY_SUPPLIED',
        thresholdValue: 'EXPLICIT_APPROVED_POLICY_REQUIRED',
        interpretation: 'No se suministró una política explícita aprobada para este umbral',
        outcome: 'UNAVAILABLE',
      });
      expect(dto.evidence.some(e => e.observedValue === 'STALE_DATA')).toBe(false);
    }
  });

  describe('S-3 expiration versus the market date of asOf (America/New_York)', () => {
    const withAsOf = (asOf: string, expirationDate: string) =>
      institutionalFixture({ context: { asOf, evaluatedAt: asOf }, input: { observedAt: asOf, contractVolume: undefined }, market: { expirationDate } });
    const expired = (asOf: string, expirationDate: string) =>
      validateInstitutionalInput(withAsOf(asOf, expirationDate)).issues.some(
        issue => issue.path === 'market.expirationDate' && issue.code === 'INVALID_DATA',
      );

    it('marketDateOf returns the New York calendar date and handles standard time and DST', () => {
      expect(marketDateOf('2026-11-07T12:00:00.000Z')).toBe('2026-11-07');
      expect(marketDateOf('2026-12-18T04:59:59.000Z')).toBe('2026-12-17'); // 23:59:59 EST
      expect(marketDateOf('2026-12-18T05:00:00.000Z')).toBe('2026-12-18'); // 00:00:00 EST
      expect(marketDateOf('2026-07-01T03:59:59.000Z')).toBe('2026-06-30'); // 23:59:59 EDT
      expect(marketDateOf('2026-07-01T04:00:00.000Z')).toBe('2026-07-01'); // 00:00:00 EDT
      expect(marketDateOf('2026-11-07T08:00:00-05:00')).toBe('2026-11-07'); // offsets are normalized
    });

    it('rejects an expired chain with UNAVAILABLE/INVALID_DATA and evidence', () => {
      const context = withAsOf('2026-11-07T12:00:00.000Z', '2020-01-01');
      expect(expired('2026-11-07T12:00:00.000Z', '2020-01-01')).toBe(true);
      const dto = evaluateInstitucional(context);
      expect(dto.status).toBe('UNAVAILABLE');
      expect(dto.evidence.some(e => e.metric === 'INS-01.issue.market.expirationDate' && e.observedValue === 'INVALID_DATA')).toBe(true);
      expect(dto.limitations.some(l => l.includes('before the market date of asOf'))).toBe(true);
    });

    it('allows the same market day and any later expiration', () => {
      expect(expired('2026-11-07T12:00:00.000Z', '2026-11-07')).toBe(false);
      expect(expired('2026-11-07T12:00:00.000Z', '2026-11-08')).toBe(false);
      // Sin línea base por contrato el core no puede ser PASS (INS-04); aquí solo importa que el vencimiento sea válido.
      expect(validateInstitutionalInput(withAsOf('2026-11-07T12:00:00.000Z', '2026-11-07')).issues).toEqual([]);
    });

    it('compares against the New York date, not the UTC date', () => {
      // 03:00Z on Dec 19 is 22:00 EST on Dec 18: an expiration of Dec 18 is still the same market day.
      expect(expired('2026-12-19T03:00:00.000Z', '2026-12-18')).toBe(false);
      expect(expired('2026-12-19T03:00:00.000Z', '2026-12-17')).toBe(true);
      // 04:59:59Z on Dec 18 is still Dec 17 in New York; 05:00:00Z is Dec 18.
      expect(expired('2026-12-18T04:59:59.000Z', '2026-12-17')).toBe(false);
      expect(expired('2026-12-18T05:00:00.000Z', '2026-12-17')).toBe(true);
      // Daylight saving time boundary.
      expect(expired('2026-07-01T03:59:59.000Z', '2026-06-30')).toBe(false);
      expect(expired('2026-07-01T04:00:00.000Z', '2026-06-30')).toBe(true);
    });

    it('does not read the system clock', () => {
      const realNow = Date.now;
      Date.now = () => { throw new Error('system clock must not be used'); };
      try {
        expect(marketDateOf('2026-11-07T12:00:00.000Z')).toBe('2026-11-07');
        expect(expired('2026-11-07T12:00:00.000Z', '2026-11-06')).toBe(true);
      } finally {
        Date.now = realNow;
      }
    });
  });
});
