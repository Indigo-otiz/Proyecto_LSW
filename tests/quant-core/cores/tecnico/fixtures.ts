import type { CoreEvaluationContext } from '@sixseven/contracts';
import type { ClosedBar } from '../../../../projects/packages/quant-core/src/cores/tecnico/input.js';

export function bars(lows = [103, 100, 103, 104, 100, 104, 103], highs?: number[]): ClosedBar[] {
  // Synthetic hourly sessions: open/close 105, high 110; each bar closes 30 min later.
  return lows.map((low, i) => {
    const open = Date.parse('2026-10-26T14:00:00Z') + i * 3_600_000;
    return {candle: {timestamp: new Date(open).toISOString(), time: open / 1000,
      open: 105, close: 105, high: highs?.[i] ?? 110, low, volume: 10},
    closedAt: new Date(open + 1_800_000).toISOString()};
  });
}
export function fixture(strategy: 'COVERED_CALL' | 'CASH_SECURED_PUT' = 'CASH_SECURED_PUT') {
  return {
    symbol: 'AAPL', strategy, timeframe: '1Hour', asOf: '2026-10-26T20:30:00.000Z',
    evaluatedAt: '2026-10-26T20:31:00.000Z',
    technicalInput: {
      inputId: 'synthetic-c03', currency: 'USD', contractRef: 'fixture-option', strike: 99,
      policy: {id: 'SYNTHETIC-NOT-PRODUCTIVE', version: 'test-1', pivotLeft: 1, pivotRight: 1,
        minTouchSeparationBars: 3, levelToleranceFraction: 0.01, ccMaxDistanceFraction: 0.05,
        maxHistoryAgeSeconds: 0, maxQuoteAgeSeconds: 0},
      history: {availability: 'AVAILABLE' as const, reason: null, value: {
        seriesId: 'fixture-series', source: 'FIXTURE', symbol: 'AAPL', timeframe: '1Hour', priceAdjustment: 'RAW',
        historicalRange: {from: '2026-10-26T14:00:00.000Z', to: '2026-10-26T20:30:00.000Z'}, bars: bars(),
      }},
      quote: {availability: 'AVAILABLE' as const, reason: null, value: {
        symbol: 'AAPL', source: 'FIXTURE', observedAt: '2026-10-26T20:30:00.000Z', spot: 105,
      }},
    },
  } satisfies CoreEvaluationContext;
}
export function deepFreeze<T>(value: T): T {
  if (value && typeof value === 'object') {
    Object.freeze(value);
    for (const child of Object.values(value)) deepFreeze(child);
  }
  return value;
}
