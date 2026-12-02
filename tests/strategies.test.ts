import {it,expect} from 'vitest';
import * as c from '@sixseven/contracts/common';
import * as s from '@sixseven/contracts/strategies';
it('V-4.8 reuses result context and availability and exposes no strategy engine',async()=>{
 expect(s.StrategyResultSchema.parse({context:context(),result:c.unavailable('NOT_IMPLEMENTED')}).result.value).toBe(null);
 expect(s.StrategyMetricsSchema.safeParse({maxProfit:c.available({kind:'UNBOUNDED'}),maxLoss:c.unavailable('NOT_IMPLEMENTED'),breakevens:c.unavailable('NOT_IMPLEMENTED'),netEntryPremiumCashFlow:c.unavailable('NOT_IMPLEMENTED'),exposures:c.unavailable('NOT_IMPLEMENTED')}).success).toBe(true);
 const fs=await import('node:fs');expect(fs.readFileSync('projects/packages/contracts/README.md','utf8')).toContain('STRUCTURAL_ONLY');
 const {inspectWorkspace}=await import('../scripts/check-architecture.mjs');expect(inspectWorkspace()).toEqual([]);
});
it('V-4.7 declares a typed P&L request with explicit entry costs and no calculator',()=>{
 const r=s.validateStructuralReadiness(readyDraft('LONG_CALL',[leg()]));
 if(r.status!=='STRUCTURALLY_READY')throw Error('fixture');
 const scenario={scenarioId:id(40),scenarioAt:'2027-01-01T00:00:00Z',expirationAt:'2027-01-01T00:00:00Z',underlyingPrice:130,valuationMode:'EXPIRY_PAYOFF',assumptions:c.unavailable('NOT_APPLICABLE')};
 const input={inputId:id(1),composition:r.composition,valuationAt:instant,fees:{amount:0,currency:'USD'},scenarios:[scenario],contractVersion:'1.0.0'};
 expect(s.PnlRequestSchema.safeParse(input).success).toBe(true);
 expect(s.PnlRequestSchema.safeParse({...input,composition:{...r.composition,legs:r.composition.legs.map(x=>({...x,entryPremiumPerUnit:c.unavailable('NOT_PROVIDED')}))}}).success).toBe(false);
 expect(s.PnlRequestSchema.safeParse({...input,fees:undefined}).success).toBe(false);
});
it('V-4.6 returns structural readiness without financial evaluation or inherited readiness',()=>{
const partial=readyDraft('COLLAR',[leg('PUT','LONG')],underlying());
expect(s.validateStructuralReadiness(partial).status).toBe('INCOMPLETE');
const complete=readyDraft('COLLAR',[leg('PUT','LONG'),leg('CALL','SHORT')],underlying(7));
const result=s.validateStructuralReadiness(complete);
expect(result).toMatchObject({status:'STRUCTURALLY_READY',scope:'STRUCTURAL_ONLY',eligibility:'NOT_ASSESSED',financialEvaluation:'NOT_IMPLEMENTED'});
expect(s.validateStructuralReadiness({...complete,revision:2,legs:[leg('PUT','LONG')]})).toMatchObject({status:'INCOMPLETE',draftRef:{revision:2}});
expect(s.validateStructuralReadiness(complete)).toEqual(result);
expect(complete).not.toHaveProperty('readiness');
const csp=readyDraft('CASH_SECURED_PUT',[leg('PUT','SHORT')]);
expect(s.validateStructuralReadiness({...csp,fundingContext:{reservedCash:c.available({amount:1,currency:'USD'}),eligibility:'NOT_ASSESSED'}}).status).toBe('STRUCTURALLY_READY');
});
it('V-4.5 validates F2 patterns without collateral or exact coverage policy',()=>{
const collar=s.StrategyCompositionShape.parse({compositionId:id(2),kind:'COLLAR',definitionVersion:'1.0.0',underlyingSymbol:'SPY',currency:'USD',legs:[leg('PUT','LONG',2,10),leg('CALL','SHORT',1,100)],underlyingPosition:c.available(underlying(7))});
expect(s.compositionIssues(collar)).toEqual([]);
const wrong={...collar,legs:collar.legs.map(l=>l.contract.optionType==='PUT'?{...l,contract:{...l.contract,strike:150}}:l)};
expect(s.compositionIssues(wrong).some(x=>x.code==='STRIKE_ORDER')).toBe(true);
const csp={...collar,kind:'CASH_SECURED_PUT' as const,legs:[s.OptionLegSchema.parse(leg('PUT','SHORT'))],underlyingPosition:c.unavailable('NOT_APPLICABLE')};
expect(s.compositionIssues(csp)).toEqual([]);
});
it('V-4.4 checks Single Leg structure while leaving funding outside composition',()=>{
for(const [kind,type,side] of [['LONG_CALL','CALL','LONG'],['LONG_PUT','PUT','LONG'],['SHORT_CALL','CALL','SHORT'],['SHORT_PUT','PUT','SHORT']] as const){
const composition=s.StrategyCompositionShape.parse({compositionId:id(2),kind,definitionVersion:'1.0.0',underlyingSymbol:'SPY',currency:'USD',legs:[leg(type,side)],underlyingPosition:c.unavailable('NOT_APPLICABLE')});
expect(s.singleLegIssues(composition)).toEqual([]);
expect(s.singleLegIssues({...composition,legs:[leg('CALL'),leg('PUT')]}).some(x=>x.code==='CARDINALITY')).toBe(true);
}
});
it('V-4.3 lists eight planned patterns without an evaluator',()=>{
 expect(s.STRATEGY_CATALOG).toHaveLength(8);expect(new Set(s.STRATEGY_CATALOG.map(x=>x.kind)).size).toBe(8);
 expect(s.STRATEGY_CATALOG.every(x=>x.status==='IMPLEMENTED'&&x.financialEvaluation==='IMPLEMENTED')).toBe(true);
});
it('V-4.2 allows incomplete editing but rejects malformed or duplicate legs',()=>{
 const a=leg('PUT','LONG'),b=leg('CALL','SHORT');
 for(const legs of [[],[a],[a,b],[{...a,entryPremiumPerUnit:c.available(3)},b],[b]]) expect(s.AnalysisDraftSchema.safeParse(draft({legs,intendedKind:c.available('COLLAR')})).success).toBe(true);
 expect(s.AnalysisDraftSchema.safeParse(draft({legs:[a,a]})).success).toBe(false);
 expect(s.AnalysisDraftSchema.safeParse(draft({legs:[{...a,side:'BUY'}]})).success).toBe(false);
 expect(s.AnalysisDraftSchema.safeParse(draft({readiness:'STRUCTURALLY_READY'})).success).toBe(false);
});
import {id,instant,leg,underlying,funding,draft,readyDraft,context} from './fixtures.js';
it('V-4.1 separates legs, underlying cost and financing without implied positions',()=>{
 expect(s.OptionLegSchema.parse(leg()).entryPremiumPerUnit.value).toBe(2);
 expect(s.UnderlyingPositionSchema.parse(underlying(.5)).quantity).toBe(.5);
 expect(s.FundingContextSchema.parse({...funding(),reservedCash:c.available({amount:1000,currency:'USD'})}).eligibility).toBe('NOT_ASSESSED');
 expect(s.StrategyCompositionShape.safeParse({compositionId:id(2),kind:'LONG_CALL',definitionVersion:'1.0.0',underlyingSymbol:'SPY',currency:'USD',legs:[leg()],underlyingPosition:c.unavailable('NOT_APPLICABLE'),reservedCash:1000}).success).toBe(false);
expect(s.OptionLegSchema.safeParse({...leg(),contractQuantity:Number.MAX_SAFE_INTEGER+1}).success).toBe(false);
});
it('V-4.5 accepts Protective Put without universal one-to-one coverage',()=>{
 const result=s.validateStructuralReadiness(readyDraft('PROTECTIVE_PUT',[leg('PUT','LONG',2,10)],underlying(7)));
 expect(result).toMatchObject({status:'STRUCTURALLY_READY',eligibility:'NOT_ASSESSED',financialEvaluation:'NOT_IMPLEMENTED'});
 if(result.status!=='STRUCTURALLY_READY')throw Error('fixture');
 expect(result.composition.legs[0]?.contractQuantity).toBe(2);
 expect(result.composition.underlyingPosition.value?.quantity).toBe(7);
});
it('V-4.5 rejects different Collar expirations only at structural readiness',()=>{
 const put=leg('PUT','LONG'),call=leg('CALL','SHORT');
 const editable=readyDraft('COLLAR',[put,{...call,contract:{...call.contract,expirationAt:'2027-02-01T00:00:00Z'}}],underlying(7));
 expect(s.AnalysisDraftSchema.safeParse(editable).success).toBe(true);
 const result=s.validateStructuralReadiness(editable);
 expect(result.status).toBe('INCOMPLETE');
 if(result.status!=='INCOMPLETE')throw Error('fixture');
 expect(result.issues.some(issue=>issue.code==='EXPIRATION_MISMATCH')).toBe(true);
});
