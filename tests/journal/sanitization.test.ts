// Grupo G (5.2) / OJP-11: los errores del journal son una causa clasificada fija; jamás conservan texto, direcciones, usuarios, claves
// ni cuerpos de error del servicio. Sin Docker: servicios simulados que responden con secretos en sus errores.
import { describe, expect, it } from 'vitest';
import { randomUUID } from 'node:crypto';
import { InMemoryOrderJournal, JournalError, MongoOrderJournal, PostgresOrderJournal, createOrderJournalRouter } from '../../projects/rest-api/options_api/src/journal/index.js';
import type { OrderJournalPort } from '../../projects/rest-api/options_api/src/journal/index.js';
import { OWNER_A, codeOf, makeIntent, scopeFor } from './helpers.js';

const SECRETS = ['CLAVE-SECRETA-DE-PRUEBA', 'usuario-db', 'db.interno.ejemplo', '10.1.2.3', 'mongodb://', 'postgres://', 'service_role', 'Bearer ', 'apikey'];
const CODES = ['JOURNAL_UNAVAILABLE', 'JOURNAL_CONFLICT', 'JOURNAL_CONTRACT', 'JOURNAL_NOT_READY'];

/** Todo lo que un llamador o un registro podría ver de un error: propiedades propias, mensaje y pila. */
const everything = (e: unknown): string => {
  const o = e as Record<string, unknown>;
  return [JSON.stringify(e, Object.getOwnPropertyNames(e as object)), String(o.message), String(o.stack), String(o.cause ?? '')].join('\n');
};
const expectClean = (e: unknown): void => {
  expect(CODES).toContain((e as { code?: string }).code);
  const text = everything(e);
  for (const s of SECRETS) expect(text, `filtra «${s}»`).not.toContain(s);
  expect(Object.getOwnPropertyNames(e as object).sort()).toEqual(['code', 'message', 'name', 'stack']);
};

const scope = { datastore: 'POSTGRES_SUPABASE' as const, ownerRef: OWNER_A, sid: 's' };
const evilBody = JSON.stringify({ code: '42501', message: `permission denied for table f2a_order_intents user=usuario-db host=db.interno.ejemplo 10.1.2.3 password=CLAVE-SECRETA-DE-PRUEBA`, details: 'postgres://usuario-db:CLAVE-SECRETA-DE-PRUEBA@db.interno.ejemplo/db', hint: 'Bearer CLAVE-SECRETA-DE-PRUEBA apikey service_role' });
const stubStatus = (status: number, body = evilBody) => (async () => new Response(body, { status })) as unknown as typeof fetch;

