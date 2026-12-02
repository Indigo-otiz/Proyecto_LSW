import {z} from 'zod';
import {OptionChainSchema,MarketMetadataSchema} from '../market-data/index.js';
import {RecordMetadataShape} from './relational.js';
export const MarketSnapshotSchema=z.strictObject({...RecordMetadataShape,historyPolicy:z.literal('IMMUTABLE'),chain:OptionChainSchema,marketMetadata:MarketMetadataSchema}).superRefine((x,ctx)=>{if(x.chain.snapshotId!==x.id)ctx.addIssue({code:'custom',path:['chain','snapshotId'],message:'Identidad de snapshot inconsistente'});});
export type MarketSnapshot=z.infer<typeof MarketSnapshotSchema>;
