// Autoprueba adversarial del guard de red de la demo. Sin Docker y sin tráfico real: los destinos bloqueables son nombres
// .invalid (RFC 2606) o IP de documentación (192.0.2.1); con un guard correcto no se abre ningún socket ni se resuelve DNS.
// Uso: node scripts/demo-integral-guard.selftest.cjs        (GUARD=ruta para probar otra versión del guard)
'use strict';
const path = require('node:path');
const { spawnSync } = require('node:child_process');
const GUARD = path.resolve(process.env.GUARD || path.join(__dirname, 'demo-integral-guard.cjs'));
if (process.argv[2] === '--child-allow') { // hijo: comprueba DEMO_ALLOW_EXTERNAL con el valor recibido
  require(GUARD);
  const s = require('node:net').connect({ host: '192.0.2.1', port: 80 });
  let guarded = false;
  s.on('error', (e) => { guarded = e.code === 'EDEMOGUARD'; });
  setTimeout(() => { s.destroy(); console.log(guarded ? 'GUARDED' : 'OPEN'); process.exit(0); }, 400);
  return;
}
require(GUARD);
const net = require('node:net'), http = require('node:http'), tls = require('node:tls'), dns = require('node:dns');
let fail = 0;
const guardedError = (e) => !!e && (e.code === 'EDEMOGUARD' || (e.cause && e.cause.code === 'EDEMOGUARD'));
const outcome = (start) => new Promise((resolve) => {
  const t = setTimeout(() => resolve({ guarded: false, err: 'sin error (timeout)' }), 700);
  const done = (e) => { clearTimeout(t); resolve({ guarded: guardedError(e), err: e && (e.code || e.message) }); };
  try { start(done); } catch (e) { done(e); }
});
const sock = (opts) => (done) => { const s = net.connect(opts); s.on('error', done); s.on('connect', () => { s.destroy(); done(null); }); };
const httpGet = (url) => (done) => { const r = http.get(url, (res) => { res.destroy(); done(null); }); r.on('error', done); };
const dnsCb = (fn, arg) => (done) => fn(arg, (e) => done(e));
const prom = (p) => (done) => p().then(() => done(null), done);
const BLOCKED = [
  ['fetch host 127.evil.invalid', (d) => prom(() => fetch('http://127.evil.invalid/'))(d)],
  ['fetch host 127.0.0.1.evil.invalid', (d) => prom(() => fetch('http://127.0.0.1.evil.invalid/'))(d)],
  ['fetch IP no loopback 192.0.2.1', (d) => prom(() => fetch('http://192.0.2.1/'))(d)],
  ['net.connect IP no loopback', sock({ host: '192.0.2.1', port: 80 })],
  ['net.connect host 127.evil.invalid', sock({ host: '127.evil.invalid', port: 80 })],
  ['net.connect(port, host) IP no loopback', (d) => { const s = net.connect(80, '192.0.2.1'); s.on('error', d); }],
  ['http.get IP no loopback', httpGet('http://192.0.2.1/')],
  ['http.get host 127.evil.invalid', httpGet('http://127.evil.invalid/')],
  ['tls.connect IP no loopback', (d) => { const s = tls.connect({ host: '192.0.2.1', port: 443 }); s.on('error', d); }],
  ['dns.lookup nombre externo', dnsCb(dns.lookup.bind(dns), 'host.invalid')],
  ['dns.promises.lookup nombre externo', prom(() => dns.promises.lookup('host.invalid'))],
  ['dns.resolve4', dnsCb(dns.resolve4.bind(dns), 'host.invalid')],
  ['dns.resolve (cb)', dnsCb(dns.resolve.bind(dns), 'host.invalid')],
  ['dns.Resolver#resolve4', (d) => new dns.Resolver().resolve4('host.invalid', (e) => d(e))],
  ['dns.promises.resolve4', prom(() => dns.promises.resolve4('host.invalid'))],
  ['dns.promises.Resolver#resolve4', prom(() => new dns.promises.Resolver().resolve4('host.invalid'))],
  ['dns.reverse IP no loopback', dnsCb(dns.reverse.bind(dns), '192.0.2.1')],
];
const ALLOWED = [ // loopback: debe NO bloquear el guard (el error esperado es ECONNREFUSED del puerto 1)
  ['net.connect 127.0.0.1', sock({ host: '127.0.0.1', port: 1 })],
  ['net.connect localhost', sock({ host: 'localhost', port: 1 })],
  ['net.connect ::1', sock({ host: '::1', port: 1 })],
  ['net.connect 127.5.5.5', sock({ host: '127.5.5.5', port: 1 })],
  ['http.get 127.0.0.1', httpGet('http://127.0.0.1:1/')],
  ['fetch localhost', (d) => prom(() => fetch('http://localhost:1/'))(d)],
];
(async () => {
  for (const [name, fn] of BLOCKED) { const r = await outcome(fn); const ok = r.guarded; if (!ok) fail++; console.log((ok ? 'PASS  ' : 'FAIL  ') + 'bloquea: ' + name + (ok ? '' : ' → NO bloqueado (' + r.err + ')')); }
  for (const [name, fn] of ALLOWED) { const r = await outcome(fn); const ok = !r.guarded; if (!ok) fail++; console.log((ok ? 'PASS  ' : 'FAIL  ') + 'permite: ' + name + (ok ? ' (' + r.err + ')' : ' → bloqueado por error')); }
  for (const [val, expected] of [['true', 'GUARDED'], ['', 'GUARDED'], ['1', 'OPEN']]) {
    const c = spawnSync(process.execPath, [__filename, '--child-allow'], { env: { ...process.env, GUARD, DEMO_ALLOW_EXTERNAL: val }, encoding: 'utf8', timeout: 5000 });
    const got = (c.stdout || '').trim(); const ok = got === expected; if (!ok) fail++;
    console.log((ok ? 'PASS  ' : 'FAIL  ') + `DEMO_ALLOW_EXTERNAL='${val}' → ${got} (esperado ${expected})`);
  }
  console.log(fail === 0 ? 'GUARD AUTOPRUEBA OK' : `GUARD AUTOPRUEBA CON ${fail} FALLO(S)`);
  process.exit(fail ? 1 : 0);
})();
