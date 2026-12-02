// Instalador PostgreSQL contra una base efimera (Docker local): estructura, semillas, seguridad, idempotencia, recuperacion y concurrencia.
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import pg from 'pg';
// @ts-expect-error módulos .mjs sin tipos
import { introspectPg, openPg, verifyPg, detectPg } from '../../scripts/database/postgres.mjs';
// @ts-expect-error módulos .mjs sin tipos
import { planFingerprint } from '../../scripts/database/manifest.mjs';
// @ts-expect-error módulos .mjs sin tipos
import { main } from '../../scripts/database/cli.mjs';
import { NOMARK, dropPgDb, freshPgDb, hasPg, installPgWith, pgTarget, pkg, rand, withDb, ENV, type Any } from './helpers.js';

vi.setConfig({ testTimeout: 60000, hookTimeout: 60000 });
if (!hasPg) console.warn('[instalador] OMITIDAS: las pruebas PostgreSQL requieren los almacenes efimeros. Ejecute: bash tests/database/run-local.sh');

const created: string[] = [];
async function db() { const d = await freshPgDb(); created.push(d.name); return d; }
async function q(url: string, sql: string, params: any[] = []) { const c = new pg.Client({ connectionString: url }); await c.connect(); try { return await c.query(sql, params); } finally { await c.end(); } }
async function verify(url: string, appUrl?: string) {
  const t = pgTarget(url); const c = await openPg(t);
  try { return await verifyPg(t, pkg, c, appUrl ? { appTarget: pgTarget(appUrl) } : {}); } finally { await c.end(); }
}
const rejects = async (p: Promise<any>, code: string) => { try { await p; } catch (e: any) { expect(e.code).toBe(code); return; } throw new Error(`se esperaba ${code}`); };

