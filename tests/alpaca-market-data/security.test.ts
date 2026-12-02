import fs from 'node:fs';
import {it,expect,vi} from 'vitest';
import {createAlpacaMarketDataAdapter} from '../../projects/rest-api/options_api/dist/adapters/brokers/alpaca.js';
import {createSafeLogger} from '../../projects/rest-api/options_api/dist/config/logger.js';
import {configured,registry,observations,context,query,fixture,adapter} from './support.js';
it('AMD-16 Mensaje o payload malicioso; AMD-08 Fallo de normalización sanitize every callback and provider exception',async()=>{
 const marker=['SYNTHETIC','PRIVATE','MEMORY'].join('_');const log:unknown[]=[];const logger=createSafeLogger(x=>log.push(x));
 const f=vi.fn<typeof globalThis.fetch>(async()=>{throw new Error(marker);});
 const normal=createAlpacaMarketDataAdapter({configuration:configured(),registry:registry(),observations:observations(),http:{fetch:f}});const network=await normal.getOptionChain(query(),context);logger.log({level:'error',action:'REQUEST_ERROR',error:network});expect(JSON.stringify([network,log])).not.toContain(marker);
 const broken=createAlpacaMarketDataAdapter({configuration:configured(),registry:registry(),observations:{...observations(),quoteId:()=>{throw new Error(marker);}},http:{fetch:async()=>new Response(JSON.stringify(fixture('stock')),{headers:{'Content-Type':'application/json'}})}});const result=await broken.getUnderlyingQuote(query(),context);expect(result.error?.reasonCode).toBe('INVALID_RESPONSE');expect(JSON.stringify(result)).not.toContain(marker);expect(result.error?.category).toBe('EXTERNAL_PROVIDER');
});
it('AMD-16 Versionado seguro; AMD-17 Suite sin credenciales: fixtures are synthetic, sources private and no orders surface',()=>{
 const manifest=JSON.parse(fs.readFileSync('tests/alpaca-market-data/fixtures/manifest.json','utf8'));expect(manifest.kind).toBe('SYNTHETIC/TEST_DOUBLE');
 for(const file of manifest.files){const text=fs.readFileSync('tests/alpaca-market-data/fixtures/'+file,'utf8');expect(text).not.toMatch(/APCA-API|API_SECRET|API_KEY|Authorization/);}
 const port=adapter(fixture('chain')).port;expect(Object.keys(port).sort()).toEqual(['brokerId','getCapabilities','getOptionChain','getOptionContract','getUnderlyingQuote','listExpirations','listStrikes'].sort());
 const publicSources=fs.readdirSync('projects/packages/contracts/src/market-data').filter(x=>x.endsWith('.ts')).map(x=>fs.readFileSync('projects/packages/contracts/src/market-data/'+x,'utf8')).join('\n');expect(publicSources).not.toMatch(/v1beta1|data\.alpaca\.markets|\/v2\/stocks|\/options\/snapshots/);
 const caps=port.getCapabilities();expect(JSON.stringify(caps)).not.toContain('CONNECTED');if(caps.status==='SUCCESS')expect(Object.isFrozen(caps.data)).toBe(true);
});
it('AMD-16 a successful response cannot smuggle private credential text into an opaque public cursor',async()=>{
 const marker=['SYNTHETIC','KEY','MEMORY'].join('_');
 const out=await adapter({snapshots:{},next_page_token:marker}).port.getOptionChain(query(),context);
 expect(out.error?.reasonCode).toBe('INVALID_RESPONSE');expect(JSON.stringify(out)).not.toContain(marker);expect(out.data).toBeNull();
});
