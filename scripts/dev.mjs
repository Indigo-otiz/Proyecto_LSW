// `npm run dev`: arranque local unificado del API y la interfaz con los comandos existentes (C4). Sin dependencias nuevas.
// No instala ni verifica bases de datos, no lee credenciales administrativas, no cambia el puerto del API ni el proxy y no finaliza procesos ajenos.
//   1. Comprobaciones previas (versiones, node_modules, puertos efectivos, advertencias de HOST y de SIXSEVEN_API_PROXY).
//   2. `npm run build:api` SIEMPRE (sin cachés).
//   3. API (`npm run start`) e interfaz (`npm run dev --workspace=@sixseven/options-ui`) con salida prefijada.
//   4. Si un proceso falla, no puede crearse o termina inesperadamente (aunque sea con código 0) se detiene el otro; Ctrl+C detiene ambos.
// Puerto de la interfaz: 5173 por defecto; `npm run dev -- --ui-port 5176` lo cambia SOLO como opción de desarrollo de este comando: se comprueba que esté
// libre y se pasa a Vite con sus argumentos (`--port N --strictPort`); vite.config.ts y el proxy no se modifican (el proxy sigue apuntando al API).
// Códigos de salida: 0 detención pedida por el usuario; 1 fallo; 2 comprobación previa o uso; 130 interrupción antes de iniciar los servicios.
// Cierre: se detiene el ÁRBOL de cada hijo aunque su proceso padre ya haya terminado. POSIX: SIGTERM al grupo de procesos, espera a que el grupo se vacíe
// (el API cierra ordenadamente) y SIGKILL al grupo tras el plazo. Windows: `taskkill /T /F` (terminación forzada: NO equivale a un cierre ordenado); si el
// padre ya terminó, se terminan por separado los procesos cuyo ParentProcessId es el del padre (los descendientes de segundo nivel de un padre ya muerto
// no se pueden localizar de forma fiable en Windows: limitación documentada). Si el propio orquestador se termina a la fuerza (p. ej. `kill -9`) el sistema
// no ejecuta sus manejadores y no se promete limpieza.
import fs from 'node:fs';
import net from 'node:net';
import path from 'node:path';
import { spawn, spawnSync } from 'node:child_process';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';

