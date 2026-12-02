// Cobertura de brechas del mapa de equivalencia con almacenes efímeros (N-4, N-5, N-6, N-7, N-8, N-9). Se omite sin los almacenes que
// arranca tests/database/run-local.sh (SKIP, no PASS). Solo destinos locales desechables y datos sintéticos.
import { describe, expect, it } from 'vitest';
import pg from 'pg';
import { MongoClient } from 'mongodb';
import { OrderIntentStatusSchema } from '../../projects/packages/contracts/src/f2a/orderIntent.js';
// @ts-expect-error módulos .mjs sin tipos
import { main } from '../../scripts/database/cli.mjs';
// @ts-expect-error módulos .mjs sin tipos
import { planFingerprint } from '../../scripts/database/manifest.mjs';
// @ts-expect-error módulos .mjs sin tipos
import { installPg, openPg, planPg } from '../../scripts/database/postgres.mjs';
// @ts-expect-error módulos .mjs sin tipos
import { installMongo, openMongo, planMongo } from '../../scripts/database/mongo.mjs';
import { ENV, NOMARK, dropMongoDb, dropPgDb, freshPgDb, hasMongo, hasPg, installPgWith, mongoTarget, newMongoName, pgTarget, pkg, rand, withDb } from './helpers.js';

const run = async (argv: string[], env: Record<string, string> = {}) => { const out: string[] = []; const code = await main(argv, env, (s: string) => out.push(s)); return { code, text: out.join('\n') }; };
const tablesOf = async (url: string) => { const c = new pg.Client({ connectionString: url }); await c.connect(); try { return (await c.query("SELECT relname FROM pg_class WHERE relkind='r' AND relnamespace='public'::regnamespace ORDER BY 1")).rows.map((r) => r.relname as string); } finally { await c.end(); } };
const registryOf = async (url: string) => { const c = new pg.Client({ connectionString: url }); await c.connect(); try { return (await c.query("SELECT to_regclass('sixseven_installation.schema_migrations') r")).rows[0].r as string | null; } finally { await c.end(); } };
const adminQuery = async (url: string, sql: string) => { const c = new pg.Client({ connectionString: url }); await c.connect(); try { return await c.query(sql); } finally { await c.end(); } };
const collectionsOf = async (name: string, uri = ENV.mongoAdmin!) => { const c = new MongoClient(uri); await c.connect(); try { return (await c.db(name).listCollections().toArray()).map((x) => x.name).sort(); } finally { await c.close(); } };
const withPassword = (url: string, password: string) => { const u = new URL(url); u.password = password; return u.toString(); };

