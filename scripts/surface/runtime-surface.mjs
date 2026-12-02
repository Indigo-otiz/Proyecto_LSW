// Comprobación EN EJECUCIÓN de la superficie pública (S1): rutas HTTP y exports de los módulos ya compilados.
// A diferencia de los hashes y declaraciones estáticas, importa los compilados (dist) y levanta el router real, de modo que detecta una ruta o un export
// añadido o retirado aunque las fuentes no hayan cambiado. No abre puertos, no consulta almacenes, no usa credenciales ni llamadas externas.
//
// Uso:  node scripts/surface/runtime-surface.mjs --check [fixture.json]     compara con el fixture versionado (por defecto, el de tests/surface)
//       node scripts/surface/runtime-surface.mjs --write fixture.json [--root DIR]   genera la referencia (solo sobre la BASE congelada)
// La referencia se deriva UNA vez de la base congelada (67da0c88); la candidata nunca se usa como su propia referencia.
import fs from 'node:fs';
import path from 'node:path';
import { createRequire } from 'node:module';
import { fileURLToPath, pathToFileURL } from 'node:url';

const DEFAULT_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..');
export const DEFAULT_FIXTURE = 'tests/surface/runtime-surface.fixture.json';
const DIST_ROOTS = ['projects/packages/contracts/dist', 'projects/packages/quant-core/dist', 'projects/rest-api/options_api/dist'];
const SERVER_ENTRY = 'projects/rest-api/options_api/dist/index.js'; // arranca el servidor al importarse: no se importa, solo se declara

const posix = (p) => p.split(path.sep).join('/');
function distModules(root) {
  const out = [];
  const walk = (dir) => { for (const e of fs.readdirSync(dir, { withFileTypes: true })) { const p = path.join(dir, e.name); if (e.isDirectory()) walk(p); else if (p.endsWith('.js')) out.push(posix(path.relative(root, p))); } };
  for (const d of DIST_ROOTS) {
    if (!fs.existsSync(path.join(root, d))) throw new Error(`Falta el compilado requerido: ${d} (ejecute npm run build)`);
    walk(path.join(root, d));
  }
  return out.filter((f) => f !== SERVER_ENTRY).sort();
}

/** Rutas reales: levanta createApp con el router v2 por defecto y recorre la pila; las rutas de los routers montados se resuelven con el montaje registrado. */
async function collectRoutes(root) {
  const require = createRequire(path.join(root, 'package.json'));
  const express = require('express');
  const mounts = new Map(); const originalUse = express.Router.prototype.use;
  express.Router.prototype.use = function wrappedUse(...args) {
    const mountPath = typeof args[0] === 'string' ? args[0] : '/';
    for (const fn of args.flat(Infinity)) if (typeof fn === 'function' && Array.isArray(fn.stack)) mounts.set(fn, mountPath);
    return originalUse.apply(this, args);
  };
  try {
    const dist = path.join(root, 'projects/rest-api/options_api/dist');
    const load = (f) => import(pathToFileURL(path.join(dist, f)).href);
    const [{ createApp }, { createDefaultV2Router }, { parseConfiguration }] = await Promise.all([load('app.js'), load('bootstrapV2.js'), load('config/configuration.js')]);
    const config = parseConfiguration({});
    const app = createApp(config, { healthService: { check: async () => ({}) }, v2Router: createDefaultV2Router(config) });
    const routes = [];
    const walk = (router, prefix) => {
      for (const layer of router.stack) {
        if (layer.route) for (const method of Object.keys(layer.route.methods)) routes.push(`${method.toUpperCase()} ${`${prefix}/${String(layer.route.path)}`.replace(/\/+/g, '/')}`);
        else if (Array.isArray(layer.handle?.stack)) { const m = mounts.get(layer.handle); walk(layer.handle, `${prefix}${m && m !== '/' ? m : ''}`); }
      }
    };
    walk(app.router, '');
    return [...new Set(routes)].sort();
  } finally { express.Router.prototype.use = originalUse; }
}

/** @returns {Promise<{format:number, routes:string[], exports:Record<string,string[]>}>} */
export async function collectRuntimeSurface(root = DEFAULT_ROOT) {
  const exportsByModule = {};
  for (const file of distModules(root)) {
    const ns = await import(pathToFileURL(path.join(root, file)).href);
    exportsByModule[file] = Object.keys(ns).sort();
  }
  return { format: 1, routes: await collectRoutes(root), exports: exportsByModule };
}

/** Diferencias nombradas entre dos superficies: añadido o retirado. */
export function diffSurface(expected, actual) {
  const out = [];
  const setDiff = (label, a, b, fem = false) => { const sa = new Set(a), sb = new Set(b); for (const x of b) if (!sa.has(x)) out.push(`${label} ${fem ? 'añadida' : 'añadido'}: ${x}`); for (const x of a) if (!sb.has(x)) out.push(`${label} ${fem ? 'retirada' : 'retirado'}: ${x}`); };
  setDiff('ruta', expected.routes, actual.routes, true);
  const mods = new Set([...Object.keys(expected.exports), ...Object.keys(actual.exports)]);
  for (const m of [...mods].sort()) {
    if (!(m in expected.exports)) out.push(`módulo añadido: ${m}`);
    else if (!(m in actual.exports)) out.push(`módulo retirado: ${m}`);
    else setDiff(`export de ${m}`, expected.exports[m], actual.exports[m]);
  }
  return out;
}

async function cli(argv) {
  const rootIdx = argv.indexOf('--root'); const root = rootIdx >= 0 ? path.resolve(argv[rootIdx + 1]) : DEFAULT_ROOT;
  if (argv.includes('--write')) {
    const file = argv[argv.indexOf('--write') + 1]; if (!file) throw new Error('Falta el archivo de salida');
    const surface = await collectRuntimeSurface(root);
    fs.mkdirSync(path.dirname(path.resolve(file)), { recursive: true });
    fs.writeFileSync(file, `${JSON.stringify(surface, null, 1)}\n`);
    console.log(`Superficie registrada: ${surface.routes.length} rutas, ${Object.keys(surface.exports).length} módulos, ${Object.values(surface.exports).reduce((n, x) => n + x.length, 0)} exports.`);
    return 0;
  }
  const idx = argv.indexOf('--check'); if (idx < 0) { console.error('Uso: --check [fixture] | --write archivo [--root DIR]'); return 2; }
  const fixture = path.resolve(root, argv[idx + 1] && !argv[idx + 1].startsWith('--') ? argv[idx + 1] : DEFAULT_FIXTURE);
  if (!fs.existsSync(fixture)) { console.error(`Falta el fixture de superficie: ${fixture}`); return 1; }
  const diffs = diffSurface(JSON.parse(fs.readFileSync(fixture, 'utf8')), await collectRuntimeSurface(root));
  if (diffs.length) { console.error(`La superficie en ejecución difiere del fixture (${diffs.length}):\n${diffs.join('\n')}`); return 1; }
  console.log('Superficie en ejecución conforme al fixture.');
  return 0;
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) cli(process.argv.slice(2)).then((c) => process.exit(c), (e) => { console.error(e.message); process.exit(1); });
