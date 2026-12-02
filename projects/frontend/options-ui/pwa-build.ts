import { createHash } from 'node:crypto';
import type { Plugin } from 'vite';
export function serviceWorkerSource(assets: string[], version: string): string {
  return `const CACHE = 'sixseven-shell-${version}';
const SHELL = ${JSON.stringify(['/', '/index.html', '/manifest.webmanifest', '/icons/icon-192.png', '/icons/icon-512.png', '/icons/logo.svg', ...assets])};
const ALLOWED = new Set(SHELL);
self.addEventListener('install', e => e.waitUntil(caches.open(CACHE).then(c => c.addAll(SHELL)).then(() => self.skipWaiting())));
self.addEventListener('activate', e => e.waitUntil(caches.keys().then(keys => Promise.all(keys.filter(k => k.startsWith('sixseven-shell-') && k !== CACHE).map(k => caches.delete(k)))).then(() => self.clients.claim())));
self.addEventListener('fetch', e => {
 const r=e.request, u=new URL(r.url);
 // No API, private credentials, cross-origin providers, POSTs or arbitrary documents are cached.
 if(r.method!=='GET'||u.origin!==self.location.origin||u.search||u.pathname.startsWith('/api/')||r.headers.has('authorization')||r.headers.has('APCA-API-KEY-ID')||r.headers.has('x-api-key')) return;
 if(r.mode==='navigate') { e.respondWith(fetch(r).catch(()=>caches.open(CACHE).then(c=>c.match('/index.html')))); return; }
 if(!ALLOWED.has(u.pathname)) return;
 e.respondWith(caches.open(CACHE).then(c=>c.match(u.pathname)).then(cached=>cached||fetch(r)));
});`;
}
export function publicShellPwa(): Plugin {
 return { name:'sixseven-public-shell-pwa', apply:'build', enforce:'post', generateBundle(_options,bundle) {
  const assets=Object.keys(bundle).filter(p=>/\.(js|css|svg|png|woff2)$/.test(p)).map(p=>'/'+p);
  const hash=createHash('sha256');
  for(const item of Object.values(bundle)) hash.update(item.type==='chunk'?item.code:item.source);
  this.emitFile({type:'asset',fileName:'sw.js',source:serviceWorkerSource(assets,hash.digest('hex').slice(0,16))});
 }};
}
