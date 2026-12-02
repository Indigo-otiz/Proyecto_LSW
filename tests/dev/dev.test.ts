// `npm run dev` (scripts/dev.mjs): helpers puros y orquestador real con servicios simulados. Sin Git, OpenSpec, bases ni credenciales.
// Windows y POSIX: la interrupción real por señal solo se prueba en POSIX; en Windows se emula con los mismos manejadores (ver harness.mjs).
import fs from 'node:fs';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { spawn } from 'node:child_process';
import { afterEach, describe, expect, it, vi } from 'vitest';
// @ts-expect-error módulo .mjs sin tipos
import { ROOT, checkVersions, configWarnings, defaultCommands, main, npmCommand, parseArgs, parsePort, parseViteUrl, proxyPort, resolveApiEnv, resolveProxyTarget, safeTarget } from '../../scripts/dev.mjs';

vi.setConfig({ testTimeout: 60000, hookTimeout: 60000 });
const HARNESS = path.join(__dirname, 'fixtures', 'harness.mjs');
const free = () => new Promise<number>((resolve) => { const s = net.createServer(); s.listen(0, '127.0.0.1', () => { const p = (s.address() as net.AddressInfo).port; s.close(() => resolve(p)); }); });
// Un zombi (terminado y pendiente de que su padre lo recoja; p. ej. con PID 1 sin init en un contenedor) no es un proceso vivo.
const alive = (pid: number) => { try { process.kill(pid, 0); } catch { return false; } try { return !/^\d+ \(.*\) Z/.test(fs.readFileSync(`/proc/${pid}/stat`, 'utf8')); } catch { return true; } };
const tmp = () => fs.mkdtempSync(path.join(os.tmpdir(), 'sx-dev-'));
const pids = (file: string) => (fs.existsSync(file) ? fs.readFileSync(file, 'utf8').split('\n').filter(Boolean).map((l) => ({ label: l.split(' ')[0], pid: Number(l.split(' ')[1]) })) : []);
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
const waitFor = async (cond: () => boolean, ms = 15000) => { const end = Date.now() + ms; while (Date.now() < end) { if (cond()) return true; await sleep(100); } return false; };

interface Run { code: number | null; out: string; pidfile: string; ports: { api: number; ui: number }; child: ReturnType<typeof spawn> }
async function launch(extra: Record<string, unknown> = {}, ports?: { api: number; ui: number }): Promise<Run> {
  const p = ports ?? { api: await free(), ui: await free() };
  const pidfile = path.join(tmp(), 'pids.txt');
  const child = spawn(process.execPath, [HARNESS, JSON.stringify({ api: p.api, ui: p.ui, pidfile, ...extra })], { stdio: ['ignore', 'pipe', 'pipe'] });
  const run: Run = { code: null, out: '', pidfile, ports: p, child };
  child.stdout.on('data', (d) => { run.out += d; }); child.stderr.on('data', (d) => { run.out += d; });
  (run as unknown as { done: Promise<void> }).done = new Promise((r) => child.on('exit', (c) => { run.code = c; r(); }));
  return run;
}
const finish = async (r: Run) => { await (r as unknown as { done: Promise<void> }).done; return r; };
const allDead = async (r: Run) => waitFor(() => pids(r.pidfile).every((x) => !alive(x.pid)), 8000);
const fetchJson = async (url: string) => (await fetch(url, { signal: AbortSignal.timeout(3000) })).json();
const running: Run[] = [];
afterEach(() => { for (const r of running.splice(0)) { r.child.kill('SIGKILL'); for (const x of pids(r.pidfile)) { try { process.kill(x.pid, 'SIGKILL'); } catch { /* ya terminó */ } } } });
const start = async (extra?: Record<string, unknown>, ports?: { api: number; ui: number }) => { const r = await launch(extra, ports); running.push(r); return r; };

