import {BROKER_DESCRIPTORS} from '@sixseven/contracts/market-data';
import type {MarketDataPort} from '@sixseven/contracts/market-data';
export const WEBULL_DESCRIPTOR=BROKER_DESCRIPTORS.find(x=>x.id==='WEBULL')!;
export type FutureWebullAdapter=MarketDataPort & {readonly brokerId:'WEBULL'};
