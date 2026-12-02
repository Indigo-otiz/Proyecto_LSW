import { it, expect } from 'vitest';
import * as strategies from '@sixseven/contracts/strategies';
import { available, unavailable } from '@sixseven/contracts/common';
import { id, instant, leg } from './fixtures.js';

function makeValidSingleLegRequest(kind: 'LONG_CALL' | 'SHORT_CALL' | 'LONG_PUT' | 'SHORT_PUT' = 'LONG_CALL') {
  const [side, type] = kind.split('_') as ['LONG' | 'SHORT', 'CALL' | 'PUT'];
  const testLeg = leg(type, side);
  testLeg.contract.expirationAt = '2027-01-01T00:00:00Z';
  testLeg.entryPremiumPerUnit = available(5);

  const composition = strategies.StrategyCompositionShape.parse({
    compositionId: id(10),
    kind,
    definitionVersion: '1.0.0',
    underlyingSymbol: 'SPY',
    currency: 'USD',
    legs: [testLeg],
    underlyingPosition: unavailable('NOT_APPLICABLE'),
  });

  const scenario1 = {
    scenarioId: id(20),
    scenarioAt: '2027-01-01T00:00:00Z',
    expirationAt: '2027-01-01T00:00:00Z',
    underlyingPrice: 105,
    valuationMode: 'EXPIRY_PAYOFF' as const,
    assumptions: unavailable('NOT_APPLICABLE'),
  };

  return {
    inputId: id(1),
    composition,
    valuationAt: '2026-01-01T00:00:00Z',
    fees: { amount: 0, currency: 'USD' },
    scenarios: [scenario1],
    contractVersion: '1.0.0' as const,
  };
}

it('SLS-01: exports SingleLegRequestSchema in strategies', () => {
  expect(typeof (strategies as Record<string, unknown>).SingleLegRequestSchema).toBe('object');
});

it.each(['LONG_CALL', 'SHORT_CALL', 'LONG_PUT', 'SHORT_PUT'] as const)(
  'SLS-02: accepts valid single leg pattern for %s',
  (kind) => {
    const req = makeValidSingleLegRequest(kind);
    const result = strategies.SingleLegRequestSchema.safeParse(req);
    expect(result.success).toBe(true);
  }
);

it('SLS-02: rejects F2 kind in SingleLegRequestSchema', () => {
  const req = makeValidSingleLegRequest('LONG_CALL');
  (req.composition as any).kind = 'COVERED_CALL';
  expect(strategies.SingleLegRequestSchema.safeParse(req).success).toBe(false);
});

it('SLS-02: rejects invalid cardinality (0 legs or 2 legs)', () => {
  const req0 = makeValidSingleLegRequest('LONG_CALL');
  req0.composition.legs = [];
  expect(strategies.SingleLegRequestSchema.safeParse(req0).success).toBe(false);

  const req2 = makeValidSingleLegRequest('LONG_CALL');
  req2.composition.legs = [req2.composition.legs[0], req2.composition.legs[0]];
  expect(strategies.SingleLegRequestSchema.safeParse(req2).success).toBe(false);
});

it('SLS-02: rejects underlying position when available', () => {
  const req = makeValidSingleLegRequest('LONG_CALL');
  (req.composition as any).underlyingPosition = available({
    side: 'LONG',
    quantity: 100,
    costBasisPerUnit: available(50),
  });
  expect(strategies.SingleLegRequestSchema.safeParse(req).success).toBe(false);
});

it('SLS-03: rejects wrong option type or wrong side for the kind', () => {
  const reqWrongType = makeValidSingleLegRequest('LONG_CALL');
  reqWrongType.composition.legs[0].contract.optionType = 'PUT';
  expect(strategies.SingleLegRequestSchema.safeParse(reqWrongType).success).toBe(false);

  const reqWrongSide = makeValidSingleLegRequest('LONG_CALL');
  reqWrongSide.composition.legs[0].side = 'SHORT';
  expect(strategies.SingleLegRequestSchema.safeParse(reqWrongSide).success).toBe(false);
});

it('SLS-03: rejects valuationAt following expirationAt', () => {
  const req = makeValidSingleLegRequest('LONG_CALL');
  req.valuationAt = '2027-02-01T00:00:00Z';
  expect(strategies.SingleLegRequestSchema.safeParse(req).success).toBe(false);
});

it('SLS-03: rejects duplicate scenarioId', () => {
  const req = makeValidSingleLegRequest('LONG_CALL');
  req.scenarios.push({ ...req.scenarios[0] });
  expect(strategies.SingleLegRequestSchema.safeParse(req).success).toBe(false);
});

it('SLS-03: rejects fee currency mismatch', () => {
  const req = makeValidSingleLegRequest('LONG_CALL');
  req.fees.currency = 'EUR';
  expect(strategies.SingleLegRequestSchema.safeParse(req).success).toBe(false);
});

it('SLS-03/06: accepts mixed scenarios (EXPIRY_PAYOFF and MARK_TO_MARKET)', () => {
  const req = makeValidSingleLegRequest('LONG_CALL');
  const scenarioAt = '2026-06-01T00:00:00Z';
  const expirationAt = '2027-01-01T00:00:00Z';
  const timeToExpiryYears = (Date.parse(expirationAt) - Date.parse(scenarioAt)) / 1000 / 31536000;
  const mtmScenario = {
    scenarioId: id(21),
    scenarioAt,
    expirationAt,
    underlyingPrice: 110,
    valuationMode: 'MARK_TO_MARKET' as const,
    assumptions: available({
      volatilityAnnual: 0.2,
      riskFreeRateAnnual: 0.05,
      dividendYieldAnnual: 0.01,
      timeToExpiryYears,
    }),
  };
  req.scenarios.push(mtmScenario);
  expect(strategies.SingleLegRequestSchema.safeParse(req).success).toBe(true);
});

it('SLS-11: admits fundingContext optionally and retains it', () => {
  const req = makeValidSingleLegRequest('LONG_CALL');
  (req as any).fundingContext = {
    reservedCash: available({ amount: 1000, currency: 'USD' }),
    eligibility: 'NOT_ASSESSED',
  };
  const parsed = strategies.SingleLegRequestSchema.parse(req);
  expect(parsed.fundingContext?.reservedCash.availability).toBe('AVAILABLE');
});
