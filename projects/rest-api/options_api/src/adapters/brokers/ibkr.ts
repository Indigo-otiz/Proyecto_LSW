import {BROKER_DESCRIPTORS} from '@sixseven/contracts/market-data';
import type {MarketDataPort} from '@sixseven/contracts/market-data';
export const IBKR_DESCRIPTOR=BROKER_DESCRIPTORS.find(x=>x.id==='IBKR')!;
export type FutureIbkrAdapter=MarketDataPort & {readonly brokerId:'IBKR'};
