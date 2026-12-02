import {z} from 'zod';
import {UuidSchema,availabilitySchema} from '../common/index.js';
import {StrategyResultSchema,AnalysisDraftSchema,DefinitionReferenceSchema} from '../strategies/index.js';
import {RecordMetadataShape} from './relational.js';
export const AnalysisResultModelSchema=z.strictObject({...RecordMetadataShape,historyPolicy:z.literal('IMMUTABLE'),definitionRef:availabilitySchema(DefinitionReferenceSchema),marketSnapshotRef:availabilitySchema(UuidSchema),inputSnapshot:AnalysisDraftSchema,result:StrategyResultSchema}).superRefine((x,ctx)=>{if(x.result.context.inputRef.id!==x.inputSnapshot.id)ctx.addIssue({code:'custom',path:['result','context','inputRef'],message:'Resultado/entrada inconsistentes'});});
export type AnalysisResultRecord=z.infer<typeof AnalysisResultModelSchema>;