describe.skipIf(!hasPg)('N-4/N-5/N-7/N-8/N-9 sobre PostgreSQL', () => {
  const created: string[] = [];
  const db = async () => { const d = await freshPgDb(); created.push(d.name); return d; };
  const cleanup = async () => { for (const n of created.splice(0)) await dropPgDb(n); };

  it('N-4: el informe de verify lleva el aviso de alcance y no declara más de lo comprobado', async () => {
    const { url } = await db(); await installPgWith(url);
    try {
      const r = await run(['verify', '--store', 'postgres', '--url-env', 'U'], { U: url });
      expect(r.text).toContain('Alcance: solo lo comprobado en este destino; no acredita seguridad de produccion ni servicios externos.');
      expect(r.code).toBe(5); // sin la cuenta de la aplicación el plano directo queda NO VERIFICADO: PARCIAL, nunca PASS
    } finally { await cleanup(); }
  });

  it('N-5: si el destino cambia entre el plan y la escritura, la instalación se rechaza sin escribir; si otro la completó, no repite', async () => {
    const a = await db(); const t = pgTarget(a.url); const fp = planFingerprint(t, pkg);
    let c = await openPg(t);
    try {
      expect((await planPg(t, pkg, c)).state).toBe('EMPTY');
      await adminQuery(a.url, 'CREATE TABLE public.tabla_ajena (id int)'); // el destino cambia tras el plan
      await expect(installPg(t, pkg, c, { write: true, confirm: fp })).rejects.toMatchObject({ code: 'INCOMPATIBLE_TARGET' });
    } finally { await c.end(); }
    expect(await tablesOf(a.url)).toEqual(['tabla_ajena']); expect(await registryOf(a.url)).toBeNull();
    const b = await db(); const t2 = pgTarget(b.url); const fp2 = planFingerprint(t2, pkg); c = await openPg(t2);
    try {
      expect((await planPg(t2, pkg, c)).state).toBe('EMPTY');
      await installPgWith(b.url); // otra ejecución completa la instalación tras el plan
      expect(await installPg(t2, pkg, c, { write: true, confirm: fp2 })).toMatchObject({ executed: false, noop: true });
    } finally { await c.end(); await cleanup(); }
  });

  it('N-7: error interno = código 4 sin credenciales; autenticación denegada = código 3 saneado', async () => {
    const { url } = await db();
    try {
      const out: string[] = []; let first = true;
      const code = await main(['plan', '--store', 'postgres', '--url-env', 'U'], { U: url }, (s: string) => { if (first) { first = false; throw new Error(`fallo interno ${url}`); } out.push(s); });
      expect(code).toBe(4); expect(out.join('\n')).toContain('ERROR INTERNAL'); expect(out.join('\n')).not.toContain(new URL(url).password);
      const bad = withPassword(url, 'CLAVE-INCORRECTA-CENTINELA');
      const r = await run(['plan', '--store', 'postgres', '--url-env', 'U'], { U: bad });
      expect(r.code).toBe(3); expect(r.text).toContain('CONNECTION_FAILED'); expect(r.text).not.toContain('CLAVE-INCORRECTA-CENTINELA');
    } finally { await cleanup(); }
  });

  it('N-8/D-8: plan y verify sobre un destino local no desechable solo leen; la escritura se rechaza y nada se crea', async () => {
    const name = `nodisp_${rand()}`; await adminQuery(ENV.pgAdmin!, `CREATE DATABASE ${name}`);
    const url = withDb(ENV.pgAdmin!, name);
    try {
      expect(pgTarget(url).disposableName).toBe(false);
      const plan = await run(['plan', '--store', 'postgres', '--url-env', 'U'], { U: url }); expect(plan.code).toBe(0);
      const verify = await run(['verify', '--store', 'postgres', '--url-env', 'U'], { U: url }); expect([0, 1, 5]).toContain(verify.code); expect(verify.code).not.toBe(4);
      const t = pgTarget(url); const w = await run(['install', '--store', 'postgres', '--url-env', 'U', '--write', '--confirm-target', planFingerprint(t, pkg)], { U: url });
      expect(w.code).toBe(3);
      expect(await tablesOf(url)).toEqual([]); expect(await registryOf(url)).toBeNull();
    } finally { await dropPgDb(name); }
  });

  it('N-9: los estados del CHECK del diario son exactamente los del contrato de dominio', async () => {
    const { url } = await db(); await installPgWith(url);
    try {
      const defs = (await adminQuery(url, "SELECT pg_get_constraintdef(oid) d FROM pg_constraint WHERE conrelid='public.f2a_order_intents'::regclass AND contype='c'")).rows.map((r) => r.d as string);
      const statusCheck = defs.find((d) => /status/.test(d) && /CREATED/.test(d)); expect(statusCheck).toBeTruthy();
      const states = [...new Set([...statusCheck!.matchAll(/'([A-Z_]+)'/g)].map((m) => m[1]))].sort();
      expect(states).toEqual([...OrderIntentStatusSchema.options].sort());
      expect(states).toHaveLength(7);
    } finally { await cleanup(); }
  });
});

