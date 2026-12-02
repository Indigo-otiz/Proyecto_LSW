import { describe, expect, it } from 'vitest';
import { randomUUID } from 'node:crypto';
import { InMemoryFills, createInMemoryFillStore } from '../../projects/rest-api/options_api/src/fills/index.js';
import { observation, previous } from './contractBattery.js';
import { scopeFor, codeOf } from '../journal/helpers.js';
describe('limites de identidad y secuencia',()=>{
  const setup=()=>{
    const store=createInMemoryFillStore();const a=randomUUID();const i=randomUUID();
    const port=new InMemoryFills({datastore:'MONGODB',store,intentLookup:async()=>({accountId:a,broker:'ALPACA',brokerOrderId:`ord-${i}`,optionSymbol:'SYNTHETIC_OPTION'})});
    return {store,a,i,port,s:scopeFor(port)};
  };
  it('undefined y null en execId son la misma observacion, sin depender de fechas',async()=>{
    const {a,i,port,s}=setup();const o=observation(a,i);
    const first=await port.recordFill(s,o,null);if(first.outcome!=='NEW')throw Error('NEW');
    expect(await port.recordFill(s,{...o,execId:null},null)).toMatchObject({outcome:'DUPLICATE',fill:{fillId:first.fill.fillId,payloadHash:first.fill.payloadHash}});
  });
  it('la siguiente secuencia no puede desbordar el rango entero seguro',async()=>{
    const {store,a,i,port,s}=setup();const o=observation(a,i);const first=await port.recordFill(s,o,null);if(first.outcome!=='NEW')throw Error('NEW');
    const stored=store.rows.get(first.fill.fillId)!;stored.fillSeq=Number.MAX_SAFE_INTEGER;
    expect(await codeOf(port.recordFill(s,{...o,cumulativeQty:4,incrementQty:1,cumulativeNotionalCents:60000,incrementNotionalCents:15000},previous(stored)))).toBe('JOURNAL_CONTRACT');
    expect(store.rows.size).toBe(1);
  });
});
