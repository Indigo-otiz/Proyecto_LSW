import {z} from 'zod';
import type {StrategyComposition} from './positions.js';
export const ReadinessIssueSchema=z.strictObject({path:z.array(z.union([z.string(),z.number().int().nonnegative()])),code:z.enum(['MISSING_FIELD','CARDINALITY','WRONG_OPTION_TYPE','WRONG_SIDE','UNDERLYING_REQUIRED','UNDERLYING_NOT_APPLICABLE','SYMBOL_MISMATCH','CURRENCY_MISMATCH','EXPIRATION_MISMATCH','STRIKE_ORDER']),message:z.string()});
export type ReadinessIssue=z.infer<typeof ReadinessIssueSchema>;
export function singleLegIssues(x:StrategyComposition):ReadinessIssue[]{
if(!['LONG_CALL','LONG_PUT','SHORT_CALL','SHORT_PUT'].includes(x.kind))return [];
const issues:ReadinessIssue[]=[];
if(x.legs.length!==1)issues.push({path:['legs'],code:'CARDINALITY',message:'Single Leg requiere exactamente una leg'});
const leg=x.legs[0];
if(leg){const [side,type]=x.kind.split('_');
if(leg.side!==side)issues.push({path:['legs',0,'side'],code:'WRONG_SIDE',message:'Lado incompatible con patrón'});
if(leg.contract.optionType!==type)issues.push({path:['legs',0,'contract','optionType'],code:'WRONG_OPTION_TYPE',message:'Tipo incompatible con patrón'});
}
if(x.underlyingPosition.availability!=='UNAVAILABLE'||x.underlyingPosition.reason.code!=='NOT_APPLICABLE')issues.push({path:['underlyingPosition'],code:'UNDERLYING_NOT_APPLICABLE',message:'Subyacente no aplica a composición Single Leg'});
return issues;
}