export const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
export const API_DIR = 'projects/rest-api/options_api';
export const UI_DIR = 'projects/frontend/options-ui';
export const UI_PORT = 5173;
export const DEFAULT_API_PORT = 3000;
export const GRACE_MS = 5000;
export const LOCAL_OPTIONS_BROKERS_DEV = 'ALPACA,WEBULL,IBKR';
/** Entorno de cada hijo. Solo desarrollo local PAPER: el API recibe LOCAL_OPTIONS_BROKERS con los tres brokers salvo que el usuario la defina (vacía = ninguno). */
export function childEnvFor(name, env) {
  return name === 'api' ? { ...env, LOCAL_OPTIONS_BROKERS: env.LOCAL_OPTIONS_BROKERS ?? LOCAL_OPTIONS_BROKERS_DEV } : env;
}
const LOOPBACK = new Set(['127.0.0.1', 'localhost', '::1', '[::1]']);
// eslint-disable-next-line no-control-regex
const stripAnsi = (s) => s.replace(/\u001b\[[0-9;]*m/g, '');
const dotenvOf = (root) => createRequire(path.join(root, API_DIR, 'package.json'))('dotenv');

/** PORT con la misma regla del API (appConfig.ts, envInteger): entero positivo sin ceros a la izquierda ni signo, 1–65535; vacío NO es el predeterminado. */
export function parsePort(raw) {
  if (raw === undefined) return { port: DEFAULT_API_PORT, valid: true };
  if (typeof raw === 'string' && /^[1-9]\d*$/.test(raw) && Number(raw) <= 65535) return { port: Number(raw), valid: true };
  return { port: undefined, valid: false };
}

/** Variables efectivas del API con la precedencia del código: entorno del proceso > options_api/.env > predeterminado. No se imprimen valores. */
export function resolveApiEnv(root, processEnv) {
  const file = path.join(root, API_DIR, '.env');
  const hasEnvFile = fs.existsSync(file);
  const fromFile = hasEnvFile ? dotenvOf(root).parse(fs.readFileSync(file)) : {};
  const pick = (k) => (processEnv[k] !== undefined ? processEnv[k] : fromFile[k]);
  const { port, valid } = parsePort(pick('PORT'));
  return { port, portValid: valid, host: pick('HOST') ?? '0.0.0.0', hasEnvFile };
}

/**
 * Destino del proxy de la interfaz con la precedencia de `loadEnv` de Vite en modo development: entorno del proceso >
 * .env.development.local > .env.development > .env.local > .env (carpeta del workspace) > predeterminado de vite.config.ts.
 */
export function resolveProxyTarget(root, processEnv) {
  if (processEnv.SIXSEVEN_API_PROXY) return processEnv.SIXSEVEN_API_PROXY;
  const dotenv = dotenvOf(root);
  for (const name of ['.env.development.local', '.env.development', '.env.local', '.env']) {
    const f = path.join(root, UI_DIR, name);
    if (fs.existsSync(f)) { const v = dotenv.parse(fs.readFileSync(f)).SIXSEVEN_API_PROXY; if (v) return v; }
  }
  return 'http://127.0.0.1:3000';
}

export function proxyPort(target) {
  try { const u = new URL(target); return u.port ? Number(u.port) : u.protocol === 'https:' ? 443 : 80; } catch { return undefined; }
}
/** Destino del proxy sin credenciales, ruta ni consulta (puede contener datos privados): solo protocolo, host y puerto. */
export function safeTarget(target) {
  try { const u = new URL(target); return `${u.protocol}//${u.host}`; } catch { return '(valor no interpretable)'; }
}

/** Advertencias que no bloquean y no modifican la configuración; nunca incluyen valores privados. */
export function configWarnings({ api, proxyTarget, processEnv = {} }) {
  const out = [];
  if (processEnv.SIXSEVEN_API_PROXY !== undefined) out.push('SIXSEVEN_API_PROXY está en el entorno del proceso: el API rechaza las variables SIXSEVEN_* desconocidas (CONFIG_INVALID). Defínala solo en projects/frontend/options-ui/.env y retírela del shell.');
  if (!LOOPBACK.has(api.host)) out.push(`HOST efectivo del API = ${api.host}: permite escuchar fuera de loopback (se conserva; el ejemplo usa 127.0.0.1).${api.hasEnvFile ? '' : ' No existe options_api/.env: se usan los valores predeterminados del código.'}`);
  if (api.port !== undefined && api.port !== DEFAULT_API_PORT && proxyPort(proxyTarget) !== api.port) out.push(`PORT=${api.port} pero el proxy de la interfaz apunta a ${safeTarget(proxyTarget)}: defina SIXSEVEN_API_PROXY=http://127.0.0.1:${api.port} en options-ui/.env (no se modifica automáticamente).`);
  return out;
}

export function checkVersions(nodeVersion, npmVersion) {
  const errors = []; const warnings = [];
  if (!/^24\./.test(nodeVersion)) errors.push(`Node ${nodeVersion}: el proyecto exige Node >=24 <25 (engines).`);
  if (npmVersion && !/^11\./.test(npmVersion)) warnings.push(`npm ${npmVersion}: el proyecto exige npm >=11 <12 (engines).`);
  return { errors, warnings };
}

export function parseViteUrl(line) { const m = /Local:\s+(https?:\/\/\S+)/.exec(stripAnsi(line)); return m ? m[1] : undefined; }

/** Opciones de `npm run dev -- ...`: solo `--ui-port N` (1–65535, sin ceros a la izquierda) y `--help`. */
export function parseArgs(argv) {
  const out = { uiPort: undefined, help: false, error: undefined };
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a === '--help') out.help = true;
    else if (a === '--ui-port' || a.startsWith('--ui-port=')) {
      const raw = a.includes('=') ? a.slice(a.indexOf('=') + 1) : argv[++i];
      if (typeof raw !== 'string' || !/^[1-9]\d*$/.test(raw) || Number(raw) > 65535) { out.error = '--ui-port exige un puerto entero entre 1 y 65535.'; return out; }
      out.uiPort = Number(raw);
    } else { out.error = `Argumento no reconocido: ${a.slice(0, 40)}`; return out; }
  }
  return out;
}

