import { available, unavailable, type Availability, type DomainFailure } from '@sixseven/contracts/common';
import type { UnderlyingComboRequest, StrategyResult } from '@sixseven/contracts/strategies';
import { evaluateExpiryPayoffScenarios } from '../../expiry/evaluateExpiryPayoffScenarios.js';

export type StrategyMetrics = Extract<StrategyResult['result'], { availability: 'AVAILABLE' }>['value']['metrics'];
const pointId = (index: number) => `00000000-0000-4000-8000-${String(index + 1).padStart(12, '0')}`;
const norm = (value: number) => (value === 0 ? 0 : value);
const sign = (value: number) => Math.sign(value);

/** Asymptotic slope of the terminal net P&L as S -> infinity, from signed declared quantities only. */
function asymptoticSlope(request: UnderlyingComboRequest): number {
  const { underlyingPosition, legs } = request.composition;
  let slope = underlyingPosition.availability === 'AVAILABLE'
    ? (underlyingPosition.value.side === 'LONG' ? 1 : -1) * underlyingPosition.value.quantity : 0;
  for (const leg of legs) if (leg.contract.optionType === 'CALL')
    slope += (leg.side === 'LONG' ? 1 : -1) * (leg.contractQuantity * leg.contract.multiplier);
  return slope;
}

function breakevens(points: number[], values: number[], slope: number): Availability<number[]> {
  const roots: number[] = [];
  const last = points.length - 1;
  for (let i = 0; i <= last; i++) {
    const y = values[i] as number, p = points[i] as number;
    if (y === 0) {
      // A zero over a non-degenerate interval has no discrete breakeven list.
      if (i < last ? values[i + 1] === 0 : slope === 0) return unavailable('NOT_APPLICABLE');
      roots.push(p);
    }
    if (i < last) {
      const next = values[i + 1] as number;
      if (y !== 0 && next !== 0 && sign(y) !== sign(next)) {
        const root = p + ((-y) * ((points[i + 1] as number) - p)) / (next - y);
        if (!Number.isFinite(root)) return unavailable('INVALID_DATA');
        roots.push(root);
      }
    } else if (slope !== 0 && y !== 0 && sign(y) !== sign(slope)) {
      const root = p - y / slope;
      if (!Number.isFinite(root)) return unavailable('INVALID_DATA');
      roots.push(root);
    }
  }
  return available(roots.map(norm));
}

/**
 * Terminal metrics over the net P&L curve: the payoff engine is evaluated at the
 * curve breakpoints (S = 0 and each strike); only comparison and interpolation happen here.
 */
export function computeMetrics(request: UnderlyingComboRequest): StrategyMetrics | DomainFailure {
  const expiry = request.composition.legs[0]?.contract.expirationAt as string;
  const points = [...new Set([0, ...request.composition.legs.map(leg => leg.contract.strike)])].sort((a, b) => a - b);
  const results = evaluateExpiryPayoffScenarios({ inputId: request.inputId, composition: request.composition,
    valuationAt: request.valuationAt, fees: request.fees, contractVersion: request.contractVersion,
    scenarios: points.map((underlyingPrice, i) => ({ scenarioId: pointId(i), scenarioAt: expiry, expirationAt: expiry,
      underlyingPrice, valuationMode: 'EXPIRY_PAYOFF' as const, assumptions: unavailable('NOT_APPLICABLE') })) });
  if ('category' in results) return results;
  const payloads = results.map(r => (r.result.availability === 'AVAILABLE' ? r.result.value : undefined));
  if (payloads.some(p => !p)) return { category: 'INTERNAL', reasonCode: 'UNEXPECTED' };
  const engine = payloads as NonNullable<(typeof payloads)[number]>[];

  // Opening flows do not depend on the terminal price; the first point carries them.
  const flows = (engine[0] as (typeof engine)[number]).components.filter(c => c.kind === 'OPTION').map(c => c.entryCashFlow);
  let netEntry: StrategyMetrics['netEntryPremiumCashFlow'];
  if (flows.some(f => f.availability !== 'AVAILABLE')) netEntry = unavailable('DEPENDENCY_UNAVAILABLE');
  else {
    const total = flows.reduce((sum, f) => sum + (f.availability === 'AVAILABLE' ? f.value : 0), 0);
    netEntry = Number.isFinite(total) ? available(norm(total)) : unavailable('INVALID_DATA');
  }
  const blocked = (code: 'DEPENDENCY_UNAVAILABLE' | 'INVALID_DATA'): StrategyMetrics => ({ maxProfit: unavailable(code),
    maxLoss: unavailable(code), breakevens: unavailable(code), netEntryPremiumCashFlow: netEntry, exposures: unavailable('NOT_APPLICABLE') });

  const values: number[] = [];
  for (const payload of engine) {
    if (payload.netPnl.availability !== 'AVAILABLE') return blocked('DEPENDENCY_UNAVAILABLE');
    values.push(payload.netPnl.value);
  }
  const slope = asymptoticSlope(request);
  if (!Number.isFinite(slope)) return blocked('INVALID_DATA');

  const sup = Math.max(...values), inf = Math.min(...values);
  const maxProfit: StrategyMetrics['maxProfit'] = slope > 0 ? available({ kind: 'UNBOUNDED' as const })
    : sup >= 0 ? available({ kind: 'FINITE' as const, value: norm(sup) }) : unavailable('NOT_APPLICABLE');
  const maxLoss: StrategyMetrics['maxLoss'] = slope < 0 ? available({ kind: 'UNBOUNDED' as const })
    : inf <= 0 ? available({ kind: 'FINITE' as const, value: norm(-inf) }) : unavailable('NOT_APPLICABLE');
  return { maxProfit, maxLoss, breakevens: breakevens(points, values, slope), netEntryPremiumCashFlow: netEntry,
    exposures: unavailable('NOT_APPLICABLE') };
}
