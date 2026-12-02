import {z} from 'zod';
import {UuidSchema,RevisionSchema,PageRequestSchema} from '../common/index.js';
import {AnalysisDraftSchema} from './draft.js';
import {OptionLegSchema,OptionLegListSchema} from './positions.js';
const shape=AnalysisDraftSchema.shape;
export const DraftEditableFieldsSchema=z.strictObject({intendedKind:shape.intendedKind,underlyingSymbol:shape.underlyingSymbol,definitionVersion:shape.definitionVersion,definitionRef:shape.definitionRef,currency:shape.currency,legs:shape.legs,underlyingPosition:shape.underlyingPosition,fundingContext:shape.fundingContext}).superRefine((x,ctx)=>{const seen=new Set<string>();x.legs.forEach((l,i)=>{if(seen.has(l.legId))ctx.addIssue({code:'custom',path:['legs',i,'legId'],message:'legId duplicado'});seen.add(l.legId);});});
export const DraftPatchSchema=z.strictObject({...DraftEditableFieldsSchema.shape,legs:OptionLegListSchema}).partial().refine(x=>Object.keys(x).length>0,'Patch vacío');
const target={draftId:UuidSchema,expectedRevision:RevisionSchema};
export const DraftIntentSchema=z.discriminatedUnion('operation',[
z.strictObject({operation:z.literal('CREATE_DRAFT'),data:DraftEditableFieldsSchema}),
z.strictObject({operation:z.literal('READ_DRAFT'),draftId:UuidSchema}),
z.strictObject({operation:z.literal('LIST_DRAFTS'),query:PageRequestSchema}),
z.strictObject({...target,operation:z.literal('REPLACE_DRAFT'),data:DraftEditableFieldsSchema}),
z.strictObject({...target,operation:z.literal('PATCH_DRAFT'),patch:DraftPatchSchema}),
z.strictObject({...target,operation:z.literal('DELETE_DRAFT')})
]);
export const LegPatchSchema=OptionLegSchema.omit({legId:true}).partial().refine(x=>Object.keys(x).length>0,'Patch vacío');
export const LegIntentSchema=z.discriminatedUnion('operation',[
z.strictObject({operation:z.literal('READ_LEG'),draftId:UuidSchema,legId:UuidSchema}),
z.strictObject({...target,operation:z.literal('ADD_LEG'),leg:OptionLegSchema}),
z.strictObject({...target,operation:z.literal('PATCH_LEG'),legId:UuidSchema,patch:LegPatchSchema}),
z.strictObject({...target,operation:z.literal('DELETE_LEG'),legId:UuidSchema})
]);
export type DraftIntent=z.infer<typeof DraftIntentSchema>;
export type LegIntent=z.infer<typeof LegIntentSchema>;
