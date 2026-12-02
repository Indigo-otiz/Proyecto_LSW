import {z} from 'zod';
import {ContractVersionSchema} from '../common/index.js';
import {StrategyKindSchema} from './positions.js';
export const StrategyDescriptorSchema=z.strictObject({kind:StrategyKindSchema,phase:z.enum(['F1','F2']),version:ContractVersionSchema,status:z.enum(['PLANNED','IMPLEMENTED']),financialEvaluation:z.enum(['NOT_IMPLEMENTED','IMPLEMENTED']),pattern:z.string().min(1)}).superRefine((x,ctx)=>{
 if((x.status==='IMPLEMENTED')!==(x.financialEvaluation==='IMPLEMENTED'))ctx.addIssue({code:'custom',path:['financialEvaluation'],message:'status y financialEvaluation deben ser coherentes'});
});
export const STRATEGY_CATALOG=Object.freeze([
 {kind:'LONG_CALL',phase:'F1',pattern:'CALL LONG'}, {kind:'LONG_PUT',phase:'F1',pattern:'PUT LONG'},
 {kind:'SHORT_CALL',phase:'F1',pattern:'CALL SHORT'}, {kind:'SHORT_PUT',phase:'F1',pattern:'PUT SHORT'},
 {kind:'COVERED_CALL',phase:'F2',pattern:'UNDERLYING LONG + CALL SHORT'}, {kind:'CASH_SECURED_PUT',phase:'F2',pattern:'PUT SHORT; FUNDING SEPARATE'},
 {kind:'PROTECTIVE_PUT',phase:'F2',pattern:'UNDERLYING LONG + PUT LONG'}, {kind:'COLLAR',phase:'F2',pattern:'UNDERLYING LONG + PUT LONG + CALL SHORT'}
].map(x=>Object.freeze(StrategyDescriptorSchema.parse({...x,version:'1.0.0',status:'IMPLEMENTED',financialEvaluation:'IMPLEMENTED'}))));
