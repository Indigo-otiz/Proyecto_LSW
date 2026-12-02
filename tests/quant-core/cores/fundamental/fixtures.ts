import type { CoreStrategy } from '@sixseven/contracts';

/**
 * Synthetic test inputs only. Every threshold below is a TEST EXAMPLE taken
 * from the C05 design; none is an approved production default.
 */
export const TEST_POLICY = {
  id: 'FIXTURE-ONLY',
  approvalRef: 'TEST-ONLY-NOT-PRODUCTION',
  maxDebtToEquity: 2.0,
  minCurrentRatio: 1.0,
  minQuickRatio: 0.8,
  vetoCurrentRatio: 0.8,
  vetoQuickRatio: 0.5,
  ccMaxDebtToEquity: 3.0,
  ccMinOperatingMargin: 0.12,
  ccLiquidityMinOperatingMargin: 0.15,
  maxObservationAgeSeconds: 15_552_000,
};

export const HEALTHY_METRICS = {
  eps: 2.5,
  revenueGrowthYoY: 0.08,
  debtToEquity: 1.2,
  operatingMargin: 0.15,
  currentRatio: 1.5,
  quickRatio: 1.1,
  peRatio: 18,
};

type Overrides = {
  strategy?: CoreStrategy;
  metrics?: Record<string, unknown>;
  policy?: Record<string, unknown> | null;
  input?: Record<string, unknown>;
  context?: Record<string, unknown>;
};

/** Builds a fresh, mutable CoreEvaluationContext-shaped object per call. */
export function fundamentalFixture(overrides: Overrides = {}) {
  const input: Record<string, unknown> = {
    observedAt: '2026-09-30T00:00:00.000Z',
    source: 'FIXTURE',
    metrics: { ...HEALTHY_METRICS, ...overrides.metrics },
    ...(overrides.policy === null ? {} : { policy: { ...TEST_POLICY, ...overrides.policy } }),
    ...overrides.input,
  };
  return {
    symbol: 'TEST',
    strategy: overrides.strategy ?? 'CASH_SECURED_PUT',
    timeframe: '1D',
    asOf: '2026-11-07T12:00:00.000Z',
    evaluatedAt: '2026-11-07T12:01:00.000Z',
    fundamentalInput: input,
    ...overrides.context,
  } as { symbol: string; strategy: CoreStrategy; timeframe: string; asOf?: string; evaluatedAt?: string; fundamentalInput?: Record<string, unknown> };
}
