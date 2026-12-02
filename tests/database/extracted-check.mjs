// Ensayo de autonomia: extrae SOLO el instalador a un directorio sin Git, OpenSpec, agentes, documentacion ni instaladores historicos
// y lo ejecuta contra bases efimeras (variables INSTALLER_* de run-local.sh). Tambien ejecuta literalmente los ejemplos de --help.
// Salida: una linea por comprobacion (PASS/FAIL); codigo 1 si alguna falla.
import { spawnSync } from 'node:child_process';
import { cpSync, existsSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import pg from 'pg';
import { MongoClient } from 'mongodb';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..');
const { INSTALLER_PG_ADMIN_URL: PGA, INSTALLER_MONGO_ADMIN_URI: MGA } = process.env;
if (!PGA || !MGA) { console.error('Faltan INSTALLER_PG_ADMIN_URL / INSTALLER_MONGO_ADMIN_URI (use tests/database/run-local.sh).'); process.exit(2); }
let failed = 0;
const check = (name, ok, detail = '') => { console.log(`${ok ? 'PASS' : 'FAIL'}  ${name}${ok || !detail ? '' : ` -> ${detail}`}`); if (!ok) failed++; };

const X = mkdtempSync(path.join(os.tmpdir(), 'sx-extract-')); const APP = path.join(X, 'app');
cpSync(path.join(ROOT, 'database'), path.join(APP, 'database'), { recursive: true });
cpSync(path.join(ROOT, 'scripts/database'), path.join(APP, 'scripts/database'), { recursive: true });
const api = JSON.parse(readFileSync(path.join(ROOT, 'projects/rest-api/options_api/package.json'), 'utf8')).dependencies;
writeFileSync(path.join(APP, 'package.json'), JSON.stringify({ private: true, type: 'module', dependencies: { pg: api.pg, mongodb: api.mongodb } }));
const npm = spawnSync(process.platform === 'win32' ? 'npm.cmd' : 'npm', ['install', '--ignore-scripts', '--no-audit', '--no-fund'], { cwd: APP, encoding: 'utf8', shell: process.platform === 'win32' });
check('extraccion: dependencias del instalador (pg, mongodb) con npm --ignore-scripts', npm.status === 0, npm.stderr?.slice(0, 200));
const present = (n) => existsSync(path.join(APP, n));
check('extraccion: sin .git, openspec, AGENTS.md, docs, agentes ni instaladores historicos', ['.git', 'openspec', 'AGENTS.md', 'docs', '.agents', 'scripts/clean-install', 'projects', 'tests'].every((n) => !present(n)));

// Entorno aislado: sin Git ni herramientas en el PATH, sin .env ni variables PG*/MONGO* heredadas.
const run = (args, vars = {}, cwd = APP) => {
  const env = { PATH: path.dirname(process.execPath), ...(process.env.SystemRoot ? { SystemRoot: process.env.SystemRoot } : {}), ...vars };
  const r = spawnSync(process.execPath, [path.join(cwd, 'scripts/database/cli.mjs'), ...args], { cwd, env, encoding: 'utf8' });
  return { code: r.status, out: `${r.stdout}${r.stderr}` };
};
const noGit = spawnSync('git', ['--version'], { env: { PATH: path.dirname(process.execPath) }, encoding: 'utf8' });
check('entorno: Git y la CLI de OpenSpec no estan disponibles para el instalador', noGit.error !== undefined || noGit.status !== 0);

const suffix = Math.random().toString(16).slice(2, 8);
const pgName = `inst_ext_${suffix}`; const mgName = `inst_ext_${suffix}`;
const pgAdmin = new pg.Client({ connectionString: PGA }); await pgAdmin.connect();
await pgAdmin.query(`CREATE DATABASE ${pgName}`);
const pgUrl = PGA.replace(/\/[^/?]*(\?|$)/, `/${pgName}$1`);
const c0 = new pg.Client({ connectionString: pgUrl }); await c0.connect();
await c0.query('GRANT USAGE ON SCHEMA public TO anon, authenticated, service_role; ALTER DEFAULT PRIVILEGES IN SCHEMA public GRANT ALL ON TABLES TO anon, authenticated, service_role'); await c0.end();
const vars = { SIXSEVEN_INSTALL_PG_URL: pgUrl, SIXSEVEN_APP_PG_URL: pgUrl, MONGODB_URI: MGA, MONGODB_APP_URI: MGA };
const mongo = new MongoClient(MGA); await mongo.connect();
const emptyPg = async () => (await pgAdmin.query(`SELECT count(*)::int n FROM pg_class c JOIN pg_namespace s ON s.oid = c.relnamespace WHERE s.nspname IN ('public','sixseven_installation') AND c.relkind = 'r'`.replace('FROM pg_class c', `FROM pg_class c`))).rows[0].n;
const emptyPgDb = async () => { const c = new pg.Client({ connectionString: pgUrl }); await c.connect(); try { return (await c.query("SELECT count(*)::int n FROM pg_class c JOIN pg_namespace s ON s.oid = c.relnamespace WHERE s.nspname IN ('public','sixseven_installation') AND c.relkind = 'r'")).rows[0].n === 0; } finally { await c.end(); } };
const emptyMongo = async () => (await mongo.db(mgName).listCollections().toArray()).length === 0;

// 1) Ejemplos de --help, literalmente (Mongo apunta a la base desechable mediante la variable MONGODB_URI con --database sustituida solo en el nombre).
const help = run(['--help']).out;
const examples = help.split('\n').map((l) => l.trim()).filter((l) => l.startsWith('node scripts/database/cli.mjs '));
check(`ayuda: ${examples.length} ejemplos literales encontrados`, examples.length === 8);
for (const ex of examples) {
  const argv = ex.replace('node scripts/database/cli.mjs ', '').split(/\s+/).map((a) => (a === 'BASE_EXPLICITA' ? mgName : a));
  const r = run(argv, vars); const cmd = argv[0]; const writes = argv.includes('--write');
  const label = `ayuda: ${cmd} ${argv[argv.indexOf('--store') + 1]}${argv.includes('--allow-remote') ? ' --allow-remote' : ''}${writes ? ' --write' : ''}`;
  if (writes) check(`${label} con la huella de ejemplo se rechaza sin escribir`, r.code === 3 && /CONFIRMATION_MISMATCH|USAGE/.test(r.out), `${r.code} ${r.out.slice(0, 120)}`);
  else if (cmd === 'plan') check(`${label} planifica sin escribir`, r.code === 0 && /estado: EMPTY/.test(r.out), `${r.code} ${r.out.slice(0, 160)}`);
  else check(`${label} informa sin preparar (solo lectura)`, r.code === 1 && /resultado integral: FAIL/.test(r.out) && /estado: EMPTY/.test(r.out), `${r.code} ${r.out.slice(0, 160)}`);
}
check('ayuda: tras ejecutar todos los ejemplos ambas bases siguen vacias', (await emptyPgDb()) && (await emptyMongo()));

// 2) Recorrido del instalador autonomo: plan -> install -> verify -> reejecucion, por motor.
for (const [store, extra] of [['postgres', ['--url-env', 'SIXSEVEN_INSTALL_PG_URL']], [`mongo`, ['--url-env', 'MONGODB_URI', '--database', mgName]]]) {
  const plan = run(['plan', '--store', store, ...extra, '--json'], vars); const fp = JSON.parse(plan.out).plan.fingerprint;
  check(`${store}: plan conectado sin escribir y con huella`, plan.code === 0 && /^[0-9a-f]{16}$/.test(fp));
  const inst = run(['install', '--store', store, ...extra, '--write', '--confirm-target', fp], vars);
  check(`${store}: install con write y huella correcta`, inst.code === 0 && /"executed":true/.test(inst.out), inst.out.slice(0, 160));
  const ver = run(['verify', '--store', store, ...extra, ...(store === 'postgres' ? ['--app-url-env', 'SIXSEVEN_APP_PG_URL'] : [])], vars);
  // PostgreSQL se verifica con la cuenta de la aplicacion (integral PASS); MongoDB sin credencial de aplicacion es PARCIAL (codigo 5), nunca PASS integral.
  const wantIntegral = store === 'postgres' ? ['0', 'PASS'] : ['5', 'PARCIAL'];
  check(`${store}: verify estructural PASS e integral ${wantIntegral[1]} (codigo ${wantIntegral[0]})`, String(ver.code) === wantIntegral[0] && /resultado estructural: PASS/.test(ver.out) && new RegExp(`resultado integral: ${wantIntegral[1]}`).test(ver.out) && /estructura: PASS/.test(ver.out) && /semillas: PASS/.test(ver.out), ver.out.slice(0, 400));
  const again = run(['install', '--store', store, ...extra, '--write', '--confirm-target', fp], vars);
  check(`${store}: reejecucion es no-op`, again.code === 0 && /"noop":true/.test(again.out));
}
// 3) Archivo distribuido alterado y secreto centinela.
const sql = path.join(APP, 'database/postgres/001_initial.sql'); writeFileSync(sql, `${readFileSync(sql, 'utf8')}\n-- alterado`);
const tam = run(['plan', '--store', 'postgres', '--url-env', 'SIXSEVEN_INSTALL_PG_URL'], vars);
check('archivo alterado: rechazo nombrando el archivo, sin regenerar la referencia', tam.code === 3 && /database\/postgres\/001_initial\.sql/.test(tam.out) && !/\u0000/.test(tam.out));
const sentinel = run(['plan', '--store', 'postgres', '--url-env', 'U'], { U: 'postgres://usuario:SECRETO-CENTINELA-XYZ@127.0.0.1:1/inst_x' });
check('secreto centinela: no aparece en la salida', !/SECRETO-CENTINELA-XYZ/.test(sentinel.out) && sentinel.code !== 0);

await pgAdmin.query(`DROP DATABASE IF EXISTS ${pgName} WITH (FORCE)`); await pgAdmin.end();
await mongo.db(mgName).dropDatabase(); await mongo.close();
rmSync(X, { recursive: true, force: true });
console.log(failed ? `\n${failed} comprobacion(es) FALLARON` : '\nTodas las comprobaciones de la extraccion PASARON');
process.exit(failed ? 1 : 0);
