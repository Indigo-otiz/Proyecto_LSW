// OJP-14 (re-VERIFY de #97): `ready()` está acotado en TODO su camino. Operaciones estancadas, sin Docker ni red:
// una consulta que nunca responde no deja bloqueada la puerta de disponibilidad ni escribe nada ni cae a otro almacén.
import { afterEach, describe, expect, it, vi } from 'vitest';
import { InMemoryOrderJournal, MongoOrderJournal, PostgresOrderJournal, createOrderJournalRouter, withDeadline } from '../../projects/rest-api/options_api/src/journal/index.js';
import { codeOf } from './helpers.js';

const never = <T>() => new Promise<T>(() => undefined);

/** Base MongoDB falsa cuyas lecturas se estancan; registra cualquier llamada de escritura. */
function stalledDb(stall: 'listCollections' | 'indexes' | 'none' = 'listCollections') {
  const calls: string[] = [];
  const writes = new Proxy({}, { get: (_t, name) => () => { calls.push(`ESCRITURA:${String(name)}`); throw new Error('no debe escribir'); } });
  const collection = {
    indexes: (o?: unknown) => { calls.push(`indexes:${JSON.stringify(o)}`); return stall === 'indexes' ? never() : Promise.resolve([{ key: { clientOrderId: 1 }, unique: true }]); },
    insertOne: writes, updateOne: writes, findOneAndUpdate: writes, deleteMany: writes,
  };
  const db = {
    listCollections: (f: unknown, o?: unknown) => { calls.push(`listCollections:${JSON.stringify([f, o])}`); return { toArray: () => (stall === 'listCollections' ? never() : Promise.resolve([{ name: 'orderIntents' }])) }; },
    collection: () => collection,
  };
  return { db: db as never, calls };
}

afterEach(() => { vi.useRealTimers(); });

describe('withDeadline', () => {
  it('rechaza como no disponible al vencer y no deja temporizadores pendientes al resolver', async () => {
    vi.useFakeTimers();
    const slow = withDeadline(100, () => never<number>());
    const assertion = expect(slow).rejects.toMatchObject({ code: 'JOURNAL_UNAVAILABLE' });
    await vi.advanceTimersByTimeAsync(100);
    await assertion;
    expect(await withDeadline(100, async () => 7)).toBe(7);
    expect(vi.getTimerCount()).toBe(0);
  });
  it('propaga el error original si la operación falla antes del plazo', async () => {
    expect(await codeOf(withDeadline(100, async () => { throw new Error('x'); }))).toMatch(/^OTRO/);
  });
});

describe('MongoOrderJournal.ready() acotado en todo su camino', () => {
  for (const stall of ['listCollections', 'indexes'] as const) {
    it(`si ${stall} no responde, ready() termina como no disponible en el plazo (reloj controlado)`, async () => {
      vi.useFakeTimers();
      const { db, calls } = stalledDb(stall);
      const port = new MongoOrderJournal({ db, timeoutMs: 3000 });
      let settled = false;
      const p = port.ready().then((r) => { settled = true; return r; });
      await vi.advanceTimersByTimeAsync(2999);
      expect(settled).toBe(false);
      await vi.advanceTimersByTimeAsync(1);
      expect(await p).toEqual({ ok: false, missing: [], reason: 'UNAVAILABLE' });
      expect(calls.some((c) => c.startsWith('ESCRITURA'))).toBe(false);
    });
  }

  it('con tiempo real y un plazo corto, la respuesta llega acotada', async () => {
    const { db } = stalledDb('listCollections');
    const port = new MongoOrderJournal({ db, timeoutMs: 60 });
    const t0 = Date.now();
    expect(await port.ready()).toMatchObject({ ok: false, reason: 'UNAVAILABLE' });
    expect(Date.now() - t0).toBeLessThan(2000);
  });

  it('las dos lecturas piden además maxTimeMS al servidor y ninguna escribe', async () => {
    const { db, calls } = stalledDb('none');
    const r = await new MongoOrderJournal({ db, timeoutMs: 1234 }).ready();
    expect(r).toEqual({ ok: true, missing: [] });
    expect(calls.join('|')).toContain('"maxTimeMS":1234');
    expect(calls.filter((c) => c.startsWith('listCollections') || c.startsWith('indexes'))).toHaveLength(2);
    expect(calls.some((c) => c.startsWith('ESCRITURA'))).toBe(false);
  });

  it('el router no queda bloqueado: portFor falla como no disponible, no memoriza y no usa otro almacén', async () => {
    vi.useFakeTimers();
    const { db } = stalledDb('listCollections');
    const other = new InMemoryOrderJournal({ datastore: 'POSTGRES_SUPABASE' });
    const otherReady = vi.spyOn(other, 'ready');
    const router = createOrderJournalRouter({ mode: 'isolated', allowNonDurable: true, ports: { MONGODB: new MongoOrderJournal({ db, timeoutMs: 3000 }), POSTGRES_SUPABASE: other } });
    const p = codeOf(router.portFor({ email: 'a@ficticio.test', datastore: 'MONGODB', sid: 's' }));
    await vi.advanceTimersByTimeAsync(3000);
    expect(await p).toBe('JOURNAL_UNAVAILABLE');
    expect(otherReady).not.toHaveBeenCalled();
    expect(router.mode).toBe('isolated');
  });
});

describe('PostgresOrderJournal.ready() acotado en todo su camino', () => {
  it('si PostgREST no responde nunca (ni siquiera aborta), ready() termina como no disponible en el plazo', async () => {
    vi.useFakeTimers();
    const methods: string[] = [];
    const http = ((_u: string, init?: RequestInit) => { methods.push(String(init?.method)); return never<Response>(); }) as unknown as typeof fetch;
    const port = new PostgresOrderJournal({ restBaseUrl: 'http://127.0.0.1:1', http, timeoutMs: 3000 });
    const p = port.ready();
    await vi.advanceTimersByTimeAsync(3000);
    expect(await p).toEqual({ ok: false, missing: [], reason: 'UNAVAILABLE' });
    expect(methods.every((m) => m === 'GET')).toBe(true);
  });
});
