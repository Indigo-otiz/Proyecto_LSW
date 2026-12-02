import type {StrategyComposition} from './positions.js';
import {singleLegIssues,type ReadinessIssue} from './singleLegStructure.js';
export function compositionIssues(x:StrategyComposition):ReadinessIssue[]{
const issues=singleLegIssues(x);
const kinds={COVERED_CALL:[['CALL','SHORT']],CASH_SECURED_PUT:[['PUT','SHORT']],PROTECTIVE_PUT:[['PUT','LONG']],COLLAR:[['PUT','LONG'],['CALL','SHORT']]} as const;
if(x.kind in kinds){const expected=kinds[x.kind as keyof typeof kinds];
if(x.legs.length!==expected.length)issues.push({path:['legs'],code:'CARDINALITY',message:'Cardinalidad incompatible con patrón'});
for(const [type,side] of expected)if(!x.legs.some(l=>l.contract.optionType===type&&l.side===side))issues.push({path:['legs'],code:'WRONG_OPTION_TYPE',message:'Falta leg del tipo/lado requerido'});
if(x.kind==='CASH_SECURED_PUT'){if(x.underlyingPosition.availability!=='UNAVAILABLE'||x.underlyingPosition.reason.code!=='NOT_APPLICABLE')issues.push({path:['underlyingPosition'],code:'UNDERLYING_NOT_APPLICABLE',message:'Cash-Secured Put no incorpora acciones'});}
else if(x.underlyingPosition.availability!=='AVAILABLE'||x.underlyingPosition.value.side!=='LONG')issues.push({path:['underlyingPosition'],code:'UNDERLYING_REQUIRED',message:'Patrón requiere subyacente LONG'});
if(x.kind==='COLLAR'){const put=x.legs.find(l=>l.contract.optionType==='PUT'),call=x.legs.find(l=>l.contract.optionType==='CALL');
if(put&&call){if(put.contract.expirationAt!==call.contract.expirationAt)issues.push({path:['legs'],code:'EXPIRATION_MISMATCH',message:'Collar requiere misma expiración'});
if(put.contract.strike>=call.contract.strike)issues.push({path:['legs'],code:'STRIKE_ORDER',message:'Strike put debe ser menor que call'});}}
}
x.legs.forEach((l,index)=>{if(l.contract.underlyingSymbol!==x.underlyingSymbol)issues.push({path:['legs',index,'contract','underlyingSymbol'],code:'SYMBOL_MISMATCH',message:'Subyacente incompatible'});
if(l.contract.currency!==x.currency)issues.push({path:['legs',index,'contract','currency'],code:'CURRENCY_MISMATCH',message:'Moneda incompatible'});});
if(x.underlyingPosition.availability==='AVAILABLE'){if(x.underlyingPosition.value.underlyingSymbol!==x.underlyingSymbol)issues.push({path:['underlyingPosition'],code:'SYMBOL_MISMATCH',message:'Subyacente incompatible'});if(x.underlyingPosition.value.currency!==x.currency)issues.push({path:['underlyingPosition'],code:'CURRENCY_MISMATCH',message:'Moneda incompatible'});}
return issues;
}
