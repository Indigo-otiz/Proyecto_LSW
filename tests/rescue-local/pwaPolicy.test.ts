import { it, expect, vi } from 'vitest';
import vm from 'node:vm';
import { serviceWorkerSource } from '../../projects/frontend/options-ui/pwa-build';
function worker() {
 const events: Record<string, (event: any) => void> = {};
 const match=vi.fn(async (url: string) => ({ publicShell: url }));
 const caches={ open:vi.fn(async()=>({match,addAll:vi.fn()})),keys:vi.fn(async()=>[]) };
 const fetch=vi.fn(async()=>{throw new TypeError('offline');});
 vm.runInNewContext(serviceWorkerSource(['/assets/app.js'],'test'),{URL,caches,fetch,self:{location:{origin:'http://127.0.0.1:4178'},addEventListener:(type:string,fn:any)=>{events[type]=fn;}}});
 return {events,caches,fetch,match};
}
it('service worker never intercepts API, private headers, queries, providers or orders', () => {
 const w=worker();
 for (const [method,url,headers] of [
  ['POST','http://127.0.0.1:4178/api/v2/orders',{}],
  ['GET','http://127.0.0.1:4178/api/v2/accounts',{}],
  ['GET','http://127.0.0.1:4178/assets/app.js',{authorization:'Bearer synthetic'}],
  ['GET','http://127.0.0.1:4178/assets/app.js?token=synthetic',{}],
  ['GET','https://data.alpaca.markets/v2/stocks/AAPL',{}],
 ]) {
  const respondWith=vi.fn(); w.events.fetch({request:{method,url,headers:new Headers(headers as any),mode:'cors'},respondWith});
  expect(respondWith).not.toHaveBeenCalled();
 }
 expect(w.caches.open).not.toHaveBeenCalled(); expect(w.fetch).not.toHaveBeenCalled();
});
it('offline navigation returns only the public index shell', async () => {
 const w=worker(); let response: any;
 w.events.fetch({request:{method:'GET',url:'http://127.0.0.1:4178/',headers:new Headers(),mode:'navigate'},respondWith:(p:any)=>{response=p;}});
 expect(await response).toEqual({publicShell:'/index.html'}); expect(w.match).toHaveBeenCalledWith('/index.html');
});