/** ¿Hay un servicio escuchando en el puerto? Conexión de prueba a IPv4 e IPv6 de loopback; no reserva el puerto. */
export function isPortInUse(port, timeoutMs = 800) {
  const probe = (host) => new Promise((resolve) => {
    const s = net.connect({ port, host }); let done = false;
    const end = (v) => { if (!done) { done = true; s.destroy(); resolve(v); } };
    s.setTimeout(timeoutMs, () => end(false)); s.on('connect', () => end(true)); s.on('error', () => end(false));
  });
  return Promise.all([probe('127.0.0.1'), probe('::1')]).then((r) => r.some(Boolean));
}

/** npm sin shell (válido en Windows): npm_execpath si existe; si no, el npm-cli.js junto a node. */
export function npmCommand(processEnv = process.env) {
  const exec = processEnv.npm_execpath;
  if (exec && fs.existsSync(exec) && /\.c?js$/.test(exec)) return { file: process.execPath, prefix: [exec] };
  const dir = path.dirname(process.execPath);
  for (const c of [path.join(dir, 'node_modules', 'npm', 'bin', 'npm-cli.js'), path.join(dir, '..', 'lib', 'node_modules', 'npm', 'bin', 'npm-cli.js')]) if (fs.existsSync(c)) return { file: process.execPath, prefix: [c] };
  return undefined;
}

/** Comandos existentes. `uiPort` distinto de 5173 se pasa a Vite con sus propios argumentos (`--port N --strictPort`). */
export function defaultCommands(root, processEnv = process.env, uiPort = UI_PORT) {
  const npm = npmCommand(processEnv);
  if (!npm) return undefined;
  const cmd = (...args) => ({ file: npm.file, args: [...npm.prefix, ...args], cwd: root });
  const ui = ['run', 'dev', '--workspace=@sixseven/options-ui', ...(uiPort !== UI_PORT ? ['--', '--port', String(uiPort), '--strictPort'] : [])];
  return { build: cmd('run', 'build:api'), api: cmd('run', 'start'), ui: cmd(...ui) };
}

const isWin = process.platform === 'win32';
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

/** Linux: ¿queda algún proceso vivo (no zombi) en el grupo? Otros POSIX: kill(-pgid, 0). */
function groupAlive(pgid) {
  if (process.platform === 'linux') {
    try {
      for (const d of fs.readdirSync('/proc')) {
        if (!/^\d+$/.test(d)) continue;
        let stat; try { stat = fs.readFileSync(`/proc/${d}/stat`, 'utf8'); } catch { continue; }
        const rest = stat.slice(stat.lastIndexOf(')') + 2).split(' '); // estado, ppid, pgrp, ...
        if (Number(rest[2]) === pgid && rest[0] !== 'Z') return true;
      }
      return false;
    } catch { /* sin /proc: cae al método genérico */ }
  }
  try { process.kill(-pgid, 0); return true; } catch { return false; }
}

function killTreeWindows(pid) {
  const r = spawnSync('taskkill', ['/pid', String(pid), '/T', '/F'], { stdio: 'ignore', windowsHide: true });
  if (r.status === 0) return;
  // El padre ya no existe: se terminan (con su árbol) los procesos que aún declaran ese ParentProcessId.
  const ps = spawnSync('powershell', ['-NoProfile', '-NonInteractive', '-Command', `Get-CimInstance Win32_Process -Filter 'ParentProcessId=${Number(pid)}' | ForEach-Object { $_.ProcessId }`], { encoding: 'utf8', windowsHide: true });
  for (const line of (ps.stdout ?? '').split(/\r?\n/)) { const child = Number(line.trim()); if (Number.isInteger(child) && child > 0) spawnSync('taskkill', ['/pid', String(child), '/T', '/F'], { stdio: 'ignore', windowsHide: true }); }
}

/** Detiene el árbol de un hijo AUNQUE su proceso padre ya haya terminado. Devuelve true si hubo que forzar tras el plazo. */
async function terminateTree(child, graceMs) {
  const pid = child.pid; if (!pid) return false;
  if (isWin) { killTreeWindows(pid); return false; }
  const send = (sig) => { try { process.kill(-pid, sig); } catch { /* grupo inexistente */ } };
  send('SIGTERM');
  const deadline = Date.now() + graceMs;
  while (groupAlive(pid) && Date.now() < deadline) await sleep(100);
  if (!groupAlive(pid)) return false;
  send('SIGKILL');
  const end = Date.now() + 3000; while (groupAlive(pid) && Date.now() < end) await sleep(100);
  return true;
}

