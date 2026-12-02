import {z} from 'zod';
import type {Availability,Uuid} from '../common/index.js';
import {OptionContractSchema} from '../quant/index.js';
import {NativeInstrumentReferenceSchema} from './quotes.js';

export type NativeInstrumentReference=z.infer<typeof NativeInstrumentReferenceSchema>;
export const MarketInstrumentDescriptorSchema=z.strictObject({contract:OptionContractSchema,nativeReference:NativeInstrumentReferenceSchema});
export type MarketInstrumentDescriptor=z.infer<typeof MarketInstrumentDescriptorSchema>;
export const MarketExpirationDateSchema=z.iso.date();
export interface MarketInstrumentRegistryPort {
 findByNativeReference(reference:NativeInstrumentReference):Promise<Availability<MarketInstrumentDescriptor>>;
 findByContractId(contractId:Uuid):Promise<Availability<MarketInstrumentDescriptor>>;
 expirationDateFor(underlyingSymbol:string,expirationAt:string):Promise<Availability<string>>;
}