describe.skipIf(!hasPg)('PostgreSQL: instalacion nueva', () => {
  afterAll(async () => { for (const n of created) await dropPgDb(n); });

  it('instala en dos fases y la estructura coincide por definicion con la firma observada de Supabase', async () => {
    const { url } = await db();
    const r = await installPgWith(url);
    expect(r).toMatchObject({ executed: true, phases: ['schema', 'seeds'] });
    const t = pgTarget(url); const c = await openPg(t);
    try {
      const live = await introspectPg(c);
      expect(live).toEqual(pkg.structure.tables); // tipos, defaults, PK/FK/UNIQUE/CHECK e indices
      expect(Object.keys(live)).toHaveLength(10);
    } finally { await c.end(); }
    const v = await verify(url);
    expect(v.state).toBe('COMPLETE'); expect(v.registry).toMatchObject({ version: '1.0.0', phase: 'COMPLETE', ...pkg.hashes.postgres }); expect(v.structure.status).toBe('PASS'); expect(v.seeds.status).toBe('PASS');
    expect(v.planes.administracion.status).toBe('PASS'); expect(v.planes.postgrest_service_role.status).toBe('PASS');
    expect(v.planes.conexion_directa.status).toBe('NO_VERIFICADO');
  });

  it('las semillas son exactamente las observadas y no hay datos de usuario ni credenciales', async () => {
    const { url } = await db(); await installPgWith(url);
    const prov = (await q(url, 'SELECT id, code, display_name, enabled, adapter_key, capabilities, revision, connection_config FROM f2a_market_data_providers ORDER BY code')).rows;
    expect(prov).toHaveLength(7);
    for (const p of pkg.seeds.postgres.providers as Any[]) {
      const l = prov.find((x) => x.code === p.code)!;
      expect(l).toMatchObject({ id: p.id, display_name: p.displayName, enabled: p.enabled, adapter_key: p.adapterKey, capabilities: p.capabilities, revision: '1', connection_config: p.connectionConfig ?? {} });
    }
    expect(prov.find((x) => x.code === 'WEBULL')!.enabled).toBe(false);
    const defs = (await q(url, 'SELECT d.capability, p.code FROM f2a_market_data_defaults d JOIN f2a_market_data_providers p ON p.id = d.provider_id ORDER BY 1')).rows.map((r) => `${r.capability}=${r.code}`);
    expect(defs).toEqual(pkg.seeds.postgres.defaults.map((d: Any) => `${d.capability}=${d.provider}`));
    const cats = (await q(url, 'SELECT count(*)::int n FROM catalogs')).rows[0].n; const vals = (await q(url, 'SELECT count(*)::int n FROM catalog_values')).rows[0].n;
    expect([cats, vals]).toEqual([7, 60]);
    const modos = (await q(url, "SELECT value FROM catalog_values WHERE catalog_id = (SELECT id FROM catalogs WHERE key = 'MODOS') ORDER BY sequence")).rows.map((r) => r.value);
    expect(modos).toEqual(['Modo 1 · Screener', 'Modo 2 · Detalle de activo', 'Modo 3 · Recomendador de estrategia']);
    for (const t of ['f2a_users', 'f2a_broker_accounts', 'f2a_broker_credentials', 'f2a_broker_account_verifications', 'f2a_order_intents', 'f2a_sync_operations']) expect((await q(url, `SELECT count(*)::int n FROM ${t}`)).rows[0].n, t).toBe(0);
    expect(JSON.stringify(prov)).not.toMatch(/apiKey|secret/i);
  });

  it('seguridad efectiva: RLS, cero politicas, sin acceso para PUBLIC/anon/authenticated y CRUD para service_role (privilegios por defecto revocados)', async () => {
    const { url } = await db();
    // Antes de instalar, los privilegios por defecto de public (emulando Supabase) concederian todo a anon/authenticated.
    await installPgWith(url);
    const rows = (await q(url, `SELECT c.relname t, c.relrowsecurity rls, (SELECT count(*)::int FROM pg_policies p WHERE p.tablename = c.relname AND p.schemaname = 'public') pol,
      has_table_privilege('anon', c.oid, 'SELECT,INSERT,UPDATE,DELETE') anon, has_table_privilege('authenticated', c.oid, 'SELECT') auth,
      has_table_privilege('service_role', c.oid, 'SELECT') s, has_table_privilege('service_role', c.oid, 'INSERT') i, has_table_privilege('service_role', c.oid, 'UPDATE') u, has_table_privilege('service_role', c.oid, 'DELETE') d,
      (SELECT count(*)::int FROM aclexplode(coalesce(c.relacl, acldefault('r', c.relowner))) a WHERE a.grantee = 0) pub
      FROM pg_class c WHERE c.relnamespace = 'public'::regnamespace AND c.relkind = 'r'`)).rows;
    expect(rows).toHaveLength(10);
    for (const r of rows) expect(r, r.t).toMatchObject({ rls: true, pol: 0, anon: false, auth: false, s: true, i: true, u: true, d: true, pub: 0 });
    const reg = (await q(url, "SELECT has_schema_privilege('anon','sixseven_installation','USAGE') a, has_schema_privilege('authenticated','sixseven_installation','USAGE') b, has_schema_privilege('service_role','sixseven_installation','USAGE') c")).rows[0];
    expect(reg).toEqual({ a: false, b: false, c: false });
  });

  it('una segunda ejecucion es no-op: conserva datos y fechas del registro', async () => {
    const { url } = await db(); await installPgWith(url);
    const before = (await q(url, 'SELECT applied_at, phase FROM sixseven_installation.schema_migrations')).rows[0];
    const r = await installPgWith(url);
    expect(r).toMatchObject({ executed: false, noop: true });
    const after = (await q(url, 'SELECT applied_at, phase FROM sixseven_installation.schema_migrations')).rows[0];
    expect(after).toEqual(before);
  });

  it('los cambios del operador se conservan y una entrada retirada se diagnostica sin resembrarla', async () => {
    const { url } = await db(); await installPgWith(url);
    await q(url, "UPDATE f2a_market_data_providers SET enabled = true, display_name = 'Webull editado' WHERE code = 'WEBULL'");
    await q(url, "UPDATE f2a_market_data_defaults SET provider_id = (SELECT id FROM f2a_market_data_providers WHERE code = 'YAHOO_FINANCE') WHERE capability = 'QUOTE'");
    await q(url, "DELETE FROM f2a_market_data_defaults WHERE capability = 'NEWS'");
    expect(await installPgWith(url)).toMatchObject({ noop: true });
    expect((await q(url, "SELECT enabled, display_name FROM f2a_market_data_providers WHERE code = 'WEBULL'")).rows[0]).toEqual({ enabled: true, display_name: 'Webull editado' });
    expect((await q(url, "SELECT count(*)::int n FROM f2a_market_data_defaults WHERE capability = 'NEWS'")).rows[0].n).toBe(0); // no se resiembra
    const v = await verify(url);
    expect(v.structure.status).toBe('PASS');
    expect(v.seeds.findings.some((f: string) => f.includes('preferencia ausente: NEWS'))).toBe(true);
    expect(v.seeds.operatorChanges.join('\n')).toMatch(/WEBULL[\s\S]*QUOTE|QUOTE[\s\S]*WEBULL/);
  });

  it('la deriva estructural se informa por objeto y nunca se repara', async () => {
    const { url } = await db(); await installPgWith(url);
    await q(url, 'DROP INDEX idx_f2a_order_intents_status');
    await q(url, 'DROP INDEX idx_f2a_users_global_user_id; CREATE INDEX idx_f2a_users_global_user_id ON f2a_users (global_user_id)');
    await q(url, 'ALTER TABLE f2a_order_intents DROP CONSTRAINT f2a_order_intents_status_check');
    await q(url, 'ALTER TABLE f2a_users ADD COLUMN extra text');
    const v = await verify(url); const text = v.structure.findings.join('\n');
    expect(v.structure.status).toBe('FAIL');
    expect(text).toMatch(/f2a_order_intents: indice ausente o distinto «idx_f2a_order_intents_status»/);
    expect(text).toMatch(/f2a_users: indice ausente o distinto «idx_f2a_users_global_user_id»/);
    expect(text).toMatch(/f2a_order_intents: restriccion ausente o distinta «f2a_order_intents_status_check»/);
    expect(text).toMatch(/f2a_users: columnas adicionales/);
    expect((await verify(url)).structure.findings).toEqual(v.structure.findings); // sin cambios: nada se reparo
  });

  it('tabla expuesta o sin RLS falla la comprobacion de seguridad sin corregirse', async () => {
    const { url } = await db(); await installPgWith(url);
    await q(url, 'ALTER TABLE f2a_users DISABLE ROW LEVEL SECURITY; GRANT SELECT ON f2a_broker_credentials TO anon');
    const v = await verify(url);
    expect(v.planes.administracion.status).toBe('FAIL');
    expect(v.planes.administracion.findings).toEqual(expect.arrayContaining(['f2a_users: RLS desactivado', 'f2a_broker_credentials: anon tiene SELECT']));
    expect((await q(url, "SELECT relrowsecurity r FROM pg_class WHERE relname = 'f2a_users'")).rows[0].r).toBe(false);
  });
});