describe('PostgreSQL por PostgREST: respuestas de error con secretos', () => {
  for (const status of [400, 401, 403, 404, 409, 422, 500, 502, 503]) {
    it(`HTTP ${status} en cada operación produce un error clasificado y sin datos del servicio`, async () => {
      const port = new PostgresOrderJournal({ restBaseUrl: 'http://usuario-db:CLAVE-SECRETA-DE-PRUEBA@db.interno.ejemplo:5432/rest/v1', apiKey: 'CLAVE-SECRETA-DE-PRUEBA', http: stubStatus(status) });
      const acc = randomUUID(); const id = randomUUID();
      const ops: Array<() => Promise<unknown>> = [
        () => port.append(scope, makeIntent(acc)),
        () => port.transition(scope, id, { expectedRevision: 1, expectedStatus: 'CREATED' }, { status: 'SUBMITTED' }),
        () => port.getById(scope, id), () => port.getByClientOrderId(scope, 'ord-xxxxxxxx'),
        () => port.listByAccount(scope, acc), () => port.listUnresolved(scope),
      ];
      for (const op of ops) { const e = await op().catch((x) => x); expect(e).toBeInstanceOf(JournalError); expectClean(e); }
    });
  }
  it('ready() con cuerpos hostiles solo informa nombres propios de objetos, nunca texto del servicio', async () => {
    for (const status of [400, 404, 500]) {
      const r = await new PostgresOrderJournal({ restBaseUrl: 'http://db.interno.ejemplo', http: stubStatus(status) }).ready();
      expect(r.ok).toBe(false);
      const text = JSON.stringify(r);
      for (const s of SECRETS) expect(text).not.toContain(s);
      for (const m of r.missing) expect(m).toMatch(/^f2a_[a-z_]+(\.[a-z_]+)?$/);
    }
  });
  it('un error de red con la dirección y las credenciales en la URL no se filtra', async () => {
    const http = (async () => { throw new TypeError('fetch failed: connect ECONNREFUSED 10.1.2.3:5432 usuario-db:CLAVE-SECRETA-DE-PRUEBA'); }) as unknown as typeof fetch;
    const port = new PostgresOrderJournal({ restBaseUrl: 'http://usuario-db:CLAVE-SECRETA-DE-PRUEBA@10.1.2.3:5432', apiKey: 'CLAVE-SECRETA-DE-PRUEBA', http });
    const e = await port.append(scope, makeIntent(randomUUID())).catch((x) => x);
    expect(e.code).toBe('JOURNAL_UNAVAILABLE'); expectClean(e);
    expect((await port.ready()).reason).toBe('UNAVAILABLE');
  });
  it('un cuerpo que no es JSON o es una página HTML tampoco se propaga', async () => {
    const port = new PostgresOrderJournal({ restBaseUrl: 'http://x', http: stubStatus(502, '<html>postgres://usuario-db:CLAVE-SECRETA-DE-PRUEBA@db.interno.ejemplo</html>') });
    expectClean(await port.listUnresolved(scope).catch((x) => x));
  });
});

describe('MongoDB: errores del controlador con secretos', () => {
  const boom = (msg: string, code?: number) => { const e = new Error(msg) as Error & { code?: number }; if (code !== undefined) e.code = code; return e; };
  const MSG = 'MongoServerSelectionError: connect ECONNREFUSED 10.1.2.3:27017 mongodb://usuario-db:CLAVE-SECRETA-DE-PRUEBA@db.interno.ejemplo/db';
  const dbThrowing = (err: Error) => {
    const fail = () => { throw err; };
    const col = { insertOne: fail, findOne: fail, find: fail, findOneAndUpdate: fail, indexes: fail };
    return { collection: () => col, listCollections: () => ({ toArray: fail }) } as never;
  };
  for (const [name, err] of [['selección de servidor', boom(MSG)], ['autenticación (13)', boom(`Authentication failed. ${MSG}`, 13)], ['permisos (13)', boom(`not authorized on db to execute command ${MSG}`, 13)], ['validación (121)', boom(`Document failed validation ${MSG}`, 121)]] as const) {
    it(`${name}: cada operación es «no disponible» y sin datos del servicio`, async () => {
      const port = new MongoOrderJournal({ db: dbThrowing(err), timeoutMs: 200 });
      const mscope = { datastore: 'MONGODB' as const, ownerRef: OWNER_A, sid: 's' };
      const acc = randomUUID(); const id = randomUUID();
      const ops: Array<() => Promise<unknown>> = [
        () => port.append(mscope, makeIntent(acc)),
        () => port.transition(mscope, id, { expectedRevision: 1, expectedStatus: 'CREATED' }, { status: 'SUBMITTED' }),
        () => port.getById(mscope, id), () => port.getByClientOrderId(mscope, 'ord-xxxxxxxx'),
        () => port.listByAccount(mscope, acc), () => port.listUnresolved(mscope),
      ];
      for (const op of ops) { const e = await op().catch((x) => x); expect(e).toBeInstanceOf(JournalError); expect(e.code).toBe('JOURNAL_UNAVAILABLE'); expectClean(e); }
      expect(await port.ready()).toEqual({ ok: false, missing: [], reason: 'UNAVAILABLE' });
    });
  }
});

