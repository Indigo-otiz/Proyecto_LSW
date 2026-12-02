#!/usr/bin/env node
// CLI del instalador de bases de datos. Un motor por invocacion; secretos solo por variables de entorno nombradas.
import { pathToFileURL } from 'node:url';
import { InstallError, redact, validateTarget } from './target.mjs';
import { loadPackage, planFingerprint } from './manifest.mjs';
import { installPg, openPg, planPg, verifyPg } from './postgres.mjs';
import { installMongo, openMongo, planMongo, verifyMongo } from './mongo.mjs';

const COMMANDS = ['plan', 'install', 'resume', 'verify', 'status'];
const VALUE_FLAGS = ['--store', '--url-env', '--uri-env', '--database', '--confirm-target', '--app-url-env', '--app-uri-env', '--release-stale-lock'];
const BOOL_FLAGS = ['--allow-remote', '--write', '--json', '--help'];

export const HELP = `Instalador de bases de datos SIXSEVEN (version 1.0.0)

Uso: node scripts/database/cli.mjs <plan|install|resume|verify|status> --store <postgres|mongo> --url-env <VARIABLE> [opciones]

Los secretos se leen SOLO de variables de entorno con nombre explicito; nunca de argumentos ni de archivos .env. Un motor por invocacion.
plan, verify y status son de solo lectura. install y resume sin --write solo planifican.

Sandbox local desechable (base inst_/ci_/api_/dep_*, 127.0.0.1 y marcador sixseven_local_sandbox en el servidor):
  node scripts/database/cli.mjs plan --store postgres --url-env SIXSEVEN_INSTALL_PG_URL
  node scripts/database/cli.mjs install --store postgres --url-env SIXSEVEN_INSTALL_PG_URL --write --confirm-target HUELLA_DEL_PLAN

Destino remoto: TODOS los parametros son obligatorios; sin --allow-remote se rechaza antes de conectar.
  node scripts/database/cli.mjs plan --store mongo --url-env MONGODB_URI --database BASE_EXPLICITA --allow-remote
  node scripts/database/cli.mjs install --store mongo --url-env MONGODB_URI --database BASE_EXPLICITA --allow-remote --write --confirm-target HUELLA_DEL_PLAN
  node scripts/database/cli.mjs resume --store mongo --url-env MONGODB_URI --database BASE_EXPLICITA --allow-remote --write --confirm-target HUELLA_DEL_PLAN
  node scripts/database/cli.mjs install --store postgres --url-env SIXSEVEN_INSTALL_PG_URL --allow-remote --write --confirm-target HUELLA_DEL_PLAN
  PostgreSQL remoto exige sslmode=verify-full; MongoDB remoto exige TLS. --allow-remote no sustituye la autorizacion humana del entorno.

Verificacion por planos (credenciales de la aplicacion distintas de la administrativa):
  node scripts/database/cli.mjs verify --store postgres --url-env SIXSEVEN_INSTALL_PG_URL --app-url-env SIXSEVEN_APP_PG_URL --allow-remote
  node scripts/database/cli.mjs verify --store mongo --url-env MONGODB_URI --database BASE_EXPLICITA --app-uri-env MONGODB_APP_URI --allow-remote
  Un plano sin credencial se informa NO VERIFICADO; la cuenta administrativa no acredita que la aplicacion pueda operar.

Recuperacion:
  Instalacion parcial reconocida (mismos checksums): resume --write --confirm-target <huella>.
  Bloqueo huerfano de MongoDB: resume ... --release-stale-lock <runId>. El runId solo identifica el bloqueo; NO demuestra que la ejecucion termino. Se rechaza (LOCK_ACTIVE) si el
  bloqueo registra actividad en los ultimos 60 s y solo se libera con el destino reconocido y parcial; el operador debe comprobar antes que el proceso ya no existe. Nunca se libera sola.
  Si faltan semillas requeridas antes de cerrar (SEEDS_MISSING), el instalador se detiene sin restaurarlas ni declarar COMPLETE.
  Base con objetos previos, registro historico, version futura o checksum distinto: se rechaza sin escribir ni reparar.

Codigos de salida: 0 correcto (en verify/status: resultado integral PASS); 1 resultado integral FAIL (fallo estructural, de semillas o de un plano);
  2 uso incorrecto; 3 destino o paquete rechazado (sin escribir); 4 error interno; 5 resultado integral PARCIAL (la estructura y las semillas son correctas
  pero algun plano de seguridad quedo NO VERIFICADO por falta de credenciales: no es una validacion integral).

Opciones: --store, --url-env, --uri-env (alias), --database (obligatoria en MongoDB), --allow-remote, --write, --confirm-target,
          --app-url-env, --app-uri-env, --release-stale-lock, --json, --help.
Limites: el instalador no crea ni modifica usuarios, roles ni credenciales, no copia datos y no acredita seguridad de produccion.
Para MongoDB use una cuenta de aplicacion limitada a su base (find/insert/update/remove); verify la comprueba.
`;

export function parseArgs(argv) {
  const [command, ...rest] = argv; const o = { command, flags: {} };
  for (let i = 0; i < rest.length; i++) {
    const a = rest[i];
    if (BOOL_FLAGS.includes(a)) { o.flags[a.slice(2)] = true; continue; }
    if (VALUE_FLAGS.includes(a)) { const v = rest[++i]; if (v === undefined || v.startsWith('--')) throw new InstallError('USAGE', `Falta el valor de ${a}.`); o.flags[a.slice(2)] = v; continue; }
    throw new InstallError('USAGE', `Opcion desconocida: ${a.slice(0, 30)}.`);
  }
  return o;
}

