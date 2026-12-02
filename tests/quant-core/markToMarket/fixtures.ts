import { available, unavailable } from '@sixseven/contracts/common';
import type { PnlRequest, StrategyComposition, OptionLeg } from '@sixseven/contracts/strategies';
import { pricingReferences } from '../fixtures.js';
import { evaluateEuropeanMarkToMarketScenarios } from '@sixseven/quant-core';

// EMT D7: existing independent BSP constants; no production-derived oracle.
export const references = pricingReferences.filter(x => ['P-ATM', 'ATM con dividendos', 'Tasa negativa', 'Sigma cero, A>B', 'P-ONE-SECOND'].includes(x.id));
export const id = (n: number) => `10000000-0000-4000-8000-${String(n).padStart(12, '0')}`;
export function leg(type: 'CALL' | 'PUT' = 'CALL', side: 'LONG' | 'SHORT' = 'LONG', index = 1): OptionLeg {
  return { legId: id(10 + index), side, contractQuantity: 3, entryPremiumPerUnit: available(2), openedAt: unavailable('NOT_PROVIDED'),
    contract: { contractId: id(20 + index), underlyingSymbol: 'SPY', optionType: type, exerciseStyle: 'EUROPEAN', strike: 100,
      expirationAt: '2027-01-01T00:00:00Z', multiplier: 10, currency: 'USD' } };
}
export function makeRequest(kind: StrategyComposition['kind'] = 'LONG_CALL'): PnlRequest {
  const legs = kind === 'COLLAR' ? [leg('PUT', 'LONG', 1), leg('CALL', 'SHORT', 2)]
    : [leg(kind.includes('PUT') ? 'PUT' : 'CALL', kind.startsWith('SHORT') || kind === 'COVERED_CALL' || kind === 'CASH_SECURED_PUT' ? 'SHORT' : 'LONG')];
  if (kind === 'COLLAR') { legs[0].contract.strike = 90; legs[1].contract.strike = 110; }
  return { inputId: id(1), composition: { compositionId: id(2), kind, definitionVersion: '1.0.0', underlyingSymbol: 'SPY', currency: 'USD', legs,
    underlyingPosition: ['COVERED_CALL', 'PROTECTIVE_PUT', 'COLLAR'].includes(kind)
      ? available({ underlyingSymbol: 'SPY', side: 'LONG', quantity: .5, currency: 'USD', costBasisPerUnit: available(100), openedAt: unavailable('NOT_PROVIDED') })
      : unavailable('NOT_APPLICABLE') }, valuationAt: '2025-12-31T00:00:00Z', fees: { amount: 5, currency: 'USD' }, contractVersion: '1.0.0',
    scenarios: [{ scenarioId: id(40), scenarioAt: '2026-01-01T00:00:00Z', expirationAt: '2027-01-01T00:00:00Z', underlyingPrice: 100,
      valuationMode: 'MARK_TO_MARKET', assumptions: available({ volatilityAnnual: .2, riskFreeRateAnnual: .05, dividendYieldAnnual: 0, timeToExpiryYears: 1 }) }] };
}
export function expiry(request = makeRequest(), spot = 100) {
  request.scenarios[0].scenarioAt = request.scenarios[0].expirationAt;
  request.scenarios[0].underlyingPrice = spot;
  if (request.scenarios[0].assumptions.availability === 'AVAILABLE') request.scenarios[0].assumptions.value.timeToExpiryYears = 0;
  return request;
}
export function collar() {
  const request = expiry(makeRequest('COLLAR'));
  request.composition.legs[0].entryPremiumPerUnit = available(3);
  request.composition.legs[0].contractQuantity = 2;
  request.composition.legs[1].contractQuantity = 1;
  const underlying = request.composition.underlyingPosition;
  if (underlying.availability === 'AVAILABLE') { underlying.value.quantity = 3; underlying.value.costBasisPerUnit = available(80); }
  return request;
}
export const unitBand = (value: number) => 1e-10 + 1e-12 * Math.abs(value);
export const positionBand = (v: number, p: number, n: number, m: number, expected: number) =>
  n * m * unitBand(v) + 32 * Number.EPSILON * Math.max(1, Math.abs(v * n * m), Math.abs(p * n * m), Math.abs(expected));

