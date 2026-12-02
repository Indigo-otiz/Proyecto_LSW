import { available, unavailable } from '@sixseven/contracts/common';
import { ExpiryPayoffRequestSchema, type ExpiryPayoffRequest } from '@sixseven/contracts/strategies';
import { evaluateExpiryPayoffScenarios } from '@sixseven/quant-core';
import type { ExpiryScenarioPayload } from '@sixseven/contracts/quant';
import { id } from '../../fixtures.js';

export const expirationAt = '2027-01-01T00:00:00.000Z';
type Kind = ExpiryPayoffRequest['composition']['kind'];
export function request(kind: Kind = 'LONG_CALL', prices = [120], quantity = 2, multiplier = 10, premium = 3): ExpiryPayoffRequest {
  const isPut = kind.endsWith('PUT'), isShort = kind.startsWith('SHORT') || kind === 'CASH_SECURED_PUT';
  return ExpiryPayoffRequestSchema.parse({ inputId: id(1), valuationAt: '2026-01-01T00:00:00Z', contractVersion: '1.0.0',
    composition: { compositionId: id(2), kind, definitionVersion: '1.0.0', underlyingSymbol: 'SPY', currency: 'USD',
      legs: [{ legId: id(10), contract: { contractId: id(20), underlyingSymbol: 'SPY', optionType: isPut ? 'PUT' : 'CALL',
        exerciseStyle: 'EUROPEAN', strike: 100, expirationAt, multiplier, currency: 'USD' },
        side: isShort ? 'SHORT' : 'LONG', contractQuantity: quantity, entryPremiumPerUnit: available(premium), openedAt: unavailable('NOT_PROVIDED') }],
      underlyingPosition: unavailable('NOT_APPLICABLE') }, fees: { amount: 0, currency: 'USD' },
    scenarios: prices.map((underlyingPrice, i) => ({ scenarioId: id(40 + i), scenarioAt: expirationAt, expirationAt,
      underlyingPrice, valuationMode: 'EXPIRY_PAYOFF', assumptions: unavailable('NOT_APPLICABLE') })) });
}
export function collar(prices = [80, 100, 120]): ExpiryPayoffRequest {
  const input = request('LONG_PUT', prices, 1, 10, 2);
  const put = input.composition.legs[0]!;
  put.contract.strike = 90;
  const call = structuredClone(put);
  call.legId = id(11); call.contract.contractId = id(21); call.contract.optionType = 'CALL';
  call.contract.strike = 110; call.side = 'SHORT'; call.entryPremiumPerUnit = available(3);
  return ExpiryPayoffRequestSchema.parse({ ...input, composition: { ...input.composition, kind: 'COLLAR', legs: [put, call],
    underlyingPosition: available({ underlyingSymbol: 'SPY', side: 'LONG', quantity: 10, currency: 'USD',
      costBasisPerUnit: available(100), openedAt: unavailable('NOT_PROVIDED') }) }, fees: { amount: 5, currency: 'USD' } });
}
export function results(input: unknown): ExpiryScenarioPayload[] {
  const output = evaluateExpiryPayoffScenarios(input as ExpiryPayoffRequest);
  if (!Array.isArray(output)) throw new Error(JSON.stringify(output));
  return output.map(x => { if (x.result.availability !== 'AVAILABLE') throw new Error('Container unavailable'); return x.result.value; });
}
export function value(metric: { availability: string; value: unknown }): number {
  if (metric.availability !== 'AVAILABLE' || typeof metric.value !== 'number') throw new Error('Expected available number');
  return metric.value;
}