function render(report, json) {
  if (json) return JSON.stringify(report, null, 2);
  const L = [];
  const section = (name, s) => { if (!s) return; L.push(`${name}: ${s.status}`); for (const f of s.findings ?? []) L.push(`  - ${f}`); };
  if (report.plan) { const p = report.plan; L.push(`destino: ${report.target}`, `estado: ${p.state}`, `huella del plan: ${p.fingerprint}`); for (const a of p.actions ?? []) L.push(`  * ${a}`); if (p.message) L.push(p.message); if (!p.writable) L.push('no hay nada que escribir'); }
  else if (report.planes) {
    L.push(`destino: ${report.target}`, `estado: ${report.state}${report.message ? ` (${report.message})` : ''}`, `resultado estructural: ${report.structural}`, `resultado integral: ${report.integral}${report.pending?.length ? ` (planos NO VERIFICADO: ${report.pending.join(', ')})` : ''}`);
    if (report.registry) L.push(`registro: version ${report.registry.version}, fase ${report.registry.phase}, manifiesto ${report.registry.manifestSha256.slice(0, 12)}, esquema ${report.registry.schemaSha256.slice(0, 12)}, semillas ${report.registry.seedsSha256.slice(0, 12)}`);
    section('estructura', report.structure); section('semillas', report.seeds);
    for (const op of report.seeds.operatorChanges ?? []) L.push(`  i ${op}`);
    for (const [n, p] of Object.entries(report.planes)) section(`seguridad/${n}`, p);
    L.push('Alcance: solo lo comprobado en este destino; no acredita seguridad de produccion ni servicios externos.');
  } else L.push(JSON.stringify(report));
  return L.join('\n');
}

/** @returns {Promise<number>} codigo de salida. */
export async function main(argv, env = process.env, out = (s) => process.stdout.write(`${s}\n`)) {
  let secrets = [];
  try {
    if (!argv.length || argv.includes('--help')) { out(HELP); return argv.length ? 0 : 2; }
    const { command, flags } = parseArgs(argv);
    if (!COMMANDS.includes(command)) throw new InstallError('USAGE', `Comando desconocido: ${String(command).slice(0, 30)}.`);
    const store = flags.store;
    const urlVar = flags['url-env'] ?? flags['uri-env'];
    const read = (v) => { const val = v ? env[v] : undefined; if (val) secrets.push(val); return val; };
    const url = read(urlVar);
    const target = validateTarget({ store, url, database: flags.database, allowRemote: flags['allow-remote'] === true, urlVar });
    const appVar = store === 'postgres' ? flags['app-url-env'] : flags['app-uri-env'];
    const appUrl = read(appVar);
    if (store === 'postgres' && flags['app-uri-env']) throw new InstallError('USAGE', '--app-uri-env es solo para mongo.');
    if (store === 'mongo' && flags['app-url-env']) throw new InstallError('USAGE', '--app-url-env es solo para postgres.');
    const appTarget = appUrl ? validateTarget({ store, url: appUrl, database: flags.database, allowRemote: flags['allow-remote'] === true, urlVar: appVar }) : undefined;
    if (appTarget && (appTarget.host !== target.host || appTarget.port !== target.port || appTarget.database !== target.database)) throw new InstallError('INVALID_TARGET', 'La cuenta de la aplicacion debe apuntar al mismo servidor, puerto y base que el destino.');
    for (const x of [target, appTarget]) { if (!x) continue; const pw = x.store === 'postgres' ? x.connection.password : decodeURIComponent(new URL(x.connection.uri).password); if (pw) secrets.push(pw); }
    const pkg = loadPackage();
    const write = flags.write === true; const resume = command === 'resume';
    const opts = { write: write && (command === 'install' || command === 'resume'), confirm: flags['confirm-target'], resume, releaseStaleLock: flags['release-stale-lock'] };
    if (opts.write && !opts.confirm) throw new InstallError('USAGE', 'La escritura exige --confirm-target con la huella del plan (ejecute primero plan).');
    let result;
    if (store === 'postgres') {
      const client = await openPg(target, secrets);
      try {
        if (command === 'plan') result = { target: target.label, plan: await planPg(target, pkg, client) };
        else if (command === 'install' || command === 'resume') { const r = await installPg(target, pkg, client, opts); result = r.plan ? { target: target.label, plan: r.plan } : { target: target.label, ...r }; }
        else result = await verifyPg(target, pkg, client, { appTarget, secrets });
      } finally { await client.end().catch(() => {}); }
    } else {
      const { client, db } = await openMongo(target, secrets);
      try {
        if (command === 'plan') result = { target: target.label, plan: await planMongo(target, pkg, db) };
        else if (command === 'install' || command === 'resume') { const r = await installMongo(target, pkg, db, opts); result = r.plan ? { target: target.label, plan: r.plan } : { target: target.label, ...r }; }
        else result = await verifyMongo(target, pkg, db, { appTarget, secrets });
      } finally { await client.close().catch(() => {}); }
    }
    out(render(result, flags.json === true));
    return result.integral === undefined ? 0 : ({ PASS: 0, FAIL: 1, PARCIAL: 5 })[result.integral];
  } catch (e) {
    out(`ERROR ${e.code ?? 'INTERNAL'}: ${redact(e.message, secrets)}`);
    return e instanceof InstallError ? (e.code === 'USAGE' ? 2 : 3) : 4;
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) process.exitCode = await main(process.argv.slice(2));