describe('helpers puros', () => {
  it('PORT efectivo con la precedencia del API: proceso > options_api/.env > 3000, y coincide con parseConfiguration', async () => {
    const c = await import('../../projects/rest-api/options_api/dist/config/configuration.js');
    const root = tmp(); fs.mkdirSync(path.join(root, 'projects/rest-api/options_api'), { recursive: true });
    fs.writeFileSync(path.join(root, 'projects/rest-api/options_api/package.json'), '{}');
    // dotenv se resuelve desde el workspace real del API: se enlaza el root de pruebas a él
    fs.symlinkSync(path.join(ROOT, 'node_modules'), path.join(root, 'node_modules'), 'junction');
    expect(resolveApiEnv(root, {})).toMatchObject({ port: 3000, host: '0.0.0.0', hasEnvFile: false });
    fs.writeFileSync(path.join(root, 'projects/rest-api/options_api/.env'), 'PORT=4100\nHOST=127.0.0.1\n');
    expect(resolveApiEnv(root, {})).toMatchObject({ port: 4100, host: '127.0.0.1', hasEnvFile: true });
    expect(resolveApiEnv(root, { PORT: '4200' }).port).toBe(4200);
    for (const [env, expected] of [[{}, 3000], [{ PORT: '4100' }, 4100]] as const) expect(c.parseConfiguration(env).port).toBe(expected);
    expect(resolveApiEnv(root, { PORT: 'abc' }).port).toBeUndefined();
    fs.rmSync(path.join(root, 'node_modules'), { recursive: true, force: true });
  });
  it('PORT: la misma regla que el API (appConfig.ts) para vacío, cero, fuera de rango y formatos inválidos', async () => {
    const c = await import('../../projects/rest-api/options_api/dist/config/configuration.js');
    const values = [undefined, '', '0', '1', '3000', '65535', '65536', '-1', '3000.5', ' 3000', '3000 ', '3e3', '0x10', '03000', 'abc', '+3000', '99999999999999999999'];
    for (const v of values) {
      let api: number | undefined; try { api = c.parseConfiguration(v === undefined ? {} : { PORT: v }).port; } catch { api = undefined; }
      const mine = parsePort(v);
      expect(mine.port, `PORT=${JSON.stringify(v)}`).toBe(api); expect(mine.valid, `PORT=${JSON.stringify(v)}`).toBe(api !== undefined);
    }
  });
  it('--ui-port: puerto entero 1–65535 sin ceros a la izquierda; --ui-port=N y --help; argumentos desconocidos se rechazan', () => {
    expect(parseArgs([])).toMatchObject({ uiPort: undefined, error: undefined });
    expect(parseArgs(['--ui-port', '5176']).uiPort).toBe(5176); expect(parseArgs(['--ui-port=5177']).uiPort).toBe(5177); expect(parseArgs(['--help']).help).toBe(true);
    for (const bad of [['--ui-port'], ['--ui-port', '0'], ['--ui-port', '65536'], ['--ui-port', 'abc'], ['--ui-port', '05176'], ['--ui-port', '-1'], ['--ui-port=']]) expect(parseArgs(bad).error, JSON.stringify(bad)).toBeTruthy();
    expect(parseArgs(['--otra']).error).toContain('--otra');
  });
  it('puerto configurable: 5173 predeterminado sin argumentos de Vite; otro puerto se pasa con --port y --strictPort; el proxy y la configuración no se tocan', () => {
    const exec = path.join(tmp(), 'npm-cli.js'); fs.writeFileSync(exec, '');
    expect(defaultCommands('/r', { npm_execpath: exec }).ui.args).toEqual([exec, 'run', 'dev', '--workspace=@sixseven/options-ui']);
    expect(defaultCommands('/r', { npm_execpath: exec }, 5176).ui.args).toEqual([exec, 'run', 'dev', '--workspace=@sixseven/options-ui', '--', '--port', '5176', '--strictPort']);
    expect(defaultCommands('/r', { npm_execpath: exec }, 5176).api.args).toEqual([exec, 'run', 'start']);
    const vite = fs.readFileSync(path.join(ROOT, 'projects/frontend/options-ui/vite.config.ts'), 'utf8');
    expect(vite).toContain('port:5173'); expect(vite).toContain('SIXSEVEN_API_PROXY');
  });
  it('el proxy sigue la precedencia de loadEnv de Vite en development: proceso > .env.development.local > .env.development > .env.local > .env', () => {
    const root = tmp(); fs.mkdirSync(path.join(root, 'projects/frontend/options-ui'), { recursive: true }); fs.mkdirSync(path.join(root, 'projects/rest-api/options_api'), { recursive: true });
    fs.writeFileSync(path.join(root, 'projects/rest-api/options_api/package.json'), '{}'); fs.symlinkSync(path.join(ROOT, 'node_modules'), path.join(root, 'node_modules'), 'junction');
    const w = (n: string, port: number) => fs.writeFileSync(path.join(root, 'projects/frontend/options-ui', n), `SIXSEVEN_API_PROXY=http://127.0.0.1:${port}\n`);
    w('.env', 4001); expect(proxyPort(resolveProxyTarget(root, {}))).toBe(4001);
    w('.env.local', 4002); expect(proxyPort(resolveProxyTarget(root, {}))).toBe(4002);
    w('.env.development', 4003); expect(proxyPort(resolveProxyTarget(root, {}))).toBe(4003);
    w('.env.development.local', 4004); expect(proxyPort(resolveProxyTarget(root, {}))).toBe(4004);
    expect(proxyPort(resolveProxyTarget(root, { SIXSEVEN_API_PROXY: 'http://127.0.0.1:4005' }))).toBe(4005);
    fs.rmSync(path.join(root, 'node_modules'), { recursive: true, force: true });
  });
  it('los mensajes no imprimen valores privados de PORT, del proxy ni de URL inválidas', async () => {
    const lines: string[] = [];
    const code = await main([], { env: { ...process.env, PORT: 'pw-SECRETO', SIXSEVEN_API_PROXY: 'http://usuario:CLAVE-SECRETA@127.0.0.1:4100/ruta?token=XYZ' }, log: (s: string) => lines.push(s), probePort: async () => true, installSignals: false, commands: { build: { file: process.execPath, args: [] }, api: { file: process.execPath, args: [] }, ui: { file: process.execPath, args: [] } } });
    const text = lines.join('\n');
    expect(code).toBe(2); expect(text).toContain('PORT no es un entero válido'); expect(text).not.toMatch(/SECRETO|CLAVE|XYZ|usuario/);
    expect(safeTarget('http://usuario:CLAVE@127.0.0.1:4100/ruta?token=XYZ')).toBe('http://127.0.0.1:4100'); expect(safeTarget('no es url')).toBe('(valor no interpretable)');
    const w = configWarnings({ api: { host: '127.0.0.1', port: 4100, hasEnvFile: true }, proxyTarget: 'http://usuario:CLAVE@127.0.0.1:3000/x?t=1' });
    expect(w.join(' ')).not.toMatch(/CLAVE|usuario|t=1/);
  });
  it('el proxy efectivo sale del proceso, de .env.local, de .env o del predeterminado de vite.config', () => {
    const root = tmp(); fs.mkdirSync(path.join(root, 'projects/frontend/options-ui'), { recursive: true }); fs.mkdirSync(path.join(root, 'projects/rest-api/options_api'), { recursive: true });
    fs.writeFileSync(path.join(root, 'projects/rest-api/options_api/package.json'), '{}'); fs.symlinkSync(path.join(ROOT, 'node_modules'), path.join(root, 'node_modules'), 'junction');
    expect(resolveProxyTarget(root, {})).toBe('http://127.0.0.1:3000');
    fs.writeFileSync(path.join(root, 'projects/frontend/options-ui/.env'), 'SIXSEVEN_API_PROXY=http://127.0.0.1:4100\n');
    expect(resolveProxyTarget(root, {})).toBe('http://127.0.0.1:4100');
    expect(resolveProxyTarget(root, { SIXSEVEN_API_PROXY: 'http://127.0.0.1:4300' })).toBe('http://127.0.0.1:4300');
    expect(proxyPort('http://127.0.0.1:4100')).toBe(4100); expect(proxyPort('https://x.example')).toBe(443); expect(proxyPort('no es una url')).toBeUndefined();
    fs.rmSync(path.join(root, 'node_modules'), { recursive: true, force: true });
  });
  it('advierte HOST fuera de loopback y PORT sin proxy coincidente, sin modificarlos', () => {
    expect(configWarnings({ api: { host: '0.0.0.0', port: 3000, hasEnvFile: false }, proxyTarget: 'http://127.0.0.1:3000' })).toHaveLength(1);
    expect(configWarnings({ api: { host: '127.0.0.1', port: 3000, hasEnvFile: true }, proxyTarget: 'http://127.0.0.1:3000' })).toEqual([]);
    const w = configWarnings({ api: { host: '127.0.0.1', port: 4100, hasEnvFile: true }, proxyTarget: 'http://127.0.0.1:3000' });
    expect(w).toHaveLength(1); expect(w[0]).toContain('SIXSEVEN_API_PROXY=http://127.0.0.1:4100');
    expect(configWarnings({ api: { host: '127.0.0.1', port: 4100, hasEnvFile: true }, proxyTarget: 'http://127.0.0.1:4100' })).toEqual([]);
    // el API rechaza SIXSEVEN_* desconocidas: la variable del proxy no debe estar en el entorno del proceso
    const proc = configWarnings({ api: { host: '127.0.0.1', port: 3000, hasEnvFile: true }, proxyTarget: 'http://127.0.0.1:3000', processEnv: { SIXSEVEN_API_PROXY: 'http://127.0.0.1:3000' } });
    expect(proc).toHaveLength(1); expect(proc[0]).toContain('options-ui/.env');
  });
  it('versiones: Node fuera de engines bloquea; npm distinto solo avisa', () => {
    expect(checkVersions('24.21.0', '11.0.0')).toEqual({ errors: [], warnings: [] });
    expect(checkVersions('22.1.0', '11.0.0').errors).toHaveLength(1);
    expect(checkVersions('24.0.0', '10.9.0')).toMatchObject({ errors: [], warnings: [expect.stringContaining('npm 10.9.0')] });
  });
  it('lee la dirección efectiva que imprime Vite, con o sin colores', () => {
    expect(parseViteUrl('  \u001b[32m➜\u001b[39m  \u001b[1mLocal\u001b[22m:   \u001b[36mhttp://localhost:\u001b[1m5174\u001b[22m/\u001b[39m')).toBe('http://localhost:5174/');
    expect(parseViteUrl('otra línea')).toBeUndefined();
  });
  it('los comandos son los existentes y se lanzan sin shell con npm_execpath', () => {
    const exec = path.join(tmp(), 'npm-cli.js'); fs.writeFileSync(exec, '');
    expect(npmCommand({ npm_execpath: exec })).toEqual({ file: process.execPath, prefix: [exec] });
    const c = defaultCommands('/r', { npm_execpath: exec });
    expect(c.build.args).toEqual([exec, 'run', 'build:api']); expect(c.api.args).toEqual([exec, 'run', 'start']); expect(c.ui.args).toEqual([exec, 'run', 'dev', '--workspace=@sixseven/options-ui']);
  });
  it('package.json solo añade scripts.dev y el lockfile no cambia por C4', () => {
    const pkg = JSON.parse(fs.readFileSync(path.join(ROOT, 'package.json'), 'utf8'));
    expect(pkg.scripts.dev).toBe('node scripts/dev.mjs'); expect(pkg.scripts.start).toBe('npm run start --workspace=@sixseven/options-api'); expect(pkg.scripts['build:api']).toContain('@sixseven/options-api');
    expect(Object.keys(pkg.scripts).filter((k) => k.startsWith('db:')).sort()).toEqual(['db:install', 'db:plan', 'db:resume', 'db:status', 'db:verify']);
    expect(fs.readFileSync(path.join(ROOT, 'scripts/dev.mjs'), 'utf8')).not.toMatch(/db:|scripts\/database|git |openspec|INSTALL_/i);
  });
});