describe.skipIf(!hasMongo)('N-4/N-5/N-7/N-8 sobre MongoDB', () => {
  const names: string[] = [];
  const mk = () => { const n = newMongoName(); names.push(n); return n; };
  const cleanup = async () => { for (const n of names.splice(0)) await dropMongoDb(n).catch(() => {}); };

  it('N-4: el informe de verify lleva el aviso de alcance', async () => {
    const name = mk(); const t = mongoTarget(name); const { client, db: mdb } = await openMongo(t);
    try { await installMongo(t, pkg, mdb, { write: true, confirm: planFingerprint(t, pkg) }); } finally { await client.close(); }
    try {
      const r = await run(['verify', '--store', 'mongo', '--uri-env', 'U', '--database', name], { U: ENV.mongoAdmin! });
      expect(r.text).toContain('Alcance: solo lo comprobado en este destino; no acredita seguridad de produccion ni servicios externos.'); expect(r.code).toBe(5);
    } finally { await cleanup(); }
  });

  it('N-5: si el destino cambia entre el plan y la escritura, la instalación se rechaza sin escribir', async () => {
    const name = mk(); const t = mongoTarget(name); const fp = planFingerprint(t, pkg); const { client, db: mdb } = await openMongo(t);
    try {
      expect((await planMongo(t, pkg, mdb)).state).toBe('EMPTY');
      await mdb.createCollection('coleccion_ajena'); // el destino cambia tras el plan
      await expect(installMongo(t, pkg, mdb, { write: true, confirm: fp })).rejects.toMatchObject({ code: 'INCOMPATIBLE_TARGET' });
    } finally { await client.close(); }
    try { expect(await collectionsOf(name)).toEqual(['coleccion_ajena']); } finally { await cleanup(); }
  });

  it('N-7: error interno = código 4; autenticación denegada = código 3 saneado', async () => {
    const name = mk();
    try {
      const out: string[] = []; let first = true;
      const code = await main(['plan', '--store', 'mongo', '--uri-env', 'U', '--database', name], { U: ENV.mongoAdmin! }, (s: string) => { if (first) { first = false; throw new Error('fallo interno'); } out.push(s); });
      expect(code).toBe(4); expect(out.join('\n')).toContain('ERROR INTERNAL');
      const bad = withPassword(ENV.mongoAdmin!, 'CLAVE-INCORRECTA-CENTINELA');
      const r = await run(['plan', '--store', 'mongo', '--uri-env', 'U', '--database', name], { U: bad });
      expect(r.code).toBe(3); expect(r.text).toContain('CONNECTION_FAILED'); expect(r.text).not.toContain('CLAVE-INCORRECTA-CENTINELA');
    } finally { await cleanup(); }
  }, 60000);

  it('N-8/D-8: plan y verify sobre una base local no desechable solo leen; la escritura se rechaza y nada se crea', async () => {
    const name = `nodisp_${rand()}`; const t = mongoTarget(name); expect(t.disposableName).toBe(false);
    const plan = await run(['plan', '--store', 'mongo', '--uri-env', 'U', '--database', name], { U: ENV.mongoAdmin! }); expect(plan.code).toBe(0);
    const verify = await run(['verify', '--store', 'mongo', '--uri-env', 'U', '--database', name], { U: ENV.mongoAdmin! }); expect([0, 1, 5]).toContain(verify.code); expect(verify.code).not.toBe(4);
    const w = await run(['install', '--store', 'mongo', '--uri-env', 'U', '--database', name, '--write', '--confirm-target', planFingerprint(t, pkg)], { U: ENV.mongoAdmin! });
    expect(w.code).toBe(3); expect(await collectionsOf(name)).toEqual([]);
  });
});

describe.skipIf(!NOMARK.pg && !NOMARK.mongo)('N-6: un destino local sin el marcador del sandbox, por la CLI', () => {
  it.skipIf(!NOMARK.pg)('PostgreSQL: install --write termina en 3 sin crear nada y plan no muta', async () => {
    const name = `inst_${rand()}`; await adminQuery(NOMARK.pg!, `CREATE DATABASE ${name}`); const url = withDb(NOMARK.pg!, name);
    try {
      const t = pgTarget(url); expect(t.disposableName).toBe(true);
      const w = await run(['install', '--store', 'postgres', '--url-env', 'U', '--write', '--confirm-target', planFingerprint(t, pkg)], { U: url });
      expect(w.code).toBe(3); expect(w.text).toContain('NOT_DISPOSABLE');
      const plan = await run(['plan', '--store', 'postgres', '--url-env', 'U'], { U: url }); expect(plan.code).toBe(0);
      expect(await tablesOf(url)).toEqual([]); expect(await registryOf(url)).toBeNull();
    } finally { await adminQuery(NOMARK.pg!, `DROP DATABASE IF EXISTS ${name} WITH (FORCE)`); }
  });
  it.skipIf(!NOMARK.mongo)('MongoDB: install --write termina en 3 sin crear nada y plan no muta', async () => {
    const name = newMongoName(); const t = mongoTarget(name, NOMARK.mongo);
    const w = await run(['install', '--store', 'mongo', '--uri-env', 'U', '--database', name, '--write', '--confirm-target', planFingerprint(t, pkg)], { U: NOMARK.mongo! });
    expect(w.code).toBe(3); expect(w.text).toContain('NOT_DISPOSABLE');
    const plan = await run(['plan', '--store', 'mongo', '--uri-env', 'U', '--database', name], { U: NOMARK.mongo! }); expect(plan.code).toBe(0);
    expect(await collectionsOf(name, NOMARK.mongo)).toEqual([]);
  });
});


