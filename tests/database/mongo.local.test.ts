// Instalador MongoDB contra una instancia efimera con autenticacion (Docker local): colecciones, indices, semillas, recuperacion, bloqueos y planos.
import { afterAll, describe, expect, it, vi } from 'vitest';
import { MongoClient } from 'mongodb';
// @ts-expect-error módulos .mjs sin tipos
import { openMongo, verifyMongo, stepsOf, detectMongo } from '../../scripts/database/mongo.mjs';
// @ts-expect-error módulos .mjs sin tipos
import { main } from '../../scripts/database/cli.mjs';
import { NOMARK, dropMongoDb, ENV, hasMongo, installMongoWith, mongoTarget, newMongoName, pkg, rand, type Any } from './helpers.js';

vi.setConfig({ testTimeout: 60000, hookTimeout: 60000 });
if (!hasMongo) console.warn('[instalador] OMITIDAS: las pruebas MongoDB requieren los almacenes efimeros. Ejecute: bash tests/database/run-local.sh');

const dbs: string[] = []; const users: string[] = [];
const fresh = () => { const n = newMongoName(); dbs.push(n); return n; };
async function withAdmin<T>(fn: (c: MongoClient) => Promise<T>) { const c = new MongoClient(ENV.mongoAdmin!); await c.connect(); try { return await fn(c); } finally { await c.close(); } }
async function verify(name: string, appUri?: string) {
  const t = mongoTarget(name); const { client, db } = await openMongo(t);
  try { return await verifyMongo(t, pkg, db, appUri ? { appTarget: mongoTarget(name, appUri) } : {}); } finally { await client.close(); }
}
async function createUser(roles: Any[], name = `sx_${rand()}`) {
  await withAdmin((c) => c.db('admin').command({ createUser: name, pwd: 'p', roles })); users.push(name);
  return ENV.mongoAdmin!.replace('root:rootpw', `${name}:p`);
}
const rejects = async (p: Promise<any>, code: string) => { try { await p; } catch (e: any) { expect(e.code).toBe(code); return; } throw new Error(`se esperaba ${code}`); };
const boom = (point: string) => (p: string) => { if (p === point) throw new Error(`corte en ${p}`); };
const counts = (name: string) => withAdmin(async (c) => { const d = c.db(name); return { providers: await d.collection('marketDataProviders').countDocuments(), defaults: await d.collection('marketDataDefaults').countDocuments(), catalogs: await d.collection('catalogs').countDocuments() }; });
const REG = pkg.mongo.registry.collection as string;

afterAll(async () => {
  for (const n of dbs) await dropMongoDb(n).catch(() => {});
  await withAdmin(async (c) => { for (const u of users) await c.db('admin').command({ dropUser: u }).catch(() => {}); });
});

