import { available, unavailable } from '@sixseven/contracts/common';
import { UnderlyingComboRequestSchema, type UnderlyingComboRequest } from '@sixseven/contracts/strategies';
import { evaluateUnderlyingComboStrategy } from '@sixseven/quant-core';
import { id } from '../../fixtures.js';

export const expirationAt = '2027-01-01T00:00:00.000Z';
export const valuationAt = '2026-06-01T00:00:00.000Z';
export const mtmAt = '2026-07-01T00:00:00.000Z';

export interface LegSpec { type: 'CALL' | 'PUT'; side: 'LONG' | 'SHORT'; strike: number; premium: number; n?: number; multiplier?: number;
  style?: 'EUROPEAN' | 'AMERICAN'; expiry?: string }
export interface Spec { kind: UnderlyingComboRequest['composition']['kind']; underlying?: { quantity: number; cost: number };
  legs: LegSpec[]; fees?: number; reservedCash?: number; prices?: number[]; mtm?: { price: number; sigma?: number; rate?: number }[] }

const years = (at: string) => (Date.parse(expirationAt) - Date.parse(at)) / 1000 / (365 * 86400);
export function terminal(price: number, n: number) {
  return { scenarioId: id(40 + n), scenarioAt: expirationAt, expirationAt, underlyingPrice: price, valuationMode: 'EXPIRY_PAYOFF' as const,
    assumptions: unavailable('NOT_APPLICABLE') };
}
export function mtm(price: number, n: number, sigma = 0.2, rate = 0.05) {
  return { scenarioId: id(40 + n), scenarioAt: mtmAt, expirationAt, underlyingPrice: price, valuationMode: 'MARK_TO_MARKET' as const,
    assumptions: available({ volatilityAnnual: sigma, riskFreeRateAnnual: rate, dividendYieldAnnual: 0, timeToExpiryYears: years(mtmAt) }) };
}
/** Raw (unparsed) request so negative tests can break individual fields. */
export function rawRequest(spec: Spec): Record<string, any> {
  const legs = spec.legs.map((l, i) => ({ legId: id(10 + i), side: l.side, contractQuantity: l.n ?? 1, entryPremiumPerUnit: available(l.premium),
    openedAt: unavailable('NOT_PROVIDED'),
    contract: { contractId: id(20 + i), underlyingSymbol: 'SPY', optionType: l.type, exerciseStyle: l.style ?? 'EUROPEAN', strike: l.strike,
      expirationAt: l.expiry ?? expirationAt, multiplier: l.multiplier ?? 100, currency: 'USD' } }));
  const scenarios = [...(spec.prices ?? [100]).map((p, i) => terminal(p, i)), ...(spec.mtm ?? []).map((m, i) => mtm(m.price, 20 + i, m.sigma, m.rate))];
  return { inputId: id(1), valuationAt, contractVersion: '1.0.0', fees: { amount: spec.fees ?? 0, currency: 'USD' }, scenarios,
    composition: { compositionId: id(2), kind: spec.kind, definitionVersion: '1.0.0', underlyingSymbol: 'SPY', currency: 'USD', legs,
      underlyingPosition: spec.underlying ? available({ underlyingSymbol: 'SPY', side: 'LONG', quantity: spec.underlying.quantity, currency: 'USD',
        costBasisPerUnit: available(spec.underlying.cost), openedAt: unavailable('NOT_PROVIDED') }) : unavailable('NOT_APPLICABLE') },
    fundingContext: { reservedCash: spec.reservedCash === undefined ? unavailable('NOT_PROVIDED') : available({ amount: spec.reservedCash, currency: 'USD' }),
      eligibility: 'NOT_ASSESSED' } };
}
export const request = (spec: Spec): UnderlyingComboRequest => UnderlyingComboRequestSchema.parse(rawRequest(spec));

export function evaluate(spec: Spec | UnderlyingComboRequest) {
  const input = 'legs' in spec ? request(spec) : spec;
  const output = evaluateUnderlyingComboStrategy(input);
  if ('category' in output) throw new Error(JSON.stringify(output));
  if (output.result.availability !== 'AVAILABLE') throw new Error('Container unavailable');
  return output.result.value;
}
export const bound = (metric: { availability: string; value: unknown }) => metric.availability === 'AVAILABLE' ? metric.value : undefined;

// Literal references computed by hand from the economic definition (design D6), before the algorithm.
type Metric = { maxProfit: unknown; maxLoss: unknown; breakevens: unknown; net: unknown };
const finite = (value: number) => ({ kind: 'FINITE', value });
export const UNBOUNDED = { kind: 'UNBOUNDED' };
export const references: { name: string; spec: Spec; expected: Metric; warnings: string[] }[] = [
  { name: 'Covered Call', spec: { kind: 'COVERED_CALL', underlying: { quantity: 100, cost: 50 }, legs: [{ type: 'CALL', side: 'SHORT', strike: 55, premium: 2 }] },
    expected: { maxProfit: finite(700), maxLoss: finite(4800), breakevens: [48], net: 200 }, warnings: [] },
  { name: 'Cash-Secured Put', spec: { kind: 'CASH_SECURED_PUT', legs: [{ type: 'PUT', side: 'SHORT', strike: 50, premium: 3 }] },
    expected: { maxProfit: finite(300), maxLoss: finite(4700), breakevens: [47], net: 300 }, warnings: [] },
  { name: 'Protective Put', spec: { kind: 'PROTECTIVE_PUT', underlying: { quantity: 100, cost: 50 }, legs: [{ type: 'PUT', side: 'LONG', strike: 48, premium: 2 }] },
    expected: { maxProfit: UNBOUNDED, maxLoss: finite(400), breakevens: [52], net: -200 }, warnings: [] },
  { name: 'Collar', spec: { kind: 'COLLAR', underlying: { quantity: 100, cost: 50 },
      legs: [{ type: 'PUT', side: 'LONG', strike: 45, premium: 1 }, { type: 'CALL', side: 'SHORT', strike: 60, premium: 2 }] },
    expected: { maxProfit: finite(1100), maxLoss: finite(400), breakevens: [49], net: 100 }, warnings: [] },
  { name: 'Calls excedidos', spec: { kind: 'COVERED_CALL', underlying: { quantity: 100, cost: 50 }, legs: [{ type: 'CALL', side: 'SHORT', strike: 55, premium: 2, n: 2 }] },
    expected: { maxProfit: finite(900), maxLoss: UNBOUNDED, breakevens: [46, 64], net: 400 }, warnings: ['COVERAGE_EXCESS_SHORT_CALL'] },
  { name: 'Mejor caso negativo', spec: { kind: 'COVERED_CALL', underlying: { quantity: 100, cost: 60 }, legs: [{ type: 'CALL', side: 'SHORT', strike: 55, premium: 2 }] },
    expected: { maxProfit: 'NOT_APPLICABLE', maxLoss: finite(5800), breakevens: [], net: 200 }, warnings: [] },
  { name: 'Intervalo en cero', spec: { kind: 'PROTECTIVE_PUT', underlying: { quantity: 100, cost: 48 }, legs: [{ type: 'PUT', side: 'LONG', strike: 48, premium: 0 }] },
    expected: { maxProfit: UNBOUNDED, maxLoss: finite(0), breakevens: 'NOT_APPLICABLE', net: 0 }, warnings: [] },
];