describe.skipIf(!hasPg)('PostgreSQL: recuperacion, concurrencia y guardas', () => {
  afterAll(async () => { for (const n of created) await dropPgDb(n); });
  const boom = (point: string) => (p: string) => { if (p === point) throw new Error(`corte en ${p}`); };

  it('un corte durante el esquema revierte la fase completa y el registro; reintentar instala', async () => {
    const { url } = await db();
    await expect(installPgWith(url, { hooks: boom('pg:schema:after-ddl') })).rejects.toThrow(/corte/);
    const left = (await q(url, "SELECT (SELECT count(*)::int FROM pg_namespace WHERE nspname = 'sixseven_installation') s, (SELECT count(*)::int FROM pg_class WHERE relnamespace = 'public'::regnamespace AND relkind = 'r') t")).rows[0];
    expect(left).toEqual({ s: 0, t: 0 });
    expect(await installPgWith(url)).toMatchObject({ executed: true });
  });

  it('un corte durante las semillas revierte solo esa fase; resume completa sin duplicar', async () => {
    const { url } = await db();
    await expect(installPgWith(url, { hooks: boom('pg:seeds:defaults') })).rejects.toThrow(/corte/);
    expect((await q(url, 'SELECT phase FROM sixseven_installation.schema_migrations')).rows[0].phase).toBe('SCHEMA');
    expect((await q(url, 'SELECT count(*)::int n FROM f2a_market_data_providers')).rows[0].n).toBe(0);
    await rejects(installPgWith(url), 'RESUME_REQUIRED');
    expect(await installPgWith(url, { resume: true })).toMatchObject({ executed: true, phases: ['seeds'] });
    expect((await q(url, 'SELECT count(*)::int n FROM f2a_market_data_providers')).rows[0].n).toBe(7);
    expect((await q(url, 'SELECT count(*)::int n FROM catalog_values')).rows[0].n).toBe(60);
    expect((await verify(url)).structural).toBe('PASS');
  });

  it('cinco instaladores simultaneos sobre una base vacia: exactamente uno instala', async () => {
    const { url } = await db();
    const results = await Promise.all(Array.from({ length: 5 }, () => installPgWith(url)));
    expect(results.filter((r) => r.executed === true)).toHaveLength(1);
    expect(results.filter((r) => r.noop === true)).toHaveLength(4);
    expect((await q(url, 'SELECT count(*)::int n FROM sixseven_installation.schema_migrations')).rows[0].n).toBe(1);
    expect((await q(url, 'SELECT count(*)::int n FROM f2a_market_data_providers')).rows[0].n).toBe(7);
    expect((await verify(url)).structural).toBe('PASS');
  });

  it('objetos previos, registro historico, version futura o checksum distinto: rechazo sin escribir', async () => {
    const a = await db(); await q(a.url, 'CREATE TABLE f2a_users (id int)');
    await rejects(installPgWith(a.url), 'INCOMPATIBLE_TARGET');
    expect((await q(a.url, "SELECT to_regclass('sixseven_installation.schema_migrations') r")).rows[0].r).toBeNull();
    const b = await db(); await q(b.url, 'CREATE TABLE sixseven_installation_registry (contribution_id text)');
    await rejects(installPgWith(b.url), 'INCOMPATIBLE_TARGET');
    const c = await db(); await installPgWith(c.url);
    await q(c.url, "UPDATE sixseven_installation.schema_migrations SET version = '9.9.9'");
    await rejects(installPgWith(c.url), 'INCOMPATIBLE_TARGET');
    await q(c.url, "UPDATE sixseven_installation.schema_migrations SET version = '1.0.0', seeds_sha256 = repeat('0', 64)");
    await rejects(installPgWith(c.url), 'INCOMPATIBLE_TARGET');
    expect((await verify(c.url)).state).toBe('UNKNOWN');
  });

  it('guardas: sin write solo planifica; confirmacion discordante y base no desechable rechazan sin escribir', async () => {
    const { url, name } = await db(); const t = pgTarget(url);
    const c = await openPg(t);
    try {
      const planOnly = await (await import('../../scripts/database/postgres.mjs')).installPg(t, pkg, c, { write: false });
      expect(planOnly.executed).toBe(false); expect(planOnly.plan.state).toBe('EMPTY');
    } finally { await c.end(); }
    await rejects(installPgWith(url, { confirm: 'otra-huella' }), 'CONFIRMATION_MISMATCH');
    expect((await q(url, "SELECT to_regclass('sixseven_installation.schema_migrations') r")).rows[0].r).toBeNull();
    // Base local sin nombre desechable: se rechaza aunque el host sea de bucle local.
    const other = `prod_${rand()}`; const admin = new pg.Client({ connectionString: ENV.pgAdmin }); await admin.connect(); await admin.query(`CREATE DATABASE ${other}`); await admin.end();
    try {
      const ot = pgTarget(withDb(ENV.pgAdmin!, other)); const oc = await openPg(ot);
      try { await rejects((await import('../../scripts/database/postgres.mjs')).installPg(ot, pkg, oc, { write: true, confirm: planFingerprint(ot, pkg) }), 'NOT_DISPOSABLE'); } finally { await oc.end(); }
      expect((await q(withDb(ENV.pgAdmin!, other), "SELECT count(*)::int n FROM pg_class WHERE relkind = 'r' AND relnamespace = 'public'::regnamespace")).rows[0].n).toBe(0);
    } finally { await dropPgDb(other); }
    expect(name).toMatch(/^inst_/);
  });
});