describe('orquestador con servicios simulados', () => {
  it('inicia API e interfaz, informa direcciones efectivas y la sonda UP no acredita funcionalidad; detiene ambos árboles sin huérfanos', async () => {
    const r = await start({ apiArgs: ['--grandchild'], uiArgs: ['--grandchild'] });
    expect(await waitFor(() => r.out.includes('Ctrl+C detiene ambos'))).toBe(true);
    expect(r.out).toContain(`Interfaz: http://localhost:${r.ports.ui}/`); expect(r.out).toContain('responde UP'); expect(r.out).toContain('no acredita persistencia, proveedores, brokers ni funcionalidad integral');
    expect(r.out).toMatch(/\[api\] .*START/); expect(r.out).toContain('[build] compilando');
    expect(pids(r.pidfile).length).toBeGreaterThanOrEqual(5); // build, api, descendiente, ui, descendiente
    expect((await fetchJson(`http://127.0.0.1:${r.ports.api}/api/v1/health`)).data.status).toBe('UP');
    // Señal real solo en POSIX: en Windows no existen señales POSIX entre procesos (la interrupción se prueba con el arnés en la prueba siguiente).
    if (process.platform === 'win32') return;
    r.child.kill('SIGINT');
    await finish(r);
    expect(r.code).toBe(0); expect(await allDead(r)).toBe(true);
  });
  it('interrupción del usuario (manejadores reales): código 0, puertos liberados y ningún PID vivo, incluidos descendientes', async () => {
    const r = await start({ apiArgs: ['--grandchild'], uiArgs: ['--grandchild'], selfStopMs: 2500 });
    await finish(r);
    expect(r.code).toBe(0); expect(r.out).toContain('Detención solicitada (SIGINT)');
    expect(await allDead(r)).toBe(true);
    const { api, ui } = r.ports;
    for (const port of [api, ui]) expect(await new Promise((res) => { const s = net.connect({ port, host: '127.0.0.1' }); s.on('connect', () => { s.destroy(); res(true); }); s.on('error', () => res(false)); })).toBe(false);
  });
  it('si el API termina con fallo se detiene la interfaz y el código es 1', async () => {
    const r = await finish(await start({ apiArgs: ['--exit-code', '3', '--exit-after', '600'] }));
    expect(r.code).toBe(1); expect(r.out).toContain('El proceso api terminó inesperadamente'); expect(await allDead(r)).toBe(true);
  });
  it('si la interfaz termina inesperadamente aunque devuelva 0 se detiene el API y el código es 1', async () => {
    const r = await finish(await start({ uiArgs: ['--exit-code', '0', '--exit-after', '600'] }));
    expect(r.code).toBe(1); expect(r.out).toContain('El proceso ui terminó inesperadamente (código 0)'); expect(await allDead(r)).toBe(true);
  });
  it('si no puede crearse un hijo se informa, se detiene el otro y el código es 1', async () => {
    const r = await finish(await start({ missingApi: true }));
    expect(r.code).toBe(1); expect(r.out).toMatch(/no se pudo crear el proceso api/); expect(await allDead(r)).toBe(true);
  });
  it('una compilación fallida no inicia ningún proceso', async () => {
    const r = await finish(await start({ buildArgs: ['--exit-code', '2'] }));
    expect(r.code).toBe(1); expect(r.out).toContain('la compilación falló');
    expect(pids(r.pidfile).map((x) => x.label)).toEqual(['build']);
  });
  it('la interrupción durante la compilación termina el proceso de compilación y no inicia nada (código 130)', async () => {
    const r = await finish(await start({ buildArgs: ['--sleep', '--grandchild'], selfStopMs: 1500 }));
    expect(r.code).toBe(130); expect(r.out).toContain('Compilación interrumpida');
    expect(pids(r.pidfile).map((x) => x.label)).not.toContain('api'); expect(await allDead(r)).toBe(true);
  });
  it('vencido el plazo se fuerza la detención de un hijo que ignora la terminación', async () => {
    const r = await start({ apiArgs: ['--ignore-term', '--grandchild'], graceMs: 800, selfStopMs: 2500 });
    await finish(r);
    expect(r.code).toBe(0); expect(await allDead(r)).toBe(true);
    if (process.platform !== 'win32') expect(r.out).toContain('Plazo de cierre (800 ms) vencido');
  });
  it('si otro proceso ocupa el puerto tras la comprobación previa se informa la dirección efectiva de Vite, sin cambiar su configuración', async () => {
    const ports = { api: await free(), ui: await free() }; const other = await free();
    const r = await start({ uiArgs: ['--announce-port', String(other)], selfStopMs: 2500 }, ports);
    await finish(r);
    expect(r.out).toContain(`Interfaz: http://localhost:${other}/`); expect(r.out).toContain('otro proceso lo ocupó tras la comprobación'); expect(r.code).toBe(0);
  });
  it('un hijo que termina inesperadamente y deja descendientes: se limpia todo su árbol aunque el padre ya haya terminado', async () => {
    const r = await finish(await start({ apiArgs: ['--grandchild', '--exit-code', '3', '--exit-after', '600'] }));
    expect(r.code).toBe(1); expect(r.out).toContain('se limpian sus descendientes');
    const desc = pids(r.pidfile).find((x) => x.label === 'api-descendiente'); expect(desc).toBeTruthy();
    expect(await allDead(r)).toBe(true);
  });
  it('un descendiente que ignora SIGTERM aunque su padre termine bien: no se da el árbol por finalizado y se fuerza tras el plazo', async () => {
    const r = await finish(await start({ apiArgs: ['--grandchild-ignore-term', '--exit-code', '0', '--exit-after', '600'], graceMs: 800 }));
    expect(r.code).toBe(1); expect(pids(r.pidfile).some((x) => x.label === 'api-descendiente-sordo')).toBe(true);
    expect(await allDead(r)).toBe(true);
    if (process.platform !== 'win32') expect(r.out).toContain('Plazo de cierre (800 ms) vencido');
  });
  it('--ui-port prevalece sobre el puerto predeterminado, se comprueba y se informa la dirección efectiva', async () => {
    const busy = net.createServer(); const occupied = await new Promise<number>((res) => busy.listen(0, '127.0.0.1', () => res((busy.address() as net.AddressInfo).port)));
    try {
      const chosen = await free();
      // deps.uiPort (puerto ocupado) queda anulado por --ui-port: se comprueba y se usa el solicitado, y la interfaz simulada escucha ahí
      const r = await start({ argv: ['--ui-port', String(chosen)], depsUiPort: occupied, selfStopMs: 2500 }, { api: await free(), ui: chosen });
      await finish(r);
      expect(r.code).toBe(0); expect(r.out).not.toContain('de la interfaz está en uso'); expect(r.out).toContain(`Interfaz: http://localhost:${chosen}/`);
      const busyRun = await finish(await start({ argv: ['--ui-port', String(occupied)] }, { api: await free(), ui: await free() }));
      expect(busyRun.code).toBe(2); expect(busyRun.out).toContain(`el puerto ${occupied} de la interfaz está en uso`); expect(busyRun.out).toContain('Elija otro con --ui-port'); expect(pids(busyRun.pidfile)).toEqual([]);
      const invalid = await finish(await start({ argv: ['--ui-port', '70000'] }));
      expect(invalid.code).toBe(2); expect(invalid.out).toContain('--ui-port exige un puerto entero');
    } finally { busy.close(); }
  });
  it('un puerto ocupado se informa antes de iniciar y no se finaliza nada ajeno', async () => {
    const busy = net.createServer(); const port = await new Promise<number>((res) => busy.listen(0, '127.0.0.1', () => res((busy.address() as net.AddressInfo).port)));
    try {
      const r = await finish(await start({}, { api: port, ui: await free() }));
      expect(r.code).toBe(2); expect(r.out).toContain(`el puerto ${port} del API está en uso`); expect(pids(r.pidfile)).toEqual([]);
      const u = await finish(await start({}, { api: await free(), ui: port }));
      expect(u.code).toBe(2); expect(u.out).toContain(`el puerto ${port} de la interfaz está en uso`); expect(pids(u.pidfile)).toEqual([]);
      expect(busy.listening).toBe(true);
    } finally { busy.close(); }
  });
  it('si el API no responde a la sonda en el plazo acotado se detiene todo con código 1', async () => {
    const r = await finish(await start({ apiArgs: ['--no-health'], healthTimeoutMs: 1200 }));
    expect(r.code).toBe(1); expect(r.out).toContain('el API no respondió'); expect(await allDead(r)).toBe(true);
  });
});
