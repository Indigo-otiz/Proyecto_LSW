import {z} from 'zod';
import {UuidSchema,RevisionSchema} from '../common/index.js';
import {AnalysisDraftSchema} from './draft.js';
import {StrategyCompositionShape,FundingContextSchema} from './positions.js';
import {ReadinessIssueSchema,type ReadinessIssue} from './singleLegStructure.js';
import {compositionIssues} from './compositionStructure.js';
const base={draftRef:z.strictObject({id:UuidSchema,revision:RevisionSchema}),scope:z.literal('STRUCTURAL_ONLY'),eligibility:z.literal('NOT_ASSESSED'),financialEvaluation:z.literal('NOT_IMPLEMENTED')};
export const ReadyCompositionSchema=StrategyCompositionShape.superRefine((x,ctx)=>{for(const issue of compositionIssues(x))ctx.addIssue({code:'custom',path:issue.path,message:issue.message});});
export const ReadinessResultSchema=z.discriminatedUnion('status',[
z.strictObject({...base,status:z.literal('INCOMPLETE'),issues:z.array(ReadinessIssueSchema).min(1)}),
z.strictObject({...base,status:z.literal('STRUCTURALLY_READY'),composition:ReadyCompositionSchema,fundingContext:FundingContextSchema})
]);
export type ReadinessResult=z.infer<typeof ReadinessResultSchema>;
export function validateStructuralReadiness(input:unknown):ReadinessResult{
const draft=AnalysisDraftSchema.parse(input);
const common={draftRef:{id:draft.id,revision:draft.revision},scope:'STRUCTURAL_ONLY' as const,eligibility:'NOT_ASSESSED' as const,financialEvaluation:'NOT_IMPLEMENTED' as const};
const issues:ReadinessIssue[]=[];
for(const field of ['intendedKind','underlyingSymbol','definitionVersion'] as const)if(draft[field].availability!=='AVAILABLE')issues.push({path:[field],code:'MISSING_FIELD',message:'Campo pendiente para readiness'});
if(draft.intendedKind.availability!=='AVAILABLE'||draft.underlyingSymbol.availability!=='AVAILABLE'||draft.definitionVersion.availability!=='AVAILABLE')return ReadinessResultSchema.parse({...common,status:'INCOMPLETE',issues});
const composition=StrategyCompositionShape.parse({compositionId:draft.id,kind:draft.intendedKind.value,definitionVersion:draft.definitionVersion.value,underlyingSymbol:draft.underlyingSymbol.value,currency:draft.currency,legs:draft.legs,underlyingPosition:draft.underlyingPosition});
issues.push(...compositionIssues(composition));
return ReadinessResultSchema.parse(issues.length?{...common,status:'INCOMPLETE',issues}:{...common,status:'STRUCTURALLY_READY',composition,fundingContext:draft.fundingContext});
}