describe.skipIf(!hasMongo)('MongoDB: instalacion nueva', () => {
  it('crea ocho colecciones de aplicacion y el registro, con indices y validador exactos, y nada mas', async () => {
    const name = fresh(); const r = await installMongoWith(name);
    expect(r.executed).toBe(true); expect(r.steps).toHaveLength(stepsOf(pkg).length - 1);
    const v = await verify(name);
    expect(v).toMatchObject({ state: 'COMPLETE', structural: 'PASS', integral: 'PARCIAL', pending: ['cuenta_aplicacion'], registry: { version: '1.0.0', phase: 'COMPLETE', ...pkg.hashes.mongo } });
    expect(v.structure.status).toBe('PASS'); expect(v.seeds.status).toBe('PASS'); expect(v.planes.cuenta_aplicacion.status).toBe('NO_VERIFICADO');
    await withAdmin(async (c) => {
      const cols = (await c.db(name).listCollections().toArray()).map((x) => x.name).sort();
      expect(cols).toEqual(['catalogs', 'brokerCredentials', 'brokerVerifications', 'marketDataDefaults', 'marketDataProviders', 'orderIntents', REG, 'syncOperations', 'users'].sort());
      for (const absent of ['brokerAccounts', 'cashLedger', 'brokerFills', 'marketDataPreferences', 'simulationRuns']) expect(cols).not.toContain(absent);
      const idx = await c.db(name).collection('users').indexes();
      expect(idx.find((i: Any) => i.name === 'idx_users_global_user_id')).toMatchObject({ key: { globalUserId: 1 }, unique: true, partialFilterExpression: { globalUserId: { $exists: true, $type: 'string' } } });
      expect((await c.db(name).collection('orderIntents').indexes()).map((i: Any) => `${i.name}:${JSON.stringify(i.key)}`)).toEqual(expect.arrayContaining(['idx_order_intents_owner:{"ownerRef":1,"createdAt":-1}']));
      // Sin validadores de dominio: una carga abierta es aceptada; el registro rechaza documentos ajenos a sus formas.
      await c.db(name).collection('users').insertOne({ cualquier: 'cosa' });
      await expect(c.db(name).collection(REG).insertOne({ _id: 'x', otro: 1 })).rejects.toThrow();
      const reg = await c.db(name).collection(REG).find({}).toArray();
      expect(reg).toHaveLength(1); expect(reg[0]).toMatchObject({ _id: '1.0.0', phase: 'COMPLETE' }); // lock liberado
      expect(reg[0].completedSteps).toHaveLength(stepsOf(pkg).length);
    });
  });

  it('las semillas son exactamente las observadas en Atlas, sin usuarios ni credenciales', async () => {
    const name = fresh(); await installMongoWith(name);
    await withAdmin(async (c) => {
      const d = c.db(name);
      const prov = await d.collection('marketDataProviders').find({}, { projection: { _id: 0 } }).toArray();
      expect(prov).toHaveLength(9);
      for (const p of pkg.seeds.mongo.providers as Any[]) expect(prov.find((x) => x.code === p.code)).toEqual({ code: p.code, displayName: p.displayName, enabled: p.enabled, adapterKey: p.adapterKey, capabilities: p.capabilities, revision: 1, ...(p.connectionConfig ? { connectionConfig: p.connectionConfig } : {}) });
      expect(prov.find((x) => x.code === 'WEBULL')!.enabled).toBe(true);
      const defs = (await d.collection('marketDataDefaults').find({}, { projection: { _id: 0 } }).sort({ capability: 1 }).toArray());
      expect(defs.map((x) => `${x.capability}=${x.activeProviderCode}`)).toEqual(pkg.seeds.mongo.defaults.map((x: Any) => `${x.capability}=${x.provider}`));
      const cats = await d.collection('catalogs').find({}, { projection: { _id: 0 } }).sort({ sequence: 1 }).toArray();
      expect(cats).toEqual(pkg.catalogs);
      expect(cats.reduce((n, x) => n + x.values.length, 0)).toBe(60);
      for (const col of ['users', 'syncOperations', 'brokerCredentials', 'brokerVerifications', 'orderIntents']) expect(await d.collection(col).countDocuments(), col).toBe(0);
      expect(JSON.stringify(prov)).not.toMatch(/apiKey|secret/i);
    });
  });

  it('una segunda ejecucion es no-op y conserva los cambios del operador; la entrada retirada se diagnostica sin resembrar', async () => {
    const name = fresh(); await installMongoWith(name);
    const before = await withAdmin((c) => c.db(name).collection(REG).findOne({ _id: '1.0.0' as any }));
    await withAdmin(async (c) => {
      await c.db(name).collection('marketDataProviders').updateOne({ code: 'WEBULL' }, { $set: { enabled: false, displayName: 'Webull editado' } });
      await c.db(name).collection('marketDataDefaults').deleteOne({ capability: 'GREEKS' });
      await c.db(name).collection('marketDataDefaults').updateOne({ capability: 'QUOTE' }, { $set: { activeProviderCode: 'YAHOO_FINANCE' } });
    });
    expect(await installMongoWith(name)).toMatchObject({ executed: false, noop: true });
    const after = await withAdmin((c) => c.db(name).collection(REG).findOne({ _id: '1.0.0' as any }));
    expect(after).toEqual(before);
    await withAdmin(async (c) => {
      expect(await c.db(name).collection('marketDataProviders').findOne({ code: 'WEBULL' })).toMatchObject({ enabled: false, displayName: 'Webull editado' });
      expect(await c.db(name).collection('marketDataDefaults').countDocuments({ capability: 'GREEKS' })).toBe(0);
    });
    const v = await verify(name);
    expect(v.structure.status).toBe('PASS');
    expect(v.seeds.findings).toEqual(expect.arrayContaining([expect.stringContaining('preferencia ausente: GREEKS')]));
    expect(v.seeds.operatorChanges.join('\n')).toMatch(/proveedor WEBULL[\s\S]*preferencia QUOTE/);
  });

  it('la deriva (indice distinto, indice ausente, validador anadido) se informa por objeto y no se repara', async () => {
    const name = fresh(); await installMongoWith(name);
    await withAdmin(async (c) => {
      const d = c.db(name);
      await d.collection('users').dropIndex('idx_users_email'); await d.collection('users').createIndex({ email: 1 }, { name: 'idx_users_email' }); // ya no es unico
      await d.collection('orderIntents').dropIndex('idx_order_intents_owner');
      await d.command({ collMod: 'catalogs', validator: { $jsonSchema: { bsonType: 'object' } } });
    });
    const v = await verify(name); const text = v.structure.findings.join('\n');
    expect(v.structure.status).toBe('FAIL');
    expect(text).toMatch(/users\.idx_users_email: indice distinto/);
    expect(text).toMatch(/orderIntents\.idx_order_intents_owner: indice ausente/);
    expect(text).toMatch(/catalogs: tiene un validador/);
    expect((await verify(name)).structure.findings).toEqual(v.structure.findings);
  });
});

