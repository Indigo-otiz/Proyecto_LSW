// Errores saneados del libro (MIG-05, OJP-11): una causa clasificada fija; jamás texto, direcciones, usuarios, claves ni cuerpos del servicio. Sin Docker.
import { describe, expect, it } from 'vitest';
import { randomUUID } from 'node:crypto';
import { JournalError } from '../../projects/rest-api/options_api/src/journal/index.js';
import { InMemoryLedger, MongoLedger, PostgresLedger, createLedgerRouter } from '../../projects/rest-api/options_api/src/ledger/index.js';
import { OWNER_A, deposit, scopeFor } from './helpers.js';

const SECRETS = ['CLAVE-SECRETA-DE-PRUEBA', 'usuario-db', 'db.interno.ejemplo', '10.1.2.3', 'mongodb://', 'postgres://', 'service_role', 'Bearer ', 'apikey'];
const CODES = ['JOURNAL_UNAVAILABLE', 'JOURNAL_CONFLICT', 'JOURNAL_CONTRACT', 'JOURNAL_NOT_READY'];
const everything = (e: unknown): string => { const o = e as Record<string, unknown>; return [JSON.stringify(e, Object.getOwnPropertyNames(e as object)), String(o.message), String(o.stack), String(o.cause ?? '')].join('\n'); };
const expectClean = (e: unknown): void => {
  expect(e).toBeInstanceOf(JournalError); expect(CODES).toContain((e as { code?: string }).code);
  const text = everything(e); for (const s of SECRETS) expect(text, `filtra «${s}»`).not.toContain(s);
  expect(Object.getOwnPropertyNames(e as object).sort()).toEqual(['code', 'message', 'name', 'stack']);
};

const acc = randomUUID(); const scope = { datastore: 'POSTGRES_SUPABASE' as const, ownerRef: OWNER_A, sid: 's' };
const evil = JSON.stringify({ code: '42501', message: 'permission denied user=usuario-db host=db.interno.ejemplo 10.1.2.3 password=CLAVE-SECRETA-DE-PRUEBA', details: 'postgres://usuario-db:CLAVE-SECRETA-DE-PRUEBA@db.interno.ejemplo/db', hint: 'Bearer CLAVE-SECRETA-DE-PRUEBA apikey service_role' });
const stub = (status: number, body = evil) => (async () => new Response(body, { status })) as unknown as typeof fetch;

describe('PostgreSQL: cuerpos de error hostiles en cada operación', () => {
  for (const status of [400, 401, 403, 404, 409, 422, 500, 502, 503]) {
    it(`HTTP ${status}`, async () => {
      const port = new PostgresLedger({ restBaseUrl: 'http://usuario-db:CLAVE-SECRETA-DE-PRUEBA@db.interno.ejemplo:5432/rest/v1', apiKey: 'CLAVE-SECRETA-DE-PRUEBA', http: stub(status) });
      const ops = [() => port.appendLedger(scope, deposit(acc, 1)), () => port.readLast(scope, acc), () => port.readByKey(scope, acc, { movementType: 'DEPOSIT_CASH', referenceType: 'MANUAL_DEPOSIT', referenceId: 'x' }), () => port.list(scope, acc)];
      for (const op of ops) expectClean(await op().catch((x) => x));
    });
  }
  it('ready() con cuerpos hostiles solo informa nombres propios de objetos', async () => {
    for (const status of [400, 404, 500]) {
      const r = await new PostgresLedger({ restBaseUrl: 'http://db.interno.ejemplo', http: stub(status) }).ready();
      expect(r.ok).toBe(false); for (const s of SECRETS) expect(JSON.stringify(r)).not.toContain(s);
      for (const m of r.missing) expect(m).toMatch(/^f2a_[a-z_]+(\.[a-z_]+)?$/);
    }
  });
  it('un error de red con credenciales en la URL, y una página HTML, no se propagan', async () => {
    const net = (async () => { throw new TypeError('fetch failed: connect ECONNREFUSED 10.1.2.3:5432 usuario-db:CLAVE-SECRETA-DE-PRUEBA'); }) as unknown as typeof fetch;
    expectClean(await new PostgresLedger({ restBaseUrl: 'http://usuario-db:CLAVE-SECRETA-DE-PRUEBA@10.1.2.3:5432', apiKey: 'CLAVE-SECRETA-DE-PRUEBA', http: net }).readLast(scope, acc).catch((x) => x));
    expectClean(await new PostgresLedger({ restBaseUrl: 'http://x', http: stub(502, '<html>postgres://usuario-db:CLAVE-SECRETA-DE-PRUEBA@db.interno.ejemplo</html>') }).list(scope, acc).catch((x) => x));
  });
});

