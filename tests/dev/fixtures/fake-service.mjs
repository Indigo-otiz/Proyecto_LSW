// Servicio simulado para las pruebas de `scripts/dev.mjs`: sustituye a la compilación, al API y a la interfaz sin tocar la aplicación.
// Opciones: --role build|api|ui  --port N  --pidfile F  [--exit-code C --exit-after MS]  [--ignore-term]  [--grandchild]  [--sleep]
import fs from 'node:fs';
import http from 'node:http';
import { spawn } from 'node:child_process';

const args = process.argv.slice(2);
const opt = (n) => { const i = args.indexOf(`--${n}`); return i >= 0 ? args[i + 1] : undefined; };
const flag = (n) => args.includes(`--${n}`);
const role = opt('role') ?? 'api'; const pidfile = opt('pidfile'); const port = Number(opt('port') ?? 0);
const record = (label, pid) => { if (pidfile) fs.appendFileSync(pidfile, `${label} ${pid}\n`); };
record(role, process.pid);
if (flag('ignore-term')) { process.on('SIGTERM', () => {}); process.on('SIGINT', () => {}); }
if (flag('grandchild')) { const g = spawn(process.execPath, ['-e', 'setInterval(()=>{},1000)'], { stdio: 'ignore' }); record(`${role}-descendiente`, g.pid); }
if (flag('grandchild-ignore-term')) { const g = spawn(process.execPath, ['-e', "process.on('SIGTERM',()=>{});setInterval(()=>{},1000)"], { stdio: 'ignore' }); record(`${role}-descendiente-sordo`, g.pid); }
if (opt('exit-code') !== undefined) setTimeout(() => process.exit(Number(opt('exit-code'))), Number(opt('exit-after') ?? 0));
if (port) {
  const server = http.createServer((req, res) => {
    res.setHeader('content-type', 'application/json');
    if (req.url === '/api/v1/health' && flag('no-health')) { res.statusCode = 503; res.end('{}'); return; }
    res.end(JSON.stringify(req.url === '/api/v1/health' ? { data: { status: 'UP' } } : { role, url: req.url }));
  });
  server.on('error', (e) => { console.error(`error de escucha: ${e.code}`); process.exit(1); });
  server.listen(port, '127.0.0.1', () => {
    if (role === 'ui') console.log(`  \u001b[32m➜\u001b[39m  Local:   http://localhost:${opt('announce-port') ?? port}/`); else console.log(`{"level":"info","action":"START"}`);
  });
} else if (role === 'build') {
  console.log('compilando…');
  if (!flag('sleep')) setTimeout(() => process.exit(0), 50); else setInterval(() => {}, 1000);
} else {
  setInterval(() => {}, 1000);
}