describe('el router reduce cualquier error ajeno al contrato (OJP-11)', () => {
  const leaky = (datastore: 'MONGODB' | 'POSTGRES_SUPABASE') => {
    const base = new InMemoryOrderJournal({ datastore });
    const raw = () => { throw new TypeError(`MongoServerError mongodb://usuario-db:CLAVE-SECRETA-DE-PRUEBA@db.interno.ejemplo 10.1.2.3 Bearer service_role`); };
    return Object.assign(Object.create(base), { append: raw, transition: raw, getById: raw, getByClientOrderId: raw, listByAccount: raw, listUnresolved: raw }) as OrderJournalPort;
  };
  it('un error que no es de su contrato sale como JOURNAL_UNAVAILABLE fijo, sin texto original ni causa', async () => {
    const router = createOrderJournalRouter({ mode: 'isolated', allowNonDurable: true, ports: { MONGODB: leaky('MONGODB') } });
    const { port, scope: s } = await router.portFor({ email: OWNER_A, datastore: 'MONGODB', sid: 'sid' });
    const calls = [
      () => port.append(s, makeIntent(randomUUID())), () => port.getById(s, randomUUID()), () => port.listUnresolved(s),
      () => port.transition(s, randomUUID(), { expectedRevision: 1, expectedStatus: 'CREATED' }, { status: 'SUBMITTED' }),
    ];
    for (const c of calls) { const e = await c().catch((x) => x); expect(e).toBeInstanceOf(JournalError); expect(e.code).toBe('JOURNAL_UNAVAILABLE'); expectClean(e); }
  });
  it('los errores propios del contrato (conflicto, contrato) pasan sin cambios', async () => {
    const router = createOrderJournalRouter({ mode: 'isolated', allowNonDurable: true, ports: { MONGODB: new InMemoryOrderJournal({ datastore: 'MONGODB' }) } });
    const { port, scope: s } = await router.portFor({ email: OWNER_A, datastore: 'MONGODB', sid: 'sid' });
    expect(await codeOf(port.transition(s, randomUUID(), { expectedRevision: 1, expectedStatus: 'CREATED' }, { status: 'SUBMITTED' }))).toBe('JOURNAL_CONFLICT');
    expect(await codeOf(port.listByAccount(s, randomUUID(), { limit: 0 }))).toBe('JOURNAL_CONTRACT');
  });
  it('el modo inactivo, un principal inválido y un puerto ausente dan causas fijas sin eco del valor recibido', async () => {
    const r = createOrderJournalRouter({ mode: 'CLAVE-SECRETA-DE-PRUEBA', ports: {} });
    const e = await r.portFor({ email: 'a@b.test', datastore: 'MONGODB', sid: 's' }).catch((x) => x);
    expect(e.code).toBe('JOURNAL_NOT_READY'); expectClean(e);
    const r2 = createOrderJournalRouter({ mode: 'isolated', ports: {}, allowNonDurable: true });
    const e2 = await r2.portFor({ email: 'a@b.test', datastore: 'usuario-db' as never, sid: 's' }).catch((x) => x);
    expectClean(e2);
  });
});

describe('conflicto opaco (OJP-05/11)', () => {
  it('el error de otro dueño no contiene ni el dueño, ni los identificadores, ni el estado ajenos', async () => {
    const port = new InMemoryOrderJournal({ datastore: 'MONGODB' });
    const ms = (o: string) => ({ datastore: 'MONGODB' as const, ownerRef: o, sid: 's' });
    const acc = randomUUID();
    const mine = makeIntent(acc, { status: 'ACCEPTED', brokerOrderId: 'BRK-AJENO-777' });
    await port.append(ms(OWNER_A), mine);
    const e = await port.append(ms('otra@ficticio.test'), { ...mine, id: randomUUID(), ownerRef: 'otra@ficticio.test' }).catch((x) => x);
    expect(e.code).toBe('JOURNAL_CONFLICT');
    const text = everything(e);
    for (const leak of [OWNER_A, mine.id, mine.clientOrderId, 'BRK-AJENO-777', 'ACCEPTED', acc]) expect(text).not.toContain(leak);
  });
});
