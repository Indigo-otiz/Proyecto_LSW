import {it,expect,vi} from 'vitest';
import {createHmac} from 'node:crypto';
import {available} from '@sixseven/contracts/common';
import {createAlpacaMarketDataAdapter} from '../../projects/rest-api/options_api/dist/adapters/brokers/alpaca.js';
import {getAlpacaCredentials} from '../../projects/rest-api/options_api/dist/config/configuration.js';
import {configured,observations,registry,query,context,jsonResponse} from './support.js';

const secret=['CURSOR','DERIVATION','PRIVATE'].join('_');
const config=(key:string,value=secret)=>configured({ALPACA_API_KEY_ID:key,ALPACA_API_SECRET_KEY:value});
const make=(key:string,value=secret,payload:unknown={snapshots:{}})=>{
 const configuration=config(key,value),fetcher=vi.fn<typeof globalThis.fetch>(async()=>jsonResponse(payload));
 return {configuration,fetcher,port:createAlpacaMarketDataAdapter({configuration,registry:registry(),observations:observations(),http:{fetch:fetcher}})};
};
// Independent encoding writes code units explicitly, then RFC 5869 HMAC
// extract/expand rather than calling the production framing/HKDF function.
function oracle(key:string,value:string){
 const frame=(text:string)=>{const b=Buffer.alloc(4+2*text.length);b.writeUInt32BE(2*text.length);for(let i=0;i<text.length;i++)b.writeUInt16LE(text.charCodeAt(i),4+2*i);return b;};
 const ikm=Buffer.concat([frame(key),frame(value)]),salt=Buffer.from('SIXSEVEN/alpaca-market-data/rest/cursor-key/2/salt');
 const prk=createHmac('sha256',salt).update(ikm).digest();return createHmac('sha256',prk).update('SIXSEVEN/alpaca-market-data/rest/cursor-key/2/framed-utf16le').update(Buffer.from([1])).digest();
}
it.each([
 ['ABC','ABC\0'],['ABC','\0ABC'],['AB','ABC'],['ABC','ABCD'],['É','E\u0301'],['漢🙂','漢🙃'],['A\ud800','A\udfff'],['A\0B','AB\0'],['A'.repeat(40),'A'.repeat(40)+'\0']
])('W2-02/AMD-10 distinct admitted key identities remain distinct (%#)',async(a,b)=>{
 expect(oracle(a!,secret).equals(oracle(b!,secret))).toBe(false);
 const original=make(a!,secret,{snapshots:{},next_page_token:'literal-opaque'}),out=await original.port.getOptionChain(query(),context);
 if(out.status!=='SUCCESS'||out.data.nextCursor.availability!=='AVAILABLE')throw new Error('expected cursor');
 const changed=make(b!);expect((await changed.port.getOptionChain(query({cursor:available(out.data.nextCursor.value)}),context)).error?.reasonCode).toBe('INVALID_PAGINATION');expect(changed.fetcher).not.toHaveBeenCalled();
});
it.each([
 [['AB','C'],['A','BC']],[['ABC','D'],['AB','CD']],[['ABC','D'],['ABC','D\0']],[['ABC','D'],['ABC\0','D']],[['漢','🙂'],['漢🙂','🙂']]
])('W2-02/AMD-10 credential pair framing cannot alias by concatenation/prefix/suffix (%#)',async(pairA,pairB)=>{
 const [keyA,secretA]=pairA!,[keyB,secretB]=pairB!;expect(oracle(keyA!,secretA!).equals(oracle(keyB!,secretB!))).toBe(false);
 const a=make(keyA!,secretA!,{snapshots:{},next_page_token:'opaque-original'}),out=await a.port.getOptionChain(query(),context);
 if(out.status!=='SUCCESS'||out.data.nextCursor.availability!=='AVAILABLE')throw new Error('expected cursor');
 const b=make(keyB!,secretB!);expect((await b.port.getOptionChain(query({cursor:available(out.data.nextCursor.value)}),context)).error?.reasonCode).toBe('INVALID_PAGINATION');expect(b.fetcher).not.toHaveBeenCalled();
});
it('W2-02/AMD-10 manual RFC oracle matches private HMAC and equivalent instances continue',async()=>{
 const key='ABC\0漢🙂',a=make(key,secret,{snapshots:{},next_page_token:'% + / = 🙂'}),credentials=getAlpacaCredentials(a.configuration)!;
 const expected=createHmac('sha256',oracle(key,secret)).update('SIXSEVEN/alpaca-market-data/cursor/2/SCOPE\0').update('fixed-message').digest('base64url');expect(credentials.cursorMac('SCOPE','fixed-message')).toBe(expected);
 const b=make(key),one=await a.port.getOptionChain(query(),context);if(one.status!=='SUCCESS'||one.data.nextCursor.availability!=='AVAILABLE')throw new Error('expected cursor');
 expect(getAlpacaCredentials(b.configuration)!.cursorMac('SCOPE','fixed-message')).toBe(expected);
 expect((await b.port.getOptionChain(query({cursor:available(one.data.nextCursor.value)}),context)).status).toBe('SUCCESS');expect(new URL(String(b.fetcher.mock.calls[0]![0])).searchParams.get('page_token')).toBe('% + / = 🙂');
});
