#!/usr/bin/env node
// Equivalencia local entre los scripts directos y el instalador automatizado (bases desechables en 127.0.0.1).
// Variables (no se leen valores por defecto): DIRECT_PG_ADMIN_BASE (postgres://usuario:clave@127.0.0.1:puerto), DIRECT_PG_APP_BASE,
// DIRECT_MONGO_ADMIN_BASE (mongodb://usuario:clave@127.0.0.1:puerto), DIRECT_MONGO_APP_BASE.
// Bases: DIRECT_PG_SCRIPT / DIRECT_PG_INSTALLER / DIRECT_MONGO_SCRIPT / DIRECT_MONGO_INSTALLER (las del script ya instaladas por el script).
import pg from 'pg';
import { MongoClient } from 'mongodb';
import { main } from '../../scripts/database/cli.mjs';
import { introspectPg } from '../../scripts/database/postgres.mjs';

const need = (k) => { const v = process.env[k]; if (!v) { console.error(`Falta ${k}`); process.exit(2); } return v; };
const PG_ADMIN = need('DIRECT_PG_ADMIN_BASE'); const PG_APP = need('DIRECT_PG_APP_BASE');
const MG_ADMIN = need('DIRECT_MONGO_ADMIN_BASE'); const MG_APP = need('DIRECT_MONGO_APP_BASE');
const DB = { pgScript: need('DIRECT_PG_SCRIPT'), pgInst: need('DIRECT_PG_INSTALLER'), mgScript: need('DIRECT_MONGO_SCRIPT'), mgInst: need('DIRECT_MONGO_INSTALLER') };
const results = []; const check = (name, ok, detail = '') => { results.push([name, ok]); console.log(`${ok ? 'PASS' : 'FAIL'} ${name}${detail ? ` :: ${detail}` : ''}`); };

async function cli(args, env) { const lines = []; const code = await main(args, env, (s) => lines.push(s)); return { code, text: lines.join('\n') }; }

async function pgSnapshot(db) {
  const c = new pg.Client({ connectionString: `${PG_ADMIN}/${db}` }); await c.connect();
  try {
    const q = async (s) => (await c.query(s)).rows;
    const snap = {
      structure: await introspectPg(c),
      registry: await q('SELECT version, manifest_sha256, schema_sha256, seeds_sha256, phase FROM sixseven_installation.schema_migrations'),
      registryColumns: await q("SELECT column_name, data_type, is_nullable, column_default FROM information_schema.columns WHERE table_schema='sixseven_installation' ORDER BY ordinal_position"),
      registryConstraints: await q("SELECT conname, pg_get_constraintdef(oid) AS def FROM pg_constraint WHERE conrelid = 'sixseven_installation.schema_migrations'::regclass ORDER BY conname"),
      schemaAcl: await q("SELECT nspacl::text FROM pg_namespace WHERE nspname='sixseven_installation'"),
      tables: await q("SELECT c.relname, c.relrowsecurity, c.relforcerowsecurity, c.relacl::text FROM pg_class c WHERE c.relnamespace='public'::regnamespace AND c.relkind IN ('r','p') ORDER BY 1"),
      policies: await q("SELECT count(*)::int AS n FROM pg_policies"),
      providers: await q('SELECT * FROM public.f2a_market_data_providers ORDER BY code'),
      defaults: await q('SELECT * FROM public.f2a_market_data_defaults ORDER BY capability'),
      catalogs: await q('SELECT * FROM public.catalogs ORDER BY key'),
      values: await q('SELECT * FROM public.catalog_values ORDER BY id'),
      objects: await q("SELECT n.nspname, c.relname, c.relkind FROM pg_class c JOIN pg_namespace n ON n.oid=c.relnamespace WHERE n.nspname IN ('public','sixseven_installation') AND c.relkind IN ('r','p','v','m','S','f') ORDER BY 1,2"),
      operational: {},
    };
    for (const t of ['f2a_users', 'f2a_sync_operations', 'f2a_broker_accounts', 'f2a_broker_credentials', 'f2a_broker_account_verifications', 'f2a_order_intents']) snap.operational[t] = (await q(`SELECT count(*)::int AS n FROM public.${t}`))[0].n;
    return snap;
  } finally { await c.end(); }
}

async function mongoSnapshot(db) {
  const c = new MongoClient(`${MG_ADMIN}/?authSource=admin&directConnection=true`); await c.connect();
  try {
    const d = c.db(db); const snap = { collections: {}, docs: {} };
    for (const info of await d.listCollections().toArray()) {
      const idx = (await d.collection(info.name).indexes()).map((i) => JSON.stringify({ name: i.name, key: i.key, unique: i.unique === true, partial: i.partialFilterExpression ?? null })).sort();
      snap.collections[info.name] = { options: info.options, indexes: idx };
    }
    const strip = (x) => { const { _id, ...rest } = x; return rest; };
    for (const n of ['marketDataProviders', 'marketDataDefaults', 'catalogs']) snap.docs[n] = (await d.collection(n).find({}).toArray()).map(strip).sort((a, b) => JSON.stringify(a) < JSON.stringify(b) ? -1 : 1);
    snap.registry = (await d.collection('sixseven_schema_migrations').find({ _id: { $ne: 'installation-lock' } }).toArray()).map((r) => ({ ...r, updatedAt: undefined }));
    snap.lock = await d.collection('sixseven_schema_migrations').countDocuments({ _id: 'installation-lock' });
    snap.operational = {}; for (const n of ['users', 'syncOperations', 'brokerCredentials', 'brokerVerifications', 'orderIntents']) snap.operational[n] = await d.collection(n).countDocuments({});
    return snap;
  } finally { await c.close(); }
}

