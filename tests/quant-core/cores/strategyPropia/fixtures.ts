import { available, type CoreEvaluationContext } from '@sixseven/contracts';

/** Synthetic test inputs only. These references do not approve a production policy. */
export function ccFixture() {
  const metadata = { symbol: 'TEST', source: 'FIXTURE', observedAt: '2026-11-07T12:00:00.000Z' };
  return {
    symbol: 'TEST', strategy: 'COVERED_CALL', timeframe: '1D',
    asOf: '2026-11-07T12:00:00.000Z', evaluatedAt: '2026-11-07T12:01:00.000Z',
    strategyInput: {
      inputId: 'fixture-cc-1', contractId: 'fixture-test-call', currency: 'USD',
      contractQuantity: 1, contractMultiplier: 100, totalFees: 1,
      policy: { id: 'FIXTURE-ONLY', approvalRef: 'TEST-ONLY-NOT-PRODUCTION', maxObservationAgeSeconds: 60 },
      market: available({ ...metadata, optionType: 'CALL', spot: 100, strike: 105,
        expirationDate: '2026-12-07', deltaUnitLong: 0.25, marketPremiumPerUnit: 2 }),
      account: available({ ...metadata, availableShares: 100, averageCostPerShare: 100 }),
      technical: available({ ...metadata, trend: 'NEUTRAL' }),
    },
  } satisfies CoreEvaluationContext;
}

export function cspFixture() {
  const cc = ccFixture();
  const metadata = { symbol: 'TEST', source: 'FIXTURE', observedAt: cc.asOf };
  return {
    ...cc, strategy: 'CASH_SECURED_PUT',
    strategyInput: {
      ...cc.strategyInput, inputId: 'fixture-csp-1', contractId: 'fixture-test-put',
      policy: { ...cc.strategyInput.policy, cspMinAnnualizedReturn: 0.1 },
      market: available({ ...metadata, optionType: 'PUT', spot: 100, strike: 95,
        expirationDate: '2026-12-07', deltaUnitLong: -0.25, marketPremiumPerUnit: 1.5 }),
      account: available({ ...metadata, availableCash: 9500, willingToOwn: true }),
      technical: available({ ...metadata, majorSupport: 97, supportTestCount: 2 }),
      fundamental: available({ ...metadata, eligibleToOwn: true }),
    },
  } satisfies CoreEvaluationContext;
}

/** Tests may safely change a known AVAILABLE fixture; production never assumes availability. */
export function fixtureValue<T>(envelope: ReturnType<typeof available<T>>): NonNullable<T> {
  if (envelope.availability !== 'AVAILABLE') throw new Error('Fixture must be AVAILABLE');
  return envelope.value;
}