describe.skipIf(!NOMARK.pg)('PostgreSQL: servidor local SIN marcador del sandbox', () => {
  it('rechaza toda escritura aunque el host sea de bucle local y la base tenga nombre desechable', async () => {
    const name = `inst_${rand()}`; const admin = new pg.Client({ connectionString: NOMARK.pg }); await admin.connect(); await admin.query(`CREATE DATABASE ${name}`);
    try {
      const url = withDb(NOMARK.pg!, name); const t = pgTarget(url); expect(t.disposableName).toBe(true);
      const c = await openPg(t); expect(t.disposable).toBe(false);
      try { await rejects((await import('../../scripts/database/postgres.mjs')).installPg(t, pkg, c, { write: true, confirm: planFingerprint(t, pkg) }), 'NOT_DISPOSABLE'); } finally { await c.end(); }
      expect((await q(url, "SELECT count(*)::int n FROM pg_class WHERE relkind = 'r' AND relnamespace = 'public'::regnamespace")).rows[0].n).toBe(0);
      expect((await q(url, "SELECT to_regclass('sixseven_installation.schema_migrations') r")).rows[0].r).toBeNull();
    } finally { await admin.query(`DROP DATABASE IF EXISTS ${name} WITH (FORCE)`); await admin.end(); }
  });
});