describe.skipIf(!hasMongo)('MongoDB: recuperacion, bloqueo y guardas', () => {
  const points = ['mongo:registry', 'mongo:before:collection:users', 'mongo:after:collection:orderIntents', 'mongo:after:index:users:idx_users_email', 'mongo:after:index:catalogs:idx_catalogs_id', 'mongo:after:seed:providers', 'mongo:before:seed:catalogs'];
  it.each(points)('un corte en %s deja una instalacion parcial reconocida que resume converge sin duplicar', async (point) => {
    const name = fresh();
    await expect(installMongoWith(name, { hooks: boom(point) })).rejects.toThrow(/corte/);
    const t = mongoTarget(name); const { client, db } = await openMongo(t);
    try { expect(await detectMongo(db, pkg)).toMatchObject({ state: 'PARTIAL' }); expect(await db.collection(REG).countDocuments({ _id: 'installation-lock' as any })).toBe(0); } finally { await client.close(); }
    await rejects(installMongoWith(name), 'RESUME_REQUIRED');
    expect(await installMongoWith(name, { resume: true })).toMatchObject({ executed: true });
    expect(await counts(name)).toEqual({ providers: 9, defaults: 10, catalogs: 7 });
    expect((await verify(name)).structural).toBe('PASS');
  });

  it('un resultado que no puede confirmarse (el indice no se observa tras crearlo) detiene la instalacion sin declarar exito', async () => {
    const name = fresh(); const t = mongoTarget(name); const { client, db } = await openMongo(t);
    const blind: any = new Proxy(db, { get: (o: any, k) => (k === 'collection' ? (n: string) => { const c = o.collection(n); return new Proxy(c, { get: (cc: any, kk) => (kk === 'indexes' ? async () => [] : typeof cc[kk] === 'function' ? cc[kk].bind(cc) : cc[kk]) }); } : typeof o[k] === 'function' ? o[k].bind(o) : o[k]) });
    try {
      const { installMongo } = await import('../../scripts/database/mongo.mjs');
      await rejects(installMongo(t, pkg, blind, { write: true, confirm: (await import('../../scripts/database/manifest.mjs')).planFingerprint(t, pkg) }), 'AMBIGUOUS_WRITE');
      expect((await detectMongo(db, pkg)).state).toBe('PARTIAL');
    } finally { await client.close(); }
  });

  it('una siembra parcial (proveedores borrados tras el corte) se completa solo-insercion sin duplicar lo existente', async () => {
    const name = fresh();
    await expect(installMongoWith(name, { hooks: boom('mongo:after:seed:providers') })).rejects.toThrow(/corte/);
    await withAdmin((c) => c.db(name).collection('marketDataProviders').deleteMany({ code: { $in: ['FMP', 'TRADIER', 'FRED'] } }));
    await installMongoWith(name, { resume: true });
    expect((await counts(name)).providers).toBe(9);
  });

  it('un indice incompatible a medio instalar detiene el resume sin declarar exito ni repararlo', async () => {
    const name = fresh();
    await expect(installMongoWith(name, { hooks: boom('mongo:after:collection:users') })).rejects.toThrow(/corte/);
    await withAdmin((c) => c.db(name).collection('users').createIndex({ email: 1 }, { name: 'idx_users_email' })); // no unico
    await rejects(installMongoWith(name, { resume: true }), 'INCOMPATIBLE_OBJECT');
    const t = mongoTarget(name); const { client, db } = await openMongo(t);
    try { expect((await detectMongo(db, pkg)).state).toBe('PARTIAL'); expect(await db.collection(REG).countDocuments({ _id: 'installation-lock' as any })).toBe(0); } finally { await client.close(); }
  });

  it('carrera inicial: cinco instaladores simultaneos sin registro previo; exactamente uno instala y nada se duplica', async () => {
    const name = fresh();
    const res = await Promise.allSettled(Array.from({ length: 5 }, () => installMongoWith(name)));
    const ok = res.filter((r) => r.status === 'fulfilled').map((r: any) => r.value);
    const ko = res.filter((r) => r.status === 'rejected').map((r: any) => r.reason.code);
    expect(ok.filter((r) => r.executed === true)).toHaveLength(1);
    for (const c of ko) expect(c).toBe('LOCKED');
    expect(ok.length + ko.length).toBe(5);
    expect(await counts(name)).toEqual({ providers: 9, defaults: 10, catalogs: 7 });
    expect((await verify(name)).structural).toBe('PASS');
  });

  it('bloqueo huerfano: no se roba solo; solo se libera con resume explicito y el runId correcto', async () => {
    const name = fresh();
    await expect(installMongoWith(name, { hooks: boom('mongo:after:collection:users') })).rejects.toThrow(/corte/);
    await withAdmin((c) => c.db(name).collection(REG).insertOne({ _id: 'installation-lock' as any, runId: 'ejecucion-muerta', startedAt: new Date(Date.now() - 3600_000) }));
    await rejects(installMongoWith(name, { resume: true }), 'LOCKED');
    await rejects(installMongoWith(name, { resume: true, releaseStaleLock: 'otro-id' }), 'LOCK_MISMATCH');
    await rejects(installMongoWith(name, { releaseStaleLock: 'ejecucion-muerta' }), 'RESUME_REQUIRED');
    expect(await installMongoWith(name, { resume: true, releaseStaleLock: 'ejecucion-muerta' })).toMatchObject({ executed: true });
    expect((await verify(name)).structural).toBe('PASS');
  });

  it('colecciones previas, registro historico, version futura o checksum distinto: rechazo sin escribir', async () => {
    const a = fresh(); await withAdmin((c) => c.db(a).collection('users').insertOne({ x: 1 }));
    await rejects(installMongoWith(a), 'INCOMPATIBLE_TARGET');
    await withAdmin(async (c) => expect((await c.db(a).listCollections().toArray()).map((x) => x.name)).toEqual(['users']));
    const b = fresh(); await withAdmin((c) => c.db(b).collection('sixseven_installation_registry').insertOne({ x: 1 }));
    await rejects(installMongoWith(b), 'INCOMPATIBLE_TARGET');
    const c1 = fresh(); await installMongoWith(c1);
    await withAdmin((c) => c.db(c1).collection(REG).updateOne({ _id: '1.0.0' as any }, { $set: { seedsSha256: '0'.repeat(64) } }));
    await rejects(installMongoWith(c1), 'INCOMPATIBLE_TARGET');
    const d = fresh(); await installMongoWith(d);
    await withAdmin(async (c) => { const col = c.db(d).collection(REG); const doc: Any = await col.findOne({ _id: '1.0.0' as any }); await col.deleteOne({ _id: '1.0.0' as any }); await col.insertOne({ ...doc, _id: '9.0.0' }); });
    await rejects(installMongoWith(d), 'INCOMPATIBLE_TARGET');
    expect((await verify(d)).state).toBe('UNKNOWN');
  });

  it('guardas: sin write solo planifica; confirmacion discordante y base no desechable rechazan sin escribir', async () => {
    const name = fresh(); const t = mongoTarget(name); const { client, db } = await openMongo(t);
    try {
      const planOnly = await (await import('../../scripts/database/mongo.mjs')).installMongo(t, pkg, db, { write: false });
      expect(planOnly).toMatchObject({ executed: false, plan: { state: 'EMPTY', writable: true } });
      expect(await db.listCollections().toArray()).toHaveLength(0);
    } finally { await client.close(); }
    await rejects(installMongoWith(name, { confirm: 'otra-huella' }), 'CONFIRMATION_MISMATCH');
    const bad = `prod_${rand()}`; dbs.push(bad);
    await rejects(installMongoWith(bad), 'NOT_DISPOSABLE');
    await withAdmin(async (c) => expect(await c.db(bad).listCollections().toArray()).toHaveLength(0));
  });

  it('aislamiento entre motores: una invocacion MongoDB no usa ni conecta con la variable de PostgreSQL', async () => {
    const name = fresh(); const out: string[] = [];
    const code = await main(['plan', '--store', 'mongo', '--uri-env', 'M', '--database', name], { M: ENV.mongoAdmin!, SIXSEVEN_INSTALL_PG_URL: 'postgres://x:y@127.0.0.1:1/z' }, (s: string) => out.push(s));
    expect(code).toBe(0); expect(out.join('\n')).toContain('estado: EMPTY');
  });
});