function diff(a, b, where = '') {
  if (JSON.stringify(a) === JSON.stringify(b)) return [];
  if (a && b && typeof a === 'object' && typeof b === 'object') { const out = []; for (const k of new Set([...Object.keys(a), ...Object.keys(b)])) out.push(...diff(a[k], b[k], `${where}.${k}`)); return out; }
  return [`${where}: ${JSON.stringify(a)?.slice(0, 80)} != ${JSON.stringify(b)?.slice(0, 80)}`];
}

const pgS = await pgSnapshot(DB.pgScript); const pgI = await pgSnapshot(DB.pgInst);
const dPg = diff(pgS, pgI); check('PostgreSQL: estructura, registro, ACL, RLS y semillas identicos (script vs instalador)', dPg.length === 0, dPg.slice(0, 5).join(' | '));
check('PostgreSQL: sin datos operativos', Object.values(pgS.operational).every((n) => n === 0));
const mgS = await mongoSnapshot(DB.mgScript); const mgI = await mongoSnapshot(DB.mgInst);
const dMg = diff(mgS, mgI); check('MongoDB: colecciones, validadores, indices, registro y semillas identicos (script vs instalador)', dMg.length === 0, dMg.slice(0, 5).join(' | '));
check('MongoDB: sin datos operativos ni bloqueo residual', Object.values(mgS.operational).every((n) => n === 0) && mgS.lock === 0);

const envFor = (db) => ({ DIRECT_PG: `${PG_ADMIN}/${db}`, DIRECT_PG_APP: `${PG_APP}/${db}`, DIRECT_MG: `${MG_ADMIN}/?authSource=admin&directConnection=true`, DIRECT_MG_APP: `${MG_APP.replaceAll('<db>', db)}` });
const pe = envFor(DB.pgScript);
let r = await cli(['verify', '--store', 'postgres', '--url-env', 'DIRECT_PG', '--app-url-env', 'DIRECT_PG_APP'], pe);
check('db:verify PostgreSQL sobre base del script: PASS integral', r.code === 0 && /integral: PASS/.test(r.text), r.text.split('\n').filter((l) => /integral|estructural/.test(l)).join(' / '));
r = await cli(['status', '--store', 'postgres', '--url-env', 'DIRECT_PG'], pe);
check('db:status PostgreSQL sobre base del script: COMPLETE y estructura PASS', /estado: COMPLETE/.test(r.text) && /resultado estructural: PASS/.test(r.text));
r = await cli(['plan', '--store', 'postgres', '--url-env', 'DIRECT_PG'], pe);
check('db:plan PostgreSQL: COMPLETE, nada que escribir', /estado: COMPLETE/.test(r.text) && /no hay nada que escribir/.test(r.text));
const fp = /huella del plan: (\w+)/.exec(r.text)?.[1];
r = await cli(['install', '--store', 'postgres', '--url-env', 'DIRECT_PG', '--write', '--confirm-target', fp], pe);
check('db:install PostgreSQL sobre base del script: sin cambios (noop COMPLETE)', r.code === 0 && /noop/.test(r.text), r.text.slice(0, 120));

const me = { DIRECT_MG: `${MG_ADMIN}/?authSource=admin&directConnection=true`, DIRECT_MG_APP: MG_APP.replaceAll('<db>', DB.mgScript) };
const mgArgs = ['--store', 'mongo', '--uri-env', 'DIRECT_MG', '--database', DB.mgScript];
r = await cli(['verify', ...mgArgs, '--app-uri-env', 'DIRECT_MG_APP'], me);
check('db:verify MongoDB sobre base del script: PASS integral', r.code === 0 && /integral: PASS/.test(r.text), r.text.split('\n').filter((l) => /integral|estructural|  - /.test(l)).join(' / '));
r = await cli(['status', ...mgArgs], me);
check('db:status MongoDB sobre base del script: COMPLETE y estructura PASS', /estado: COMPLETE/.test(r.text) && /resultado estructural: PASS/.test(r.text));
r = await cli(['plan', ...mgArgs], me);
check('db:plan MongoDB: COMPLETE, nada que escribir', /estado: COMPLETE/.test(r.text) && /no hay nada que escribir/.test(r.text));
const fm = /huella del plan: (\w+)/.exec(r.text)?.[1];
r = await cli(['install', ...mgArgs, '--write', '--confirm-target', fm], me);
check('db:install MongoDB sobre base del script: sin cambios (noop COMPLETE)', r.code === 0 && /noop/.test(r.text), r.text.slice(0, 120));

const failed = results.filter(([, ok]) => !ok).length;
console.log(`\nResumen: ${results.length - failed}/${results.length} comprobaciones correctas.`);
process.exitCode = failed ? 1 : 0;