describe.skipIf(!hasPg)('PostgreSQL: plano de conexion directa', () => {
  const suf = rand(); const direct = `sx_direct_${suf}`; const nobypass = `sx_nobypass_${suf}`; const nogrant = `sx_nogrant_${suf}`;
  beforeAll(async () => {
    const c = new pg.Client({ connectionString: ENV.pgAdmin }); await c.connect();
    await c.query(`CREATE ROLE ${direct} LOGIN BYPASSRLS PASSWORD 'p'; CREATE ROLE ${nobypass} LOGIN PASSWORD 'p'; CREATE ROLE ${nogrant} LOGIN BYPASSRLS PASSWORD 'p'`); await c.end();
  });
  afterAll(async () => {
    for (const n of created) await dropPgDb(n);
    const c = new pg.Client({ connectionString: ENV.pgAdmin }); await c.connect();
    await c.query(`DROP ROLE IF EXISTS ${direct}; DROP ROLE IF EXISTS ${nobypass}; DROP ROLE IF EXISTS ${nogrant}`); await c.end();
  });
  const asRole = (url: string, role: string) => url.replace('postgres:test@', `${role}:p@`).replace(/\/\/postgres:/, `//${role}:`);

  it('rol con BYPASSRLS y permisos pasa; sin propiedad ni BYPASSRLS falla por RLS; sin permisos falla; sin credencial es NO VERIFICADO', async () => {
    const { url } = await db(); await installPgWith(url);
    for (const r of [direct, nobypass]) await q(url, `GRANT SELECT, UPDATE ON f2a_market_data_providers TO ${r}; GRANT SELECT, INSERT, UPDATE ON f2a_market_data_defaults TO ${r}`);
    const ok = await verify(url, asRole(url, direct)); expect(ok).toMatchObject({ structural: 'PASS', integral: 'PASS' });
    expect(ok.planes.conexion_directa).toMatchObject({ status: 'PASS', role: { name: direct, bypassrls: true } });
    const no = await verify(url, asRole(url, nobypass)); expect(no).toMatchObject({ structural: 'PASS', integral: 'FAIL' });
    expect(no.planes.conexion_directa.status).toBe('FAIL');
    expect(no.planes.conexion_directa.findings.join(' ')).toMatch(/ni tiene BYPASSRLS/);
    const none = await verify(url, asRole(url, nogrant));
    expect(none.planes.conexion_directa.status).toBe('FAIL');
    expect(none.planes.conexion_directa.findings.join(' ')).toMatch(/sin SELECT/);
    expect((await verify(url)).planes.conexion_directa.status).toBe('NO_VERIFICADO');
  });
});