describe.skipIf(!NOMARK.mongo)('MongoDB: servidor local SIN marcador del sandbox', () => {
  it('rechaza toda escritura aunque el host sea de bucle local y la base tenga nombre desechable', async () => {
    const name = newMongoName(); const t = mongoTarget(name, NOMARK.mongo); expect(t.disposableName).toBe(true);
    const { client, db } = await openMongo(t); expect(t.disposable).toBe(false);
    try {
      const { installMongo } = await import('../../scripts/database/mongo.mjs');
      await rejects(installMongo(t, pkg, db, { write: true, confirm: (await import('../../scripts/database/manifest.mjs')).planFingerprint(t, pkg) }), 'NOT_DISPOSABLE');
      expect(await db.listCollections().toArray()).toHaveLength(0);
    } finally { await client.close(); }
  });
});

describe.skipIf(!hasMongo)('MongoDB: plano de la cuenta de aplicacion', () => {
  it('una cuenta limitada a la base pasa; cuentas globales, de solo lectura o sin autenticar fallan; sin credencial es NO VERIFICADO', async () => {
    const name = fresh(); await installMongoWith(name);
    const limited = await createUser([{ role: 'readWrite', db: name }]);
    const wide = await createUser([{ role: 'readWriteAnyDatabase', db: 'admin' }]);
    const reader = await createUser([{ role: 'read', db: name }]);
    const adminish = await createUser([{ role: 'readWrite', db: name }, { role: 'dbAdmin', db: name }, { role: 'userAdmin', db: name }]);
    expect((await verify(name, limited)).planes.cuenta_aplicacion).toEqual({ status: 'PASS', findings: [] });
    expect(await verify(name, limited)).toMatchObject({ structural: 'PASS', integral: 'PASS', pending: [] });
    expect(await verify(name, wide)).toMatchObject({ structural: 'PASS', integral: 'FAIL' });
    const w = (await verify(name, wide)).planes.cuenta_aplicacion; expect(w.status).toBe('FAIL'); expect(w.findings.join(' ')).toMatch(/fuera de la base/);
    const r = (await verify(name, reader)).planes.cuenta_aplicacion; expect(r.status).toBe('FAIL'); expect(r.findings.join(' ')).toMatch(/falta insert/);
    const a = (await verify(name, adminish)).planes.cuenta_aplicacion; expect(a.status).toBe('FAIL'); expect(a.findings.join(' ')).toMatch(/createUser|grantRole/);
    expect((await verify(name, ENV.mongoAdmin!)).planes.cuenta_aplicacion.status).toBe('FAIL'); // la cuenta administrativa no acredita la operacion
    expect((await verify(name)).planes.cuenta_aplicacion.status).toBe('NO_VERIFICADO');
    // La cuenta limitada realmente opera las colecciones de la aplicacion.
    const c = new MongoClient(limited); await c.connect();
    try { await c.db(name).collection('users').insertOne({ email: 'sintetico@ficticio.test' }); expect(await c.db(name).collection('users').countDocuments()).toBe(1); } finally { await c.close(); }
  });
});

