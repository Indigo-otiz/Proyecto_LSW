import {z} from 'zod';
import type {Availability,Uuid} from '../common/index.js';
import {BrokerIdSchema,NativeInstrumentReferenceSchema,type UnderlyingQuote,type NormalizedOption} from './quotes.js';
import type {ChainQuery,OptionChain} from './chain.js';
import type {BrokerFailure} from './providerFailures.js';
import type {MarketDataRequestContext} from './readContext.js';
import type {MarketDataPageDiagnostics} from './pageDiagnostics.js';
export * from './providerFailures.js';
export type BrokerOutcome<T>={status:'SUCCESS';data:T;error:null;diagnostics?:MarketDataPageDiagnostics}|{status:'FAILURE';data:null;error:BrokerFailure};
export const BrokerDescriptorSchema=z.strictObject({id:BrokerIdSchema,status:z.literal('PLANNED'),activeProfile:z.literal('CONTRACT_ONLY'),integration:z.literal('NOT_IMPLEMENTED')});
export const ReadOnlyMarketDataDescriptorSchema=z.strictObject({id:BrokerIdSchema,status:z.literal('CONFIGURED'),activeProfile:z.literal('MARKET_DATA_READ_ONLY'),integration:z.literal('IMPLEMENTED'),access:z.literal('READ_ONLY'),transport:z.literal('REST'),capabilities:z.array(z.enum(['UNDERLYING_QUOTE','OPTION_CONTRACT','OPTION_CHAIN'])),premiumSelections:z.array(z.enum(['BID','ASK','MID']))});
export const MarketDataDescriptorSchema=z.union([BrokerDescriptorSchema,ReadOnlyMarketDataDescriptorSchema]);
export const BROKER_DESCRIPTORS=Object.freeze(BrokerIdSchema.options.map(id=>Object.freeze(BrokerDescriptorSchema.parse({id,status:'PLANNED',activeProfile:'CONTRACT_ONLY',integration:'NOT_IMPLEMENTED'}))));
export interface MarketDataPort {
readonly brokerId:z.infer<typeof BrokerIdSchema>;
getCapabilities():BrokerOutcome<z.infer<typeof MarketDataDescriptorSchema>>;
getUnderlyingQuote(query:ChainQuery,context?:MarketDataRequestContext):Promise<BrokerOutcome<UnderlyingQuote>>;
getOptionContract(query:ChainQuery & {contractId:Uuid},context?:MarketDataRequestContext):Promise<BrokerOutcome<NormalizedOption>>;
getOptionChain(query:ChainQuery,context?:MarketDataRequestContext):Promise<BrokerOutcome<OptionChain>>;
listExpirations(query:ChainQuery):Promise<BrokerOutcome<string[]>>;
listStrikes(query:ChainQuery):Promise<BrokerOutcome<number[]>>;
}
export interface InstrumentIdentityResolverPort {resolve(reference:z.infer<typeof NativeInstrumentReferenceSchema>):Promise<Availability<Uuid>>;}
