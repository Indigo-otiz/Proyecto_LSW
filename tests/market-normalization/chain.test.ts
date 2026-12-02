import {it,expect,describe} from 'vitest';
import fs from 'node:fs';
import path from 'node:path';
import * as m from '@sixseven/contracts/market-data';
import * as root from '@sixseven/contracts';
import {id,usd,optionIn,chainPayload,underlyingPayload,optionPayload,deepFreeze} from './fixtures.js';
const chain=(contracts:unknown[],env:Record<string,unknown>={})=>{const r=m.normalizeOptionChain(chainPayload(contracts,env));if(r.status!=='SUCCESS')throw new Error('expected SUCCESS: '+JSON.stringify(r.error));return r;};
describe('MN-09/MN-10 chain rows, rejections and counters',()=>{
it('rejects one invalid contract by index, path and code, keeping the others in order',()=>{
const r=chain([optionIn(1),optionIn(2,{strike:usd(-5)}),optionIn(3)]);
expect(r.data.contracts.map(c=>c.contract.contractId)).toEqual([id(101),id(103)]);
expect(r.rejections).toEqual([{index:1,issues:[{path:'strike.value',code:'INVALID_VALUE'}]}]);
expect([r.received,r.accepted,r.rejected]).toEqual([3,2,1]);
expect(m.OptionChainSchema.safeParse(r.data).success).toBe(true);
});
it('reports every issue of a rejected contract and never echoes raw values',()=>{
const r=chain([optionIn(1,{strike:usd(-5),iv:{value:'SECRET-ABC',unit:'PERCENT'},multiplier:1.5})]);
expect(r.rejections[0]?.issues.map(i=>i.path).sort()).toEqual(['iv.value','multiplier','strike.value']);
expect(JSON.stringify(r.rejections)).not.toContain('SECRET-ABC');
});
it('rejects a contract of another underlying or currency and keeps the rest',()=>{
const r=chain([optionIn(1),optionIn(2,{underlyingSymbol:'QQQ'}),optionIn(3,{currency:'EUR'})]);
expect(r.rejections).toEqual([{index:1,issues:[{path:'underlyingSymbol',code:'INCONSISTENT_UNDERLYING'}]},{index:2,issues:[{path:'currency',code:'INCONSISTENT_CURRENCY'}]}]);
expect(r.data.contracts).toHaveLength(1);
});
it('rejects the later contract with a duplicated contractId',()=>{
const r=chain([optionIn(1),optionIn(1,{quote:{quoteId:id(299),bid:usd(1),ask:usd(2)}})]);
expect(r.rejections).toEqual([{index:1,issues:[{path:'contractId',code:'DUPLICATE_CONTRACT_ID'}]}]);
expect(r.data.contracts).toHaveLength(1);
});
it('does not let a rejected first contract poison a valid later one with the same id',()=>{
const r=chain([optionIn(1,{strike:usd(-1)}),optionIn(1)]);
expect(r.data.contracts).toHaveLength(1);
expect(r.rejections.map(x=>x.index)).toEqual([0]);
});
it('requires explicit multiplier and style without defaulting to 100',()=>{
const {multiplier,exerciseStyle,...rest}=optionIn(1);void multiplier;void exerciseStyle;
const r=chain([rest]);
expect(r.rejections[0]?.issues).toEqual(expect.arrayContaining([{path:'multiplier',code:'REQUIRED'},{path:'exerciseStyle',code:'REQUIRED'}]));
expect(chain([optionIn(1,{multiplier:10})]).data.contracts[0]?.contract.multiplier).toBe(10);
});
it('preserves the supplied order',()=>{
const r=chain([optionIn(3),optionIn(1),optionIn(2)]);
expect(r.data.contracts.map(c=>c.contract.contractId)).toEqual([id(103),id(101),id(102)]);
});
it('represents omitted filter and cursor as NOT_PROVIDED and keeps supplied ones',()=>{
const r=chain([optionIn(1)]);
expect(r.data.filtersApplied.expirationAt.reason?.code).toBe('NOT_PROVIDED');
expect(r.data.nextCursor.reason?.code).toBe('NOT_PROVIDED');
const withBoth=m.normalizeOptionChain({...chainPayload([optionIn(1)]),expirationFilter:'2027-01-01T00:00:00Z',nextCursor:'abc'});
if(withBoth.status!=='SUCCESS')throw new Error('expected SUCCESS');
expect(withBoth.data.filtersApplied.expirationAt.value).toBe('2027-01-01T00:00:00.000Z');
expect(withBoth.data.nextCursor.value).toBe('abc');
});
it('returns SUCCESS with empty contracts when every contract is rejected, distinguishable from an empty chain',()=>{
const all=chain([optionIn(1,{strike:usd(-1)}),optionIn(2,{contractId:'bad'})]);
expect(all.status).toBe('SUCCESS');
expect(all.data.contracts).toEqual([]);
expect(all.rejections).toHaveLength(2);
expect([all.received,all.accepted,all.rejected]).toEqual([2,0,2]);
expect(m.OptionChainSchema.safeParse(all.data).success).toBe(true);
const empty=chain([]);
expect(empty.data.contracts).toEqual([]);
expect(empty.rejections).toEqual([]);
expect([empty.received,empty.accepted,empty.rejected]).toEqual([0,0,0]);
expect(m.OptionChainSchema.safeParse(empty.data).success).toBe(true);
});
it('keeps received = accepted + rejected = rejections length plus contracts length',()=>{
const r=chain([optionIn(1),optionIn(2,{strike:usd(0)}),optionIn(3),optionIn(4,{iv:null})]);
expect(r.received).toBe(r.accepted+r.rejected);
expect(r.accepted).toBe(r.data.contracts.length);
expect(r.rejected).toBe(r.rejections.length);
});
it('fails the whole chain when contracts is not an array, and an individual operation fails without partial contract',()=>{
const r=m.normalizeOptionChain({...chainPayload(),contracts:{}});
expect(r.status).toBe('FAILURE');
const single=m.normalizeOptionContract(optionPayload({greeks:{basis:'LONG_PER_UNIT_UNDERLYING',vega:{value:1}}}));
expect(single.status).toBe('FAILURE');
if(single.status==='FAILURE')expect(single.data).toBeNull();
});
});
describe('MN-11 pure boundary',()=>{
it('is deterministic and does not mutate a frozen input',()=>{
const frozen=deepFreeze(chainPayload([optionIn(1,{iv:{value:25,unit:'PERCENT'},greeks:{basis:'LONG_PER_UNIT_UNDERLYING',vega:{value:40,unit:'PER_ABSOLUTE_IV'}}}),optionIn(2,{strike:usd(-1)})]));
const snapshot=JSON.stringify(frozen);
const a=m.normalizeOptionChain(frozen);
const b=m.normalizeOptionChain(frozen);
expect(a).toEqual(b);
expect(JSON.stringify(frozen)).toBe(snapshot);
const u=deepFreeze(underlyingPayload());
expect(m.normalizeUnderlyingQuote(u)).toEqual(m.normalizeUnderlyingQuote(u));
});
it('contains no network, env, clock, randomness, broker SDK, order or calculation code',()=>{
const dir='projects/packages/contracts/src/market-data/normalization';
const files=fs.readdirSync(dir).filter(f=>f.endsWith('.ts'));
expect(files.length).toBeGreaterThan(0);
for(const f of files){
const code=fs.readFileSync(path.join(dir,f),'utf8');
expect(code,f).not.toMatch(/process\s*\.\s*env|Date\s*\.\s*now|Math\s*\.\s*random|fetch\s*\(|new\s+Date\s*\(\s*\)|import\s*\(|require\s*\(/);
expect(code,f).not.toMatch(/from\s+['"](?!\.|zod)/);
expect(code,f).not.toMatch(/submitOrder|cancelOrder|replaceOrder|priceEuropeanOption|calculateEuropean|quant-core|https?:/);
}
});
});
describe('MN-12 public surface and shared contracts',()=>{
it('exposes the functions from the market-data subpath and the package root',()=>{
for(const name of ['normalizeUnderlyingQuote','normalizeOptionContract','normalizeOptionChain'] as const){
expect(typeof m[name]).toBe('function');
expect(root[name]).toBe(m[name]);
}
});
it('does not open a normalization subpath or add an index inside the folder',async()=>{
expect(fs.existsSync('projects/packages/contracts/src/market-data/normalization/index.ts')).toBe(false);
expect(fs.existsSync('projects/packages/contracts/dist/market-data/normalization/index.js')).toBe(false);
await expect(import('@sixseven/contracts/market-data/normalization')).rejects.toThrow();
});
it('keeps GreeksPayloadSchema and NormalizedOptionSchema accepting the normalized output',()=>{
const r=chain([optionIn(1,{iv:{value:25,unit:'PERCENT'},greeks:{basis:'LONG_PER_UNIT_UNDERLYING',delta:{value:0.5,unit:'PER_UNIT_SPOT'}}})]);
expect(m.NormalizedOptionSchema.safeParse(r.data.contracts[0]).success).toBe(true);
});
});