// Literal financial references, calculated by hand before implementation (design D7).
export const optionReferences = [
  ['LONG_CALL', 0, 0, 0, -60, 60, -60], ['LONG_CALL', 80, 0, 0, -60, 60, -60],
  ['LONG_CALL', 100, 0, 0, -60, 60, -60], ['LONG_CALL', 120, 20, 400, -60, 60, 340],
  ['SHORT_CALL', 0, 0, 0, 60, -60, 60], ['SHORT_CALL', 80, 0, 0, 60, -60, 60],
  ['SHORT_CALL', 100, 0, 0, 60, -60, 60], ['SHORT_CALL', 120, 20, -400, 60, -60, -340],
  ['LONG_PUT', 0, 100, 2000, -60, 60, 1940], ['LONG_PUT', 80, 20, 400, -60, 60, 340],
  ['LONG_PUT', 100, 0, 0, -60, 60, -60], ['LONG_PUT', 120, 0, 0, -60, 60, -60],
  ['SHORT_PUT', 0, 100, -2000, 60, -60, -1940], ['SHORT_PUT', 80, 20, -400, 60, -60, -340],
  ['SHORT_PUT', 100, 0, 0, 60, -60, 60], ['SHORT_PUT', 120, 0, 0, 60, -60, 60],
] as const;
export const collarReferences = [
  [80, 110, -200, -90, -95, 900], [100, 10, 0, 10, 5, 1000], [120, -90, 200, 110, 105, 1100],
] as const;
type Mutation = (input: ExpiryPayoffRequest) => unknown;
export const invalidCases: [string, Mutation][] = [
  ['empty composition', x => ({...x,composition:{...x.composition,legs:[]}})],
  ['underlying-only', () => {const x=collar();return {...x,composition:{...x.composition,legs:[]}};}],
  ['incomplete collar', () => {const x=collar();x.composition.legs.pop();return x;}],
  ['duplicate legs', x => ({...x,composition:{...x.composition,legs:[x.composition.legs[0],x.composition.legs[0]]}})],
  ['wrong option type', x => {x.composition.legs[0]!.contract.optionType='PUT';return x;}],
  ['wrong side', x => {x.composition.legs[0]!.side='SHORT';return x;}],
  ['negative strike', x => {x.composition.legs[0]!.contract.strike=-1;return x;}],
  ['zero strike', x => {x.composition.legs[0]!.contract.strike=0;return x;}],
  ['missing entry premium', x => {x.composition.legs[0]!.entryPremiumPerUnit=unavailable('NOT_PROVIDED');return x;}],
  ['signed entry premium', x => {x.composition.legs[0]!.entryPremiumPerUnit=available(-3);return x;}],
  ['independent leg cash flow', x => ({...x,composition:{...x.composition,legs:x.composition.legs.map(l=>({...l,entryCashFlow:60}))}})],
  ['independent leg signed cost', x => ({...x,composition:{...x.composition,legs:x.composition.legs.map(l=>({...l,signedEntryCost:-60}))}})],
  ['independent request cash flow', x => ({...x,entryCashFlow:60})],
  ['independent request signed cost', x => ({...x,signedEntryCost:-60})],
  ['fees omitted', x => ({...x,fees:undefined})],
  ['negative fees', x => {x.fees.amount=-1;return x;}],
  ['unsupported currency', x => ({...x,fees:{amount:0,currency:'EUR'}})],
  ['currency omitted', x => ({...x,composition:{...x.composition,currency:undefined}})],
  ['underlying symbol mismatch', x => {x.composition.legs[0]!.contract.underlyingSymbol='QQQ';return x;}],
  ['zero quantity', x => {x.composition.legs[0]!.contractQuantity=0;return x;}],
  ['negative quantity', x => {x.composition.legs[0]!.contractQuantity=-1;return x;}],
  ['fractional quantity', x => {x.composition.legs[0]!.contractQuantity=.5;return x;}],
  ['unsafe quantity', x => {x.composition.legs[0]!.contractQuantity=Number.MAX_SAFE_INTEGER+1;return x;}],
  ['missing multiplier', x => ({...x,composition:{...x.composition,legs:x.composition.legs.map(l=>({...l,contract:{...l.contract,multiplier:undefined}}))}})],
  ['fractional multiplier', x => {x.composition.legs[0]!.contract.multiplier=1.5;return x;}],
  ['unsafe multiplier', x => {x.composition.legs[0]!.contract.multiplier=Number.MAX_SAFE_INTEGER+1;return x;}],
  ['empty scenarios', x => ({...x,scenarios:[]})],
  ['duplicate scenarioId', x => ({...x,scenarios:[x.scenarios[0],x.scenarios[0]]})],
  ['negative terminal price', x => {x.scenarios[0]!.underlyingPrice=-1;return x;}],
  ['scenario before expiration', x => {x.scenarios[0]!.scenarioAt='2026-12-31T00:00:00Z';return x;}],
  ['valuation after expiration', x => {x.valuationAt='2028-01-01T00:00:00Z';return x;}],
  ['scenario expiration mismatch', x => {x.scenarios[0]!.expirationAt='2026-12-31T00:00:00Z';return x;}],
  ['multi-expiry legs', () => {const x=collar();x.composition.legs[1]!.contract.expirationAt='2027-01-02T00:00:00Z';return x;}],
  ['mark-to-market', x => {x.scenarios[0]!.valuationMode='MARK_TO_MARKET';return x;}],
  ['assumptions available', x => ({...x,scenarios:x.scenarios.map(s=>({...s,assumptions:available({volatilityAnnual:.2,riskFreeRateAnnual:0,dividendYieldAnnual:0,timeToExpiryYears:0})}))})],
  ['wrong absence reason', x => {x.scenarios[0]!.assumptions=unavailable('NOT_PROVIDED');return x;}],
  ['underlying SHORT', () => {const x=collar();if(x.composition.underlyingPosition.availability==='AVAILABLE')x.composition.underlyingPosition.value.side='SHORT';return x;}],
  ['missing underlying cost', () => {const x=collar();if(x.composition.underlyingPosition.availability==='AVAILABLE')x.composition.underlyingPosition.value.costBasisPerUnit=unavailable('NOT_PROVIDED');return x;}],
  ['mixed valid and invalid scenarios', x => ({...x,scenarios:[x.scenarios[0],{...x.scenarios[0],scenarioId:'invalid'}]})],
  ['nonfinite price', x => {x.scenarios[0]!.underlyingPrice=Infinity;return x;}],
  ['NaN price', x => {x.scenarios[0]!.underlyingPrice=NaN;return x;}],
  ['nonfinite premium', x => {x.composition.legs[0]!.entryPremiumPerUnit=available(Infinity);return x;}],
  ['nonfinite fees', x => {x.fees.amount=NaN;return x;}],
  ['nonfinite quantity', x => {x.composition.legs[0]!.contractQuantity=Infinity;return x;}],
  ['nonfinite underlying cost', () => {const x=collar();if(x.composition.underlyingPosition.availability==='AVAILABLE')x.composition.underlyingPosition.value.costBasisPerUnit=available(Infinity);return x;}],
];
