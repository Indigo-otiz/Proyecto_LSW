import { expect, it } from 'vitest';
import { evaluateExpiryPayoffScenarios, QUANT_CORE_CAPABILITIES } from '@sixseven/quant-core';
import { ExpiryScenarioResultSchema } from '@sixseven/contracts/quant';
import { STRATEGY_CATALOG } from '@sixseven/contracts/strategies';
import { collar, collarReferences, request, results, value } from './fixtures.js';

it('EPS-03/09/11: independent 80/100/120 scenarios, IDs and literal gross/net', () => {
  const input = collar(); const payloads = results(input);
  expect(payloads).toHaveLength(3);
  payloads.forEach((p,i) => {
    const [,option,stock,gross,net,terminal] = collarReferences[i]!;
    expect(p.scenario).toEqual(input.scenarios[i]);
    expect(p.components.map(c => c.kind)).toEqual(['OPTION','OPTION','UNDERLYING']);
    expect(value(p.optionGrossPnl)).toBe(option); expect(value(p.underlyingGrossPnl)).toBe(stock);
    expect(value(p.grossPnl)).toBe(gross); expect(value(p.netPnl)).toBe(net);
    expect(value(p.aggregateTerminalValue)).toBe(terminal); expect(value(p.aggregateEntryCashFlow)).toBe(-990);
    expect(value(p.aggregateSignedEntryCost)).toBe(990); expect(p.fees.amount).toBe(5);
    if (p.summary.availability !== 'AVAILABLE') throw Error('summary');
    expect(p.summary.value).toMatchObject({total:net,optionPnl:option,underlyingPnl:stock,fees:5,basis:'ENTRY_COST',valuationMode:'EXPIRY_PAYOFF'});
    expect(p.summary.value.costBasis).toEqual({availability:'AVAILABLE',value:{amount:990,currency:'USD'},reason:null});
  });
});
it('EPS-11/16: public result schemas and complete provenance', () => {
  const input = request(); const out = evaluateExpiryPayoffScenarios(input);
  if (!Array.isArray(out)) throw Error('result');
  expect(ExpiryScenarioResultSchema.safeParse(out[0]).success).toBe(true);
  expect(out[0]!.context).toEqual({inputId:input.inputId,inputRef:{kind:'STRATEGY_COMPOSITION',id:input.composition.compositionId},
    instrument:{underlyingSymbol:'SPY'},valuationAt:input.valuationAt,currency:'USD',contractVersion:'1.0.0',
    calculationProvenance:{kind:'ALGORITHM',algorithmId:'EXPIRY_PAYOFF',algorithmVersion:'1.0.0'}});
  expect(QUANT_CORE_CAPABILITIES.pnl).toBe('NOT_IMPLEMENTED');
  expect(QUANT_CORE_CAPABILITIES.expiryPayoffScenarios).toBe('IMPLEMENTED');
  expect(STRATEGY_CATALOG.filter(x => x.phase === 'F1').every(x => x.status === 'IMPLEMENTED')).toBe(true);
});
it('EPS-09/12: fees zero, no underlying or fictitious component', () => {
  const p=results(request())[0]!;
  expect(p.components).toHaveLength(1); expect(value(p.underlyingGrossPnl)).toBe(0);
  expect(value(p.netPnl)).toBe(340); expect(value(p.grossPnl)).toBe(340);
});
it('EPS-09: composition fees exactly once, without scaling', () => {
  const input=request('LONG_CALL',[120],2,10,3);input.fees.amount=5;
  const p=results(input)[0]!;expect(value(p.components[0]!.grossPnl)).toBe(340);
  expect(value(p.grossPnl)).toBe(340);expect(value(p.netPnl)).toBe(335);
});
it('EPS-04: posterior scenario label adds no accrual', () => {
  const input=request();const base=results(input)[0]!;
  input.scenarios[0]!.scenarioAt='2028-01-01T00:00:00Z';
  const after=results(input)[0]!;expect(after.netPnl).toEqual(base.netPnl);expect(after.components).toEqual(base.components);
});
it('EPS-11: signed entry cost projects a short opening credit', () => {
  const p=results(request('SHORT_CALL'))[0]!;
  if(p.summary.availability!=='AVAILABLE')throw Error('summary');
  expect(p.summary.value.costBasis).toMatchObject({value:{amount:-60,currency:'USD'}});
});