describe('MongoDB: errores del controlador con secretos', () => {
  const MSG = 'MongoServerSelectionError: connect ECONNREFUSED 10.1.2.3:27017 mongodb://usuario-db:CLAVE-SECRETA-DE-PRUEBA@db.interno.ejemplo/db';
  const dbThrowing = (err: Error) => { const fail = () => { throw err; }; const col = { insertOne: fail, findOne: fail, find: fail, indexes: fail }; return { collection: () => col, listCollections: () => ({ toArray: fail }) } as never; };
  for (const [name, code] of [['selección de servidor', undefined], ['autenticación', 13], ['validación', 121]] as const) {
    it(name, async () => {
      const err = Object.assign(new Error(`${name} ${MSG}`), code === undefined ? {} : { code });
      const port = new MongoLedger({ db: dbThrowing(err), timeoutMs: 200 }); const ms = { datastore: 'MONGODB' as const, ownerRef: OWNER_A, sid: 's' };
      for (const op of [() => port.appendLedger(ms, deposit(acc, 1)), () => port.readLast(ms, acc), () => port.readByKey(ms, acc, { movementType: 'DEPOSIT_CASH', referenceType: 'MANUAL_DEPOSIT', referenceId: 'x' }), () => port.list(ms, acc)]) {
        const e = await op().catch((x) => x); expectClean(e); expect(e.code).toBe('JOURNAL_UNAVAILABLE');
      }
      expect(await port.ready()).toEqual({ ok: false, missing: [], reason: 'UNAVAILABLE' });
    });
  }
});

describe('el router reduce cualquier error ajeno al contrato y el conflicto es opaco', () => {
  it('un puerto que lanza un TypeError con secretos sale como JOURNAL_UNAVAILABLE fijo', async () => {
    const base = new InMemoryLedger({ datastore: 'MONGODB' });
    const raw = () => { throw new TypeError('mongodb://usuario-db:CLAVE-SECRETA-DE-PRUEBA@db.interno.ejemplo 10.1.2.3 Bearer service_role'); };
    const leaky = Object.assign(Object.create(base), { appendLedger: raw, readLast: raw, readByKey: raw, list: raw });
    const { port, scope: s } = await createLedgerRouter({ mode: 'isolated', allowNonDurable: true, ports: { MONGODB: leaky } }).portFor({ email: OWNER_A, datastore: 'MONGODB', sid: 'x' });
    for (const op of [() => port.appendLedger(s, deposit(acc, 1)), () => port.readLast(s, acc), () => port.list(s, acc)]) { const e = await op().catch((x) => x); expectClean(e); expect(e.code).toBe('JOURNAL_UNAVAILABLE'); }
  });
  it('el conflicto de otro dueño no contiene dueño, cuenta, referencias ni estado ajenos', async () => {
    const port = new InMemoryLedger({ datastore: 'MONGODB' }); const ms = (o: string) => ({ datastore: 'MONGODB' as const, ownerRef: o, sid: 's' });
    await port.appendLedger(ms(OWNER_A), deposit(acc, 1, { referenceId: 'ref-ajena-777' }));
    const e = await port.appendLedger(ms('otra@ficticio.test'), deposit(acc, 2)).catch((x) => x);
    expect(e.code).toBe('JOURNAL_CONFLICT');
    for (const leak of [OWNER_A, acc, 'ref-ajena-777', 'DEPOSIT_CASH']) expect(everything(e)).not.toContain(leak);
  });
});