/**
 * Orquestador. `deps` permite las pruebas: root, env, commands {build,api,ui}, probePort, health, graceMs, uiPort, log, versions.
 * @returns {Promise<number>} código de salida
 */
export async function main(argv = [], deps = {}) {
  const root = deps.root ?? ROOT; const env = deps.env ?? process.env; const log = deps.log ?? ((s) => process.stdout.write(`${s}\n`));
  const graceMs = deps.graceMs ?? GRACE_MS; const healthTimeoutMs = deps.healthTimeoutMs ?? 30000;
  const say = (s) => log(`[dev] ${s}`);
  const args = parseArgs(argv);
  if (args.help) { say('Uso: npm run dev [-- --ui-port N]   (compila el API con build:api y arranca API e interfaz; la interfaz usa 5173 salvo --ui-port; Ctrl+C detiene ambos)'); return 0; }
  if (args.error) { say(`ERROR: ${args.error}`); return 2; }
  const uiPort = args.uiPort ?? deps.uiPort ?? UI_PORT;

  // ---- 1. comprobaciones previas
  const v = deps.versions ?? { node: process.versions.node, npm: env.npm_config_user_agent?.match(/npm\/(\S+)/)?.[1] };
  const ver = checkVersions(v.node, v.npm); ver.warnings.forEach((w) => say(`AVISO: ${w}`));
  if (ver.errors.length) { ver.errors.forEach((e) => say(`ERROR: ${e}`)); return 2; }
  if (!fs.existsSync(path.join(root, 'node_modules'))) { say('ERROR: no existe node_modules. Ejecute `npm ci` en la raíz y vuelva a intentarlo.'); return 2; }
  const commands = deps.commands ?? defaultCommands(root, env, uiPort);
  if (!commands) { say('ERROR: no se encontró npm junto a Node; ejecute el comando con `npm run dev`.'); return 2; }
  const api = resolveApiEnv(root, env);
  const warnings = configWarnings({ api, proxyTarget: resolveProxyTarget(root, env), processEnv: env }); warnings.forEach((w) => say(`AVISO: ${w}`));
  if (!api.portValid) say('AVISO: PORT no es un entero válido (1–65535, sin ceros a la izquierda ni signo); el API informará la configuración inválida.');
  const probe = deps.probePort ?? isPortInUse;
  if (api.port !== undefined && await probe(api.port)) { say(`ERROR: el puerto ${api.port} del API está en uso. Libérelo o defina otro PORT (y SIXSEVEN_API_PROXY). No se finalizan procesos ajenos.`); return 2; }
  if (await probe(uiPort)) { say(`ERROR: el puerto ${uiPort} de la interfaz está en uso. ${args.uiPort ? 'Elija otro con --ui-port.' : 'Libérelo o elija otro con `npm run dev -- --ui-port N`; Vite lo movería en silencio a otro puerto.'} No se finalizan procesos ajenos.`); return 2; }

  // ---- ciclo de vida
  const children = new Set(); let stopping = false; let exitCode = 0; let interrupted = false; let settle; const finished = new Promise((r) => { settle = r; });
  const prefixed = (name, stream, onLine) => { let buf = ''; stream.on('data', (d) => { buf += d.toString(); let i; while ((i = buf.indexOf('\n')) >= 0) { const line = buf.slice(0, i).replace(/\r$/, ''); buf = buf.slice(i + 1); log(`[${name}] ${line}`); onLine?.(line); } }); stream.on('end', () => { if (buf) { log(`[${name}] ${buf}`); onLine?.(buf); } }); };
  const start = (name, cmd, onLine) => {
    const childEnv = childEnvFor(name, env);
    const child = spawn(cmd.file, cmd.args, { cwd: cmd.cwd ?? root, env: childEnv, stdio: ['ignore', 'pipe', 'pipe'], detached: true, windowsHide: true }); // grupo/consola propios: el Ctrl+C del usuario llega solo al orquestador, que detiene los árboles
    child.devName = name; children.add(child);
    prefixed(name, child.stdout, onLine); prefixed(name, child.stderr, onLine);
    child.exited = new Promise((resolve) => { let done = false; const end = (code, signal) => { if (!done) { done = true; resolve({ code, signal }); } }; child.on('exit', end); child.on('error', (e) => { say(`ERROR: no se pudo crear el proceso ${name}: ${e.message}`); end(-1, null); }); });
    return child;
  };
  const stopAll = async () => {
    const all = [...children];
    const forced = await Promise.all(all.map((c) => terminateTree(c, graceMs)));
    if (forced.some(Boolean)) say(`Plazo de cierre (${graceMs} ms) vencido: se forzó la detención de procesos que ignoraban la terminación.`);
    await Promise.race([Promise.all(all.map((c) => c.exited)), sleep(3000)]);
    children.clear();
  };
  const requestStop = (code, why) => { if (stopping) return; stopping = true; exitCode = code; if (why) say(why); settle(); };
  const onSignal = (sig) => () => { if (!stopping) interrupted = true; requestStop(0, `Detención solicitada (${sig}).`); };
  const handlers = ['SIGINT', 'SIGTERM', 'SIGHUP'].map((s) => [s, onSignal(s)]);
  if (deps.installSignals !== false) handlers.forEach(([s, h]) => process.on(s, h));
  const cleanupHandlers = () => handlers.forEach(([s, h]) => process.off(s, h));

  try {
    // ---- 2. compilación obligatoria
    say('Compilando el API con `npm run build:api` (siempre)…');
    const build = start('build', commands.build);
    const built = await Promise.race([build.exited.then((r) => ({ r })), finished.then(() => ({ interrupted: true }))]);
    if (built.interrupted) { await stopAll(); say('Compilación interrumpida: no se inició ningún proceso.'); return 130; }
    await terminateTree(build, graceMs); children.delete(build); // la compilación terminó: no se deja ningún descendiente suyo
    if (built.r.code !== 0) { say(`ERROR: la compilación falló (código ${built.r.code ?? built.r.signal}); no se inicia ningún proceso.`); return 1; }

    // ---- 3. procesos
    const apiChild = start('api', commands.api);
    let uiUrl;
    const uiChild = start('ui', commands.ui, (line) => { const u = parseViteUrl(line); if (u && !uiUrl) { uiUrl = u; say(`Interfaz: ${u}${u.includes(`:${uiPort}`) ? '' : ` (Vite usa otro puerto que el esperado ${uiPort}: otro proceso lo ocupó tras la comprobación)`}`); } });
    for (const c of [apiChild, uiChild]) c.exited.then(({ code, signal }) => { if (!stopping) requestStop(1, `El proceso ${c.devName} terminó inesperadamente (${signal ? `señal ${signal}` : `código ${code}`}); se detiene el otro y se limpian sus descendientes.`); });
    // sonda de salud acotada: solo confirma que el proceso del API responde
    if (api.port !== undefined) {
      const host = LOOPBACK.has(api.host) || api.host === '0.0.0.0' || api.host === '::' ? '127.0.0.1' : api.host;
      const url = `http://${host}:${api.port}/api/v1/health`;
      const deadline = Date.now() + healthTimeoutMs; let up = false;
      while (!stopping && Date.now() < deadline && !up) { up = await (deps.health ?? defaultHealth)(url); if (!up) await sleep(300); }
      if (up) say(`API en http://${host}:${api.port} responde UP (solo confirma que el proceso responde; no acredita persistencia, proveedores, brokers ni funcionalidad integral).`);
      else if (!stopping) requestStop(1, `ERROR: el API no respondió en ${healthTimeoutMs / 1000} s en ${url}.`);
    }
    if (!stopping) say('Ctrl+C detiene ambos procesos.');
    await finished;
    await stopAll();
    return interrupted ? 0 : exitCode;
  } finally { cleanupHandlers(); }
}

async function defaultHealth(url) {
  try { const r = await fetch(url, { signal: AbortSignal.timeout(1500) }); if (!r.ok) return false; const b = await r.json(); return b?.data?.status === 'UP'; } catch { return false; }
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  main(process.argv.slice(2)).then((code) => process.exit(code), (e) => { process.stderr.write(`[dev] ERROR interno: ${e.message}\n`); process.exit(1); });
}
