import {z} from 'zod';
import {BrokerIssueSchema,BrokerReasonCodeSchema} from './providerFailures.js';
const count=z.number().int().min(0).max(100);
export const MarketDataRejectionSchema=z.strictObject({index:count,reasonCode:BrokerReasonCodeSchema,issues:z.array(BrokerIssueSchema).max(100).optional()});
export type MarketDataRejection=z.infer<typeof MarketDataRejectionSchema>;
export const MarketDataPageDiagnosticsSchema=z.strictObject({scope:z.literal('PAGE'),received:count,accepted:count,rejected:count,rejections:z.array(MarketDataRejectionSchema).max(100),hasMore:z.boolean()}).superRefine((x,ctx)=>{
 const indices=x.rejections.map(r=>r.index);
 if(x.received!==x.accepted+x.rejected||x.rejected!==indices.length||new Set(indices).size!==indices.length||indices.some(i=>i>=x.received)||indices.some((i,n)=>n>0&&i<=indices[n-1]!))ctx.addIssue({code:'custom',path:['rejections'],message:'Contadores o índices de página inconsistentes'});
});
export type MarketDataPageDiagnostics=z.infer<typeof MarketDataPageDiagnosticsSchema>;
