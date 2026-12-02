// Explicit synthetic snapshots for tests only; never substituted by the engine.
export function fixture(strategy: 'COVERED_CALL' | 'CASH_SECURED_PUT' = 'CASH_SECURED_PUT') {
  const optionType = strategy === 'COVERED_CALL' ? 'CALL' : 'PUT';
  const asOf = '2026-11-08T12:00:00.000Z';
  const expirationAt = '2026-12-08T12:00:00.000Z';
  const metadata = { symbol: 'AAPL', source: 'EXPLICIT_TEST_FIXTURE', observedAt: asOf };
  const contract = { ...metadata, contractId: 'AAPL-SELECTED', currency: 'USD', optionType, expirationAt };
  return {
    symbol: 'AAPL', strategy, timeframe: '1Day', asOf, evaluatedAt: '2026-11-08T12:00:01.000Z',
    monteCarloInput: {
      inputId: 'input-1', contractId: contract.contractId, currency: 'USD', optionType, expirationAt,
      contractQuantity: 1, contractMultiplier: 100, totalFees: 0, seed: 42,
      policy: { id: 'explicit-test-policy', approvalRef: 'test-only', minPoP: 0.7, maxObservationAgeSeconds: 60 },
      market: { availability: 'AVAILABLE' as const, reason: null,
        value: { ...contract, spot: 100, strike: 95, premiumPerUnit: 2 } },
      volatility: { availability: 'AVAILABLE' as const, reason: null, value: { ...contract, annualIV: 0.25 } },
      drift: { availability: 'AVAILABLE' as const, reason: null, value: { ...metadata, annualRate: 0.03 } },
    },
  };
}

export function setHorizon(input: ReturnType<typeof fixture>, days: number): void {
  const expirationAt = new Date(Date.parse(input.asOf) + days * 86_400_000).toISOString();
  input.monteCarloInput.expirationAt = expirationAt;
  input.monteCarloInput.market.value.expirationAt = expirationAt;
  input.monteCarloInput.volatility.value.expirationAt = expirationAt;
}

export function deepFreeze<T>(value: T): T {
  if (typeof value === 'object' && value !== null) {
    for (const child of Object.values(value)) deepFreeze(child);
    Object.freeze(value);
  }
  return value;
}