describe.skipIf(!hasMongo)('MongoDB: destinos ajenos y orden de las comprobaciones del bloqueo', () => {
  const names = (name: string) => withAdmin(async (c) => (await c.db(name).listCollections().toArray()).map((x) => x.name).sort());
  const staleLock = (name: string, runId: string) => withAdmin(async (c) => { await c.db(name).createCollection(REG, { validator: pkg.mongo.registry.validator }).catch(() => {}); await c.db(name).collection(REG).insertOne({ _id: 'installation-lock' as any, runId, startedAt: new Date(Date.now() - 3600_000) }); });
  const lockDoc = (name: string) => withAdmin((c) => c.db(name).collection(REG).findOne({ _id: 'installation-lock' as any }));
  const foreign: [string, (c: MongoClient, n: string) => Promise<unknown>][] = [
    ['coleccion ajena con datos', (c, n) => c.db(n).collection('clientes').insertOne({ x: 1 })],
    ['coleccion ajena vacia', (c, n) => c.db(n).createCollection('inventario')],
    ['registro del instalador mas una coleccion ajena', async (c, n) => { await c.db(n).createCollection(REG, { validator: pkg.mongo.registry.validator }); await c.db(n).createCollection('otra'); }],
  ];
  it.each(foreign)('%s: install y resume se rechazan sin escribir', async (_n, setup) => {
    const name = fresh(); await withAdmin((c) => setup(c, name) as Promise<unknown>);
    const before = await names(name);
    await rejects(installMongoWith(name), 'INCOMPATIBLE_TARGET');
    await rejects(installMongoWith(name, { resume: true }), 'INCOMPATIBLE_TARGET');
    expect(await names(name)).toEqual(before);
    expect(await verify(name)).toMatchObject({ state: 'FOREIGN', structural: 'FAIL', integral: 'FAIL' });
  });
  it('un destino ajeno o desconocido no pierde su bloqueo: --release-stale-lock no escribe antes de comprobar la compatibilidad', async () => {
    const a = fresh(); await withAdmin((c) => c.db(a).collection('clientes').insertOne({ x: 1 })); await staleLock(a, 'r-ajena');
    await rejects(installMongoWith(a, { resume: true, releaseStaleLock: 'r-ajena' }), 'INCOMPATIBLE_TARGET');
    expect((await lockDoc(a))?.runId).toBe('r-ajena');
    const b = fresh(); await installMongoWith(b);
    await withAdmin(async (c) => { const col = c.db(b).collection(REG); const doc: Any = await col.findOne({ _id: '1.0.0' as any }); await col.deleteOne({ _id: '1.0.0' as any }); await col.insertOne({ ...doc, _id: '9.9.9' }); });
    await staleLock(b, 'r-desconocida');
    await rejects(installMongoWith(b, { resume: true, releaseStaleLock: 'r-desconocida' }), 'INCOMPATIBLE_TARGET');
    expect((await lockDoc(b))?.runId).toBe('r-desconocida');
  });
  it('el bloqueo de una ejecucion activa no se libera automaticamente ni con un runId ajeno; la ejecucion termina', async () => {
    const name = fresh(); let started = false; let open: () => void = () => {}; const gate = new Promise<void>((r) => { open = r; });
    const first = installMongoWith(name, { hooks: async (p: string) => { if (p === 'mongo:before:collection:users') { started = true; await gate; } } });
    while (!started) await new Promise((r) => setTimeout(r, 50));
    const held = (await lockDoc(name))!.runId;
    await rejects(installMongoWith(name, { resume: true }), 'LOCKED');
    await rejects(installMongoWith(name, { resume: true, releaseStaleLock: 'otro' }), 'LOCK_MISMATCH');
    expect((await lockDoc(name))?.runId).toBe(held);
    expect((await lockDoc(name))?.heartbeatAt).toBeInstanceOf(Date);
    // El runId CORRECTO de la ejecucion que sigue activa tampoco libera el bloqueo: coincidir no demuestra que haya terminado.
    await rejects(installMongoWith(name, { resume: true, releaseStaleLock: held }), 'LOCK_ACTIVE');
    expect((await lockDoc(name))?.runId).toBe(held);
    open(); expect(await first).toMatchObject({ executed: true });
    expect(await lockDoc(name)).toBeNull();
    expect((await verify(name)).structural).toBe('PASS');
  });
  it('la liberacion explicita de un bloqueo huerfano sigue funcionando con el destino reconocido', async () => {
    const name = fresh(); await expect(installMongoWith(name, { hooks: boom('mongo:after:collection:users') })).rejects.toThrow(/corte/);
    await staleLock(name, 'r-muerta');
    expect(await installMongoWith(name, { resume: true, releaseStaleLock: 'r-muerta' })).toMatchObject({ executed: true });
    expect((await verify(name)).structural).toBe('PASS');
  });
});