describe.skipIf(!hasPg)('PostgreSQL: destinos ajenos o incompatibles', () => {
  afterAll(async () => { for (const n of created) await dropPgDb(n); });
  const foreign: [string, string][] = [
    ['tabla ajena en public', 'CREATE TABLE clientes (id int)'],
    ['tabla ajena en otro esquema', 'CREATE SCHEMA otra_app; CREATE TABLE otra_app.pedidos (id int)'],
    ['vista ajena', 'CREATE VIEW vista_ajena AS SELECT 1 AS x'],
    ['funcion ajena', "CREATE FUNCTION fn_ajena() RETURNS int LANGUAGE sql AS 'SELECT 1'"],
    ['tipo enumerado ajeno', "CREATE TYPE estado_ajeno AS ENUM ('a','b')"],
    ['secuencia ajena', 'CREATE SEQUENCE seq_ajena'],
    ['esquema del instalador sin registro', 'CREATE SCHEMA sixseven_installation'],
  ];
  const snapshot = async (url: string) => (await q(url, "SELECT (SELECT count(*)::int FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace WHERE n.nspname NOT LIKE 'pg\\_%' AND n.nspname <> 'information_schema') rel, (SELECT count(*)::int FROM pg_namespace WHERE nspname NOT LIKE 'pg\\_%') ns, (SELECT count(*)::int FROM pg_proc p JOIN pg_namespace n ON n.oid = p.pronamespace WHERE n.nspname = 'public') fn, (SELECT count(*)::int FROM pg_type t JOIN pg_namespace n ON n.oid = t.typnamespace WHERE n.nspname = 'public' AND t.typtype = 'e') tp")).rows[0];
  it.each(foreign)('%s: install y resume se rechazan sin escribir', async (_n, sql) => {
    const { url } = await db(); await q(url, sql);
    const before = await snapshot(url);
    await rejects(installPgWith(url), 'INCOMPATIBLE_TARGET');
    await rejects(installPgWith(url, { resume: true }), 'INCOMPATIBLE_TARGET');
    expect(await snapshot(url)).toEqual(before);
    const v = await verify(url); expect(v).toMatchObject({ state: 'FOREIGN', structural: 'FAIL', integral: 'FAIL' });
  });
  it('los objetos administrados por la plataforma (esquemas auth/storage) y las extensiones no impiden instalar', async () => {
    const { url } = await db();
    await q(url, 'CREATE EXTENSION IF NOT EXISTS pgcrypto; CREATE SCHEMA auth; CREATE TABLE auth.users (id int); CREATE SCHEMA storage; CREATE TABLE storage.objects (id int)');
    expect((await verify(url)).state).toBe('EMPTY');
    expect(await installPgWith(url)).toMatchObject({ executed: true });
    expect((await verify(url)).structural).toBe('PASS');
  });
});

