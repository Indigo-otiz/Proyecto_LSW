import {z} from 'zod';
import {UuidSchema,UtcInstantSchema,CurrencySchema,UnderlyingSymbolSchema,availabilitySchema,NonNegativeNumberSchema} from '../common/index.js';
import {OptionContractSchema,GreeksPayloadSchema,MarketPremiumPerUnitSchema} from '../quant/index.js';
import {BrokerIdSchema,MarketMetadataSchema,type MarketMetadata} from './provenance.js';
export {BrokerIdSchema,FutureBrokerProfileSchema} from './provenance.js';
const QuoteFields={quoteId:UuidSchema,currency:CurrencySchema,bid:availabilitySchema(NonNegativeNumberSchema),ask:availabilitySchema(NonNegativeNumberSchema),last:availabilitySchema(NonNegativeNumberSchema),marketTimestamp:availabilitySchema(UtcInstantSchema),capturedAt:UtcInstantSchema,marketMetadata:MarketMetadataSchema,quality:z.enum(['VALID','INVALID'])};
function quoteQuality(x:{bid:{availability:string;value:number|null};ask:{availability:string;value:number|null};quality:string;capturedAt:string;marketTimestamp:{availability:string;value:string|null};marketMetadata:MarketMetadata},ctx:z.RefinementCtx){
if(x.bid.value!==null&&x.ask.value!==null&&x.bid.value>x.ask.value&&x.quality!=='INVALID')ctx.addIssue({code:'custom',path:['quality'],message:'Bid mayor que ask exige INVALID'});
if(x.capturedAt!==x.marketMetadata.capturedAt||x.marketTimestamp.availability!==x.marketMetadata.marketTimestamp.availability||x.marketTimestamp.value!==x.marketMetadata.marketTimestamp.value)ctx.addIssue({code:'custom',path:['marketMetadata'],message:'Instantes de quote y metadata inconsistentes'});
}
export const UnderlyingQuoteSchema=z.strictObject({...QuoteFields,underlyingSymbol:UnderlyingSymbolSchema}).superRefine(quoteQuality);
export const OptionQuoteSchema=z.strictObject({...QuoteFields,marketPremiumPerUnit:MarketPremiumPerUnitSchema}).superRefine(quoteQuality);
export const NativeInstrumentReferenceSchema=z.strictObject({brokerId:BrokerIdSchema,providerSymbol:z.string().min(1).max(255)});
export const NormalizedOptionSchema=z.strictObject({contract:OptionContractSchema,nativeReference:availabilitySchema(NativeInstrumentReferenceSchema),quote:OptionQuoteSchema,volatilityAnnual:availabilitySchema(NonNegativeNumberSchema),greeks:availabilitySchema(GreeksPayloadSchema)});
export type UnderlyingQuote=z.infer<typeof UnderlyingQuoteSchema>;
export type NormalizedOption=z.infer<typeof NormalizedOptionSchema>;