describe.skipIf(!hasMongo)('MongoDB: recuperacion con objetos modificados y resultado parcial', () => {
  const cut = 'mongo:after:index:orderIntents:idx_order_intents_owner';
  const mutations: [string, (c: MongoClient, n: string) => Promise<unknown>, RegExp][] = [
    ['un indice completado eliminado', (c, n) => c.db(n).collection('users').dropIndex('idx_users_email'), /idx_users_email/],
    ['un indice completado recreado sin unique', async (c, n) => { await c.db(n).collection('users').dropIndex('idx_users_email'); await c.db(n).collection('users').createIndex({ email: 1 }, { name: 'idx_users_email' }); }, /idx_users_email/],
    ['una coleccion completada con validador anadido', (c, n) => c.db(n).command({ collMod: 'users', validator: { $jsonSchema: { bsonType: 'object' } } }), /users/],
    ['una coleccion completada eliminada', (c, n) => c.db(n).collection('syncOperations').drop(), /syncOperations/],
    ['el validador del registro retirado', (c, n) => c.db(n).command({ collMod: REG, validator: {} }), /validador del registro/],
  ];
  it.each(mutations)('tras una interrupcion, con %s: resume se detiene sin reparar ni declarar COMPLETE', async (_n, mutate, re) => {
    const name = fresh();
    await expect(installMongoWith(name, { hooks: boom(cut) })).rejects.toThrow(/corte/);
    await withAdmin((c) => mutate(c, name) as Promise<unknown>);
    const err: any = await installMongoWith(name, { resume: true }).catch((e) => e);
    expect(err.code).toBe('INCOMPATIBLE_OBJECT'); expect(err.message).toMatch(re);
    const t = mongoTarget(name); const { client, db } = await openMongo(t);
    try {
      expect(await detectMongo(db, pkg)).toMatchObject({ state: 'PARTIAL', phase: 'IN_PROGRESS' });
      expect(await db.collection(REG).countDocuments({ _id: 'installation-lock' as any })).toBe(0);
    } finally { await client.close(); }
    expect((await verify(name)).structural).toBe('FAIL');
    expect((await counts(name)).providers).toBe(0); // no se sembro nada tras el fallo
  });
  it('antes de declarar COMPLETE se comprueba toda la estructura: un indice ajeno anadido tras el corte detiene el cierre', async () => {
    const name = fresh();
    await expect(installMongoWith(name, { hooks: boom('mongo:after:seed:catalogs') })).rejects.toThrow(/corte/);
    await withAdmin((c) => c.db(name).collection('users').createIndex({ ajeno: 1 }, { name: 'idx_ajeno' }));
    await rejects(installMongoWith(name, { resume: true }), 'INCOMPATIBLE_OBJECT');
    const t = mongoTarget(name); const { client, db } = await openMongo(t);
    try { expect((await detectMongo(db, pkg)).state).toBe('PARTIAL'); } finally { await client.close(); }
  });
  it('resultado integral: PARCIAL sin cuenta de aplicacion (codigo 5), PASS con cuenta limitada (0), FAIL con cuenta global (1)', async () => {
    const name = fresh(); await installMongoWith(name);
    const limited = await createUser([{ role: 'readWrite', db: name }]); const wide = await createUser([{ role: 'readWriteAnyDatabase', db: 'admin' }]);
    const run = async (env: Record<string, string>, extra: string[]) => { const out: string[] = []; const code = await main(['verify', '--store', 'mongo', '--uri-env', 'M', '--database', name, ...extra], { M: ENV.mongoAdmin!, ...env }, (s: string) => out.push(s)); return { code, text: out.join('\n') }; };
    const p = await run({}, []); expect(p.code).toBe(5); expect(p.text).toContain('resultado estructural: PASS'); expect(p.text).toContain('resultado integral: PARCIAL (planos NO VERIFICADO: cuenta_aplicacion)');
    const ok = await run({ A: limited }, ['--app-uri-env', 'A']); expect(ok.code).toBe(0); expect(ok.text).toContain('resultado integral: PASS');
    const ko = await run({ A: wide }, ['--app-uri-env', 'A']); expect(ko.code).toBe(1); expect(ko.text).toContain('resultado estructural: PASS'); expect(ko.text).toContain('resultado integral: FAIL');
  });
});