describe.skipIf(!hasPg)('PostgreSQL: recuperacion con objetos modificados y resultado parcial', () => {
  afterAll(async () => { for (const n of created) await dropPgDb(n); });
  const boom = (point: string) => (p: string) => { if (p === point) throw new Error('corte en ' + p); };
  const mutations: [string, string, RegExp][] = [
    ['un indice eliminado', 'DROP INDEX idx_f2a_order_intents_status', /idx_f2a_order_intents_status/],
    ['un CHECK eliminado', 'ALTER TABLE f2a_order_intents DROP CONSTRAINT f2a_order_intents_status_check', /f2a_order_intents_status_check/],
    ['una columna adicional', 'ALTER TABLE f2a_users ADD COLUMN extra text', /columnas adicionales/],
    ['RLS desactivado', 'ALTER TABLE f2a_users DISABLE ROW LEVEL SECURITY', /RLS desactivado/],
    ['un permiso concedido a anon', 'GRANT SELECT ON f2a_broker_credentials TO anon', /anon tiene SELECT/],
  ];
  it.each(mutations)('tras una interrupcion de las semillas, con %s: resume se detiene sin reparar ni declarar COMPLETE', async (_n, sql, re) => {
    const { url } = await db();
    await expect(installPgWith(url, { hooks: boom('pg:seeds:defaults') })).rejects.toThrow(/corte/);
    await q(url, sql);
    const err: any = await installPgWith(url, { resume: true }).catch((e) => e);
    expect(err.code).toBe('INCOMPATIBLE_OBJECT'); expect(err.message).toMatch(re);
    expect((await q(url, 'SELECT phase FROM sixseven_installation.schema_migrations')).rows[0].phase).toBe('SCHEMA');
    expect((await q(url, 'SELECT count(*)::int n FROM f2a_market_data_providers')).rows[0].n).toBe(0);
    const v = await verify(url); expect(v.structural).toBe('FAIL');
    expect(v.structure.findings.length + v.planes.administracion.findings.length).toBeGreaterThan(0); // la modificacion sigue ahi: nada se reparo
  });
  it('una instalacion nueva no se registra como COMPLETE si los permisos requeridos de la plataforma no existen', async () => {
    const { url } = await db(); await q(url, 'REVOKE USAGE ON SCHEMA public FROM PUBLIC, service_role');
    const err: any = await installPgWith(url).catch((e) => e);
    expect(err.code).toBe('INCOMPATIBLE_OBJECT'); expect(err.message).toMatch(/Antes de sembrar/);
    expect((await q(url, 'SELECT phase FROM sixseven_installation.schema_migrations')).rows[0].phase).toBe('SCHEMA');
    expect((await q(url, 'SELECT count(*)::int n FROM f2a_market_data_providers')).rows[0].n).toBe(0);
  });
  it('service_role conserva solo SELECT, INSERT, UPDATE y DELETE: sin TRUNCATE, TRIGGER ni REFERENCES', async () => {
    const { url } = await db(); await installPgWith(url);
    const bad = (await q(url, "SELECT c.relname FROM pg_class c WHERE c.relnamespace = 'public'::regnamespace AND c.relkind = 'r' AND (has_table_privilege('service_role', c.oid, 'TRUNCATE') OR has_table_privilege('service_role', c.oid, 'TRIGGER') OR has_table_privilege('service_role', c.oid, 'REFERENCES'))")).rows;
    expect(bad).toEqual([]);
  });
  it('resultado integral: PASS solo con todos los planos; PARCIAL sin credencial de aplicacion (codigo 5); FAIL ante un fallo (codigo 1)', async () => {
    const { url } = await db(); await installPgWith(url);
    const partial = await verify(url);
    expect(partial).toMatchObject({ structural: 'PASS', integral: 'PARCIAL', pending: ['conexion_directa'] });
    expect(await verify(url, url)).toMatchObject({ structural: 'PASS', integral: 'PASS', pending: [] }); // cuenta con permisos efectivos comprobados
    const run = async (extra: string[]) => { const out: string[] = []; const code = await main(['verify', '--store', 'postgres', '--url-env', 'U', ...extra], { U: url, A: url }, (s: string) => out.push(s)); return { code, text: out.join('\n') }; };
    const p = await run([]); expect(p.code).toBe(5); expect(p.text).toContain('resultado estructural: PASS'); expect(p.text).toContain('resultado integral: PARCIAL (planos NO VERIFICADO: conexion_directa)');
    const ok = await run(['--app-url-env', 'A']); expect(ok.code).toBe(0); expect(ok.text).toContain('resultado integral: PASS');
    await q(url, 'ALTER TABLE f2a_users DISABLE ROW LEVEL SECURITY');
    const bad = await run(['--app-url-env', 'A']); expect(bad.code).toBe(1); expect(bad.text).toContain('resultado estructural: PASS'); expect(bad.text).toContain('resultado integral: FAIL');
  });
});
