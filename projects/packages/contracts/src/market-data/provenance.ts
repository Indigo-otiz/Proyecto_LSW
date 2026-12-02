import {z} from 'zod';
import {UtcInstantSchema,UtcInstantInputSchema,NonNegativeNumberSchema,availabilitySchema} from '../common/index.js';
import {QuotePriceProvenanceSchema} from '../quant/index.js';
export const BrokerIdSchema=z.enum(['ALPACA','IBKR','WEBULL']);
export const FutureBrokerProfileSchema=z.enum(['DEMO','PAPER','SANDBOX']);
export const BrokerMarketProfileSchema=z.union([FutureBrokerProfileSchema,z.literal('MARKET_DATA')]);
export const MarketFeedSchema=z.strictObject({assetClass:z.enum(['EQUITY','OPTIONS']),name:z.string().regex(/^[a-z][a-z_]{0,31}$/),origin:z.enum(['SINGLE_VENUE','CONSOLIDATED','INDICATIVE_DERIVED']),verification:z.literal('REQUESTED')});
export type MarketFeed=z.infer<typeof MarketFeedSchema>;
export const MarketMetadataSchema=z.strictObject({provider:BrokerIdSchema,profile:BrokerMarketProfileSchema,capturedAt:UtcInstantSchema,marketTimestamp:availabilitySchema(UtcInstantSchema),asOf:UtcInstantSchema,maxAgeSeconds:NonNegativeNumberSchema,freshness:z.enum(['FRESH','STALE','UNKNOWN']),provenance:QuotePriceProvenanceSchema,feed:MarketFeedSchema.optional(),sourceTimestamp:UtcInstantInputSchema.optional()}).superRefine((x,ctx)=>{
const expected=x.marketTimestamp.availability==='UNAVAILABLE'?'UNKNOWN':((Date.parse(x.asOf)-Date.parse(x.marketTimestamp.value))/1000<0?'UNKNOWN':(Date.parse(x.asOf)-Date.parse(x.marketTimestamp.value))/1000>x.maxAgeSeconds?'STALE':'FRESH');
if(expected!==x.freshness)ctx.addIssue({code:'custom',path:['freshness'],message:'Vigencia inconsistente con timestamps explícitos'});
if(x.profile==='MARKET_DATA'&&(x.provenance.kind!=='PROVIDER'||x.provenance.providerId!==x.provider||x.feed===undefined))ctx.addIssue({code:'custom',path:['provenance'],message:'Lectura de mercado exige proveedor y feed coherentes'});
if(x.sourceTimestamp!==undefined&&(x.marketTimestamp.availability!=='AVAILABLE'||Date.parse(x.sourceTimestamp)!==Date.parse(x.marketTimestamp.value)))ctx.addIssue({code:'custom',path:['sourceTimestamp'],message:'Timestamp fuente inconsistente'});
});
export type MarketMetadata=z.infer<typeof MarketMetadataSchema>;
