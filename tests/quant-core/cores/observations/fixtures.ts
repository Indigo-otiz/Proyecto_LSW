import { available, type Availability } from '@sixseven/contracts';
import { ACADEMIC_POLICY_C05 } from '../../../../projects/packages/quant-core/src/cores/policies/academicC05.js';
import { ccFixture, cspFixture, fixtureValue } from '../strategyPropia/fixtures.js';
import { fundamentalFixture } from '../fundamental/fixtures.js';

/** All observations here are synthetic TEST-ONLY; no provider or account fallback. */
export function technicalFixture(lows = [103, 100, 103, 104, 100, 104, 103]) {
  const bars = lows.map((low, i) => {
    const open = Date.parse('2026-10-26T14:00:00Z') + i * 3_600_000;
    return { candle: { timestamp: new Date(open).toISOString(), time: open / 1000,
      open: 105, close: 105, high: 110, low, volume: 10 },
    closedAt: new Date(open + 3_600_000).toISOString() };
  });
  const asOf = bars.at(-1)!.closedAt;
  return { symbol: 'TEST', strategy: 'CASH_SECURED_PUT' as const, timeframe: '1Hour', asOf,
    evaluatedAt: new Date(Date.parse(asOf) + 60_000).toISOString(),
    technicalInput: { inputId: 'TEST-ANALYSIS', currency: 'USD', strike: 99,
      policy: { id: 'TEST-C03', version: '1', pivotLeft: 1, pivotRight: 1,
        minTouchSeparationBars: 3, levelToleranceFraction: 0.01,
        maxHistoryAgeSeconds: 432000, maxQuoteAgeSeconds: 345600 },
      history: available({ seriesId: 'TEST-SERIES', symbol: 'TEST', timeframe: '1Hour',
        source: 'TEST-HISTORY', priceAdjustment: 'RAW', historicalRange: { from: bars[0]!.candle.timestamp, to: asOf }, bars }),
      quote: available({ symbol: 'TEST', source: 'TEST-QUOTE', spot: 105,
        observedAt: new Date(Date.parse(asOf) - 60_000).toISOString() }) } };
}
export function strategyFixture(cc = false) {
  const base = cc ? ccFixture() : cspFixture();
  const technical = technicalFixture();
  const metadata = { symbol: 'TEST', source: 'TEST-FIXTURE', observedAt: technical.asOf };
  return { ...base, timeframe: technical.timeframe, asOf: technical.asOf, evaluatedAt: technical.evaluatedAt,
    strategyInput: { ...base.strategyInput,
      policy: { ...base.strategyInput.policy, maxObservationAgeSeconds: 345600, cspMinAnnualizedReturn: 0.1 },
      market: available({ ...fixtureValue(base.strategyInput.market), ...metadata, spot: 105,
        strike: cc ? 110 : 99, expirationDate: '2026-11-25', marketPremiumPerUnit: 2 }),
      account: cc ? available({ ...metadata, availableShares: 100, averageCostPerShare: 104 })
        : available({ ...metadata, availableCash: 9900, willingToOwn: true }),
      technical: cc ? available({ ...metadata, trend: 'NEUTRAL' })
        : available({ ...metadata, majorSupport: 100, supportTestCount: 2 }),
      fundamental: available({ ...metadata, eligibleToOwn: true }) } };
}
export function fundamentalContext() {
  const t = technicalFixture();
  return fundamentalFixture({ context: { asOf: t.asOf, evaluatedAt: t.evaluatedAt, timeframe: t.timeframe },
    policy: { ...ACADEMIC_POLICY_C05.fundamental },
    input: { observedAt: '2026-10-26T20:59:00.000Z', publishedAt: '2026-10-25T12:00:00.000Z', periodEnd: '2026-09-30' } });
}
export function negativeObservation() {
  const t = technicalFixture();
  return { symbol: t.symbol, source: 'TEST-HISTORY+TEST-QUOTE', observedAt: fixtureValue(t.technicalInput.quote).observedAt,
    supportAssessment: 'NO_VALID_SUPPORT' as const,
    analysisRef: { id: 'TEST-NEGATIVE', symbol: t.symbol, timeframe: t.timeframe, asOf: t.asOf,
      policyId: 'TEST-C03', policyVersion: '1', lastClosedAt: t.asOf,
      quoteObservedAt: fixtureValue(t.technicalInput.quote).observedAt } };
}
export function value<T>(observation: Availability<T>): T {
  if (observation.availability !== 'AVAILABLE') throw Error(JSON.stringify(observation.reason));
  return observation.value;
}
export function freeze<T>(input: T): T {
  if (input && typeof input === 'object') {
    Object.values(input).forEach(freeze); Object.freeze(input);
  }
  return input;
}
