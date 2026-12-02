// Arnés de las pruebas de `scripts/dev.mjs`: ejecuta el orquestador REAL con comandos simulados (sin compilar ni abrir la aplicación).
// Configuración por JSON en el primer argumento: { api, ui, pidfile, build:[...], apiArgs:[...], uiArgs:[...], graceMs, selfStopMs, healthTimeoutMs, missingApi }
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { main } from '../../../scripts/dev.mjs';

const cfg = JSON.parse(process.argv[2]);
const fake = path.join(path.dirname(fileURLToPath(import.meta.url)), 'fake-service.mjs');
const svc = (role, port, extra = []) => ({ file: process.execPath, args: [fake, '--role', role, ...(port ? ['--port', String(port)] : []), '--pidfile', cfg.pidfile, ...extra] });
const commands = {
  build: svc('build', 0, cfg.buildArgs ?? []),
  api: cfg.missingApi ? { file: path.join(path.dirname(fake), 'no-existe.exe'), args: [] } : svc('api', cfg.api, cfg.apiArgs ?? []),
  ui: svc('ui', cfg.ui, cfg.uiArgs ?? []),
};
const env = { ...process.env, PORT: String(cfg.api), HOST: '127.0.0.1', SIXSEVEN_API_PROXY: `http://127.0.0.1:${cfg.api}` };
// En Windows no hay señales POSIX entre procesos: la interrupción se emula con la misma señal ante los manejadores reales del orquestador.
if (cfg.selfStopMs) setTimeout(() => process.emit('SIGINT'), cfg.selfStopMs);
const code = await main(cfg.argv ?? [], { commands, uiPort: cfg.depsUiPort ?? cfg.ui, env, graceMs: cfg.graceMs ?? 3000, healthTimeoutMs: cfg.healthTimeoutMs ?? 8000 });
process.exit(code);