export function changed(path: string, value: unknown, base = makeRequest()): unknown {
  const request = structuredClone(base);
  const parts = path.split('.');
  let target = request as unknown as Record<string, unknown>;
  for (const part of parts.slice(0, -1)) target = target[part] as Record<string, unknown>;
  target[parts.at(-1)!] = value;
  return request;
}
export function invalidCases() {
  const paths = ['scenarios.0.underlyingPrice', 'composition.legs.0.contract.strike', ...['volatilityAnnual', 'riskFreeRateAnnual', 'dividendYieldAnnual', 'timeToExpiryYears'].map(x => `scenarios.0.assumptions.value.${x}`), 'composition.legs.0.contractQuantity', 'composition.legs.0.contract.multiplier', 'composition.legs.0.entryPremiumPerUnit.value', 'fees.amount'];
  const cases: { name: string; input: unknown }[] = [];
  for (const path of paths) for (const value of [NaN, Infinity, -Infinity]) cases.push({ name: `${path}=${value}`, input: changed(path, value) });
  for (const value of [NaN, Infinity, -Infinity, undefined, -1]) cases.push({ name: `underlying cost=${value}`, input: changed('composition.underlyingPosition.value.costBasisPerUnit.value', value, makeRequest('COVERED_CALL')) });
  for (const path of ['composition.legs.0.contractQuantity', 'composition.legs.0.contract.multiplier'])
    for (const value of [0, -1, 1.5, Number.MAX_SAFE_INTEGER + 1, undefined]) cases.push({ name: `${path}=${value}`, input: changed(path, value) });
  for (const [path, value] of [
    ['inputId', 'bad'], ['fees', undefined], ['fees.currency', undefined], ['fees.currency', 'EUR'], ['fees.amount', -1],
    ['composition.currency', undefined], ['composition.legs.0.contract.currency', undefined], ['composition.legs.0.contract.currency', 'EUR'],
    ['composition.legs.0.entryPremiumPerUnit', unavailable('NOT_PROVIDED')], ['composition.legs.0.entryPremiumPerUnit.value', -1],
    ['composition.legs.0.signedEntryCost', 1], ['composition.legs.0.entryCashFlow', 1], ['composition.legs.0.marketPremium', available(5)],
    ['scenarios.0.assumptions.value.dividendYieldAnnual', undefined], ['scenarios.0.assumptions.value.dividendYieldAnnual', -.1],
    ['scenarios.0.assumptions.value.volatilityAnnual', -.1], ['scenarios.0.assumptions', unavailable('NOT_PROVIDED')],
    ['scenarios.0.underlyingPrice', 0], ['scenarios.0.underlyingPrice', -1], ['scenarios.0.scenarioId', 'bad'],
    ['scenarios.0.scenarioAt', '2026-01-01T00:00:00'], ['scenarios.0.scenarioAt', '2025-12-30T00:00:00Z'],
    ['scenarios.0.scenarioAt', '2028-01-01T00:00:00Z'], ['scenarios.0.expirationAt', '2028-01-01T00:00:00Z'],
    ['scenarios.0.assumptions.value.timeToExpiryYears', 2], ['scenarios.0.valuationMode', 'EXPIRY_PAYOFF'], ['scenarios', []],
    ['composition.legs', []], ['composition.reservedCash', available({ amount: 100, currency: 'USD' })],
    ['fees.reservedCash', 100], ['scenarios.0.carry', 1], ['extra', 'private'],
  ] as [string, unknown][]) cases.push({ name: path, input: changed(path, value) });
  const duplicate = makeRequest(); duplicate.scenarios.push(structuredClone(duplicate.scenarios[0])); cases.push({ name: 'duplicate scenario', input: duplicate });
  const duplicateLeg = makeRequest('COLLAR'); duplicateLeg.composition.legs[1].legId = duplicateLeg.composition.legs[0].legId; cases.push({ name: 'duplicate leg', input: duplicateLeg });
  for (const [path, value] of [['composition.underlyingPosition.value.quantity', 0], ['composition.underlyingPosition.value.quantity', -1], ['composition.underlyingPosition.value.side', 'SHORT'], ['composition.underlyingPosition.value.currency', 'EUR'], ['composition.underlyingPosition', unavailable('NOT_PROVIDED')]] as [string, unknown][])
    cases.push({ name: path, input: changed(path, value, makeRequest('COVERED_CALL')) });
  cases.push({ name: 'underlying only', input: changed('composition.legs', [], makeRequest('COVERED_CALL')) });
  cases.push({ name: 'expiry spot zero', input: changed('scenarios.0.underlyingPrice', 0, expiry()) });
  return cases;
}
export function resultsFor(request = makeRequest()) {
  const result = evaluateEuropeanMarkToMarketScenarios(request);
  if (!Array.isArray(result)) throw Error(JSON.stringify(result));
  return result;
}
export function payloadFor(request = makeRequest()) {
  const result = resultsFor(request)[0].result;
  if (result.availability !== 'AVAILABLE') throw Error('Expected detailed scenario');
  return result.value;
}
