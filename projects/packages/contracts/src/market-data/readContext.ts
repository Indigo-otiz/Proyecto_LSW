import {z} from 'zod';
import {UtcInstantSchema,NonNegativeNumberSchema,UuidSchema} from '../common/index.js';
import type {NativeInstrumentReference} from './instrumentRegistry.js';

export const MarketDataRequestContextSchema=z.strictObject({asOf:UtcInstantSchema,maxAgeSeconds:NonNegativeNumberSchema,premiumSelection:z.enum(['BID','ASK','LAST','MID']).optional()});
export type MarketDataRequestContext=z.infer<typeof MarketDataRequestContextSchema> & {readonly signal?:AbortSignal};
export const MarketDataObservationSchema=z.strictObject({capturedAt:UtcInstantSchema,sourceRef:UuidSchema,snapshotId:UuidSchema});
export type MarketDataObservation=z.infer<typeof MarketDataObservationSchema>;
export interface MarketDataObservationContextPort {
 capture():MarketDataObservation;
 quoteId(reference:NativeInstrumentReference,observation:MarketDataObservation):string;
}