describe.skipIf(!hasMongo)('MongoDB: condiciones finales (bloqueo, destino parcial ajeno y semillas)', () => {
  const lastingLock = (name: string, extra: Any) => withAdmin(async (c) => { await c.db(name).collection(REG).insertOne({ _id: 'installation-lock' as any, runId: 'r-x', ...extra }); });
  it('un bloqueo con actividad reciente no se libera ni con su runId correcto; con inactividad prolongada y el destino reconocido, solo de forma explicita', async () => {
    const name = fresh(); await expect(installMongoWith(name, { hooks: boom('mongo:after:collection:users') })).rejects.toThrow(/corte/);
    await lastingLock(name, { startedAt: new Date(Date.now() - 3600_000), heartbeatAt: new Date() });
    await rejects(installMongoWith(name, { resume: true, releaseStaleLock: 'r-x' }), 'LOCK_ACTIVE');
    expect(await withAdmin((c) => c.db(name).collection(REG).countDocuments({ _id: 'installation-lock' as any }))).toBe(1);
    await withAdmin((c) => c.db(name).collection(REG).updateOne({ _id: 'installation-lock' as any }, { $set: { heartbeatAt: new Date(Date.now() - 3600_000) } }));
    expect(await installMongoWith(name, { resume: true, releaseStaleLock: 'r-x' })).toMatchObject({ executed: true });
  });
  it('un destino parcial con registro valido que luego contiene colecciones ajenas se rechaza sin escribir ni liberar su bloqueo', async () => {
    const name = fresh(); await expect(installMongoWith(name, { hooks: boom('mongo:after:collection:users') })).rejects.toThrow(/corte/);
    await withAdmin((c) => c.db(name).createCollection('ajena')); await lastingLock(name, { startedAt: new Date(Date.now() - 3600_000), heartbeatAt: new Date(Date.now() - 3600_000) });
    const before = await withAdmin(async (c) => (await c.db(name).listCollections().toArray()).map((x) => x.name).sort());
    await rejects(installMongoWith(name, { resume: true }), 'INCOMPATIBLE_TARGET');
    await rejects(installMongoWith(name, { resume: true, releaseStaleLock: 'r-x' }), 'INCOMPATIBLE_TARGET');
    expect(await withAdmin(async (c) => (await c.db(name).listCollections().toArray()).map((x) => x.name).sort())).toEqual(before);
    expect(await withAdmin((c) => c.db(name).collection(REG).countDocuments({ _id: 'installation-lock' as any }))).toBe(1);
    expect(await verify(name)).toMatchObject({ state: 'FOREIGN', structural: 'FAIL', integral: 'FAIL' });
  });
  const missing: [string, string, (c: MongoClient, n: string) => Promise<unknown>, RegExp, () => Promise<number> | number][] = [
    ['un proveedor retirado tras su paso', 'mongo:before:seed:defaults', (c, n) => c.db(n).collection('marketDataProviders').deleteOne({ code: 'FMP' }), /proveedor ausente: FMP/, () => 8],
    ['una preferencia retirada tras su paso', 'mongo:before:seed:catalogs', (c, n) => c.db(n).collection('marketDataDefaults').deleteOne({ capability: 'GREEKS' }), /preferencia ausente: GREEKS/, () => 9],
  ];
  it.each(missing)('con %s, antes de COMPLETE se detiene sin restaurarla ni declarar COMPLETE', async (_n, point, mutate, re, expected) => {
    const name = fresh(); await expect(installMongoWith(name, { hooks: boom(point) })).rejects.toThrow(/corte/);
    await withAdmin((c) => mutate(c, name) as Promise<unknown>);
    const err: any = await installMongoWith(name, { resume: true }).catch((e) => e);
    expect(err.code).toBe('SEEDS_MISSING'); expect(err.message).toMatch(re);
    const t = mongoTarget(name); const { client, db } = await openMongo(t);
    try { expect((await detectMongo(db, pkg)).state).toBe('PARTIAL'); } finally { await client.close(); }
    const c = await counts(name); expect(point.includes('defaults') ? c.providers : c.defaults).toBe(expected()); // lo retirado no se restauro
  });
  it('una instalacion completa normal sigue cerrando: las semillas requeridas estan presentes', async () => {
    const name = fresh(); expect(await installMongoWith(name)).toMatchObject({ executed: true });
    expect((await verify(name)).structural).toBe('PASS');
  });
});
