// Guarda de estructura, plazo de ready() y carrera del libro en MongoDB, sin Docker (base simulada).
import { afterEach, describe, expect, it, vi } from 'vitest';
import { randomUUID } from 'node:crypto';
import { MongoLedger } from '../../projects/rest-api/options_api/src/ledger/index.js';
import { codeOf, deposit, scopeFor } from './helpers.js';

interface State { collection: boolean; seqIndex: boolean; keyIndex: boolean }
function fakeDb(state: State, opts: { insertRecreates?: boolean; stall?: 'listCollections' | 'indexes' } = {}) {
  const log: string[] = [];
  const idx = () => [{ key: { _id: 1 } }, ...(state.seqIndex ? [{ key: { accountId: 1, seq: 1 }, unique: true }] : []), ...(state.keyIndex ? [{ key: { accountId: 1, movementType: 1, referenceType: 1, referenceId: 1 }, unique: true }] : [])];
  const never = <T>() => new Promise<T>(() => undefined);
  const col = {
    indexes: (o?: unknown) => { log.push(`indexes:${JSON.stringify(o)}`); return opts.stall === 'indexes' ? never() : Promise.resolve(idx()); },
    insertOne: async () => { log.push('ESCRIBE:insertOne'); if (opts.insertRecreates) { state.collection = true; state.seqIndex = false; state.keyIndex = false; } return { acknowledged: true }; },
    findOne: async () => { log.push('findOne'); return null; },
    find: () => ({ sort: () => ({ limit: () => ({ toArray: async () => { log.push('find'); return []; } }) }) }),
  };
  const db = { collection: () => col, listCollections: (f: unknown, o?: unknown) => { log.push(`listCollections:${JSON.stringify(o)}`); return { toArray: () => (opts.stall === 'listCollections' ? never() : Promise.resolve(state.collection ? [{ name: 'cashLedger' }] : [])) }; } };
  return { db: db as never, log };
}
const count = (log: string[], p: string) => log.filter((l) => l.startsWith(p)).length;
afterEach(() => { vi.useRealTimers(); });

describe('estructura exigida antes de operar', () => {
  it('append comprueba SIEMPRE la estructura; sin colección o sin alguno de los dos índices únicos no escribe', async () => {
    const st = { collection: false, seqIndex: true, keyIndex: true }; const { db, log } = fakeDb(st); const port = new MongoLedger({ db });
    const acc = randomUUID();
    expect(await codeOf(port.appendLedger(scopeFor(port), deposit(acc, 1)))).toBe('JOURNAL_NOT_READY');
    st.collection = true; st.keyIndex = false;
    expect(await codeOf(port.appendLedger(scopeFor(port), deposit(acc, 1)))).toBe('JOURNAL_NOT_READY');
    st.seqIndex = false; st.keyIndex = true;
    expect(await codeOf(port.appendLedger(scopeFor(port), deposit(acc, 1)))).toBe('JOURNAL_NOT_READY');
    expect(log.some((l) => l.startsWith('ESCRIBE'))).toBe(false);
    st.seqIndex = true; await port.appendLedger(scopeFor(port), deposit(acc, 1));
    expect(count(log, 'ESCRIBE')).toBe(1);
  });
  it('las lecturas aceptan una verificación positiva de 30 s por omisión y la repiten al vencer; el negativo no se memoriza', async () => {
    let now = 1000; const st = { collection: true, seqIndex: true, keyIndex: true }; const { db, log } = fakeDb(st);
    const port = new MongoLedger({ db, now: () => now });
    await port.readLast(scopeFor(port), randomUUID());
    now += 29_999; await port.readLast(scopeFor(port), randomUUID());
    expect(count(log, 'listCollections')).toBe(1);
    now += 1; await port.readLast(scopeFor(port), randomUUID());
    expect(count(log, 'listCollections')).toBe(2);
    st.collection = false; now += 100_000;
    expect(await codeOf(port.readLast(scopeFor(port), randomUUID()))).toBe('JOURNAL_NOT_READY');
    expect(await codeOf(port.readLast(scopeFor(port), randomUUID()))).toBe('JOURNAL_NOT_READY');
    expect(count(log, 'listCollections')).toBe(4);
  });
  it('un fallo de verificación invalida la positiva previa: la lectura siguiente falla sin esperar al TTL', async () => {
    let now = 0; const st = { collection: true, seqIndex: true, keyIndex: true }; const { db } = fakeDb(st);
    const port = new MongoLedger({ db, now: () => now, schemaTtlMs: 60_000 }); const acc = randomUUID();
    await port.readLast(scopeFor(port), acc); st.collection = false;
    expect(await codeOf(port.appendLedger(scopeFor(port), deposit(acc, 1)))).toBe('JOURNAL_NOT_READY');
    now = 1; expect(await codeOf(port.readLast(scopeFor(port), acc))).toBe('JOURNAL_NOT_READY');
  });
});

describe('carrera: la estructura se pierde entre la comprobación y la escritura (límite aceptado: se detecta, no se previene)', () => {
  it('el append no confirma, no repara y bloquea hasta que la estructura se restituya', async () => {
    const st = { collection: true, seqIndex: true, keyIndex: true }; const { db, log } = fakeDb(st, { insertRecreates: true }); const port = new MongoLedger({ db }); const acc = randomUUID();
    expect(await codeOf(port.appendLedger(scopeFor(port), deposit(acc, 1)))).toBe('JOURNAL_NOT_READY');
    expect(count(log, 'ESCRIBE')).toBe(1);
    expect(await codeOf(port.readLast(scopeFor(port), acc))).toBe('JOURNAL_NOT_READY');
    expect(await port.ready()).toMatchObject({ ok: false, reason: 'SCHEMA' });
    st.seqIndex = true; st.keyIndex = true; // un operador restituye los índices
    expect(await port.ready()).toEqual({ ok: true, missing: [] });
    expect(await port.readLast(scopeFor(port), acc)).toBeNull();
  });
});

describe('ready() acotado en todo su camino', () => {
  for (const stall of ['listCollections', 'indexes'] as const) {
    it(`si ${stall} no responde, ready() termina como no disponible en el plazo, sin escribir`, async () => {
      vi.useFakeTimers();
      const { db, log } = fakeDb({ collection: true, seqIndex: true, keyIndex: true }, { stall }); const port = new MongoLedger({ db, timeoutMs: 3000 });
      let settled = false; const p = port.ready().then((r) => { settled = true; return r; });
      await vi.advanceTimersByTimeAsync(2999); expect(settled).toBe(false);
      await vi.advanceTimersByTimeAsync(1);
      expect(await p).toEqual({ ok: false, missing: [], reason: 'UNAVAILABLE' });
      expect(log.some((l) => l.startsWith('ESCRIBE'))).toBe(false);
    });
  }
  it('las lecturas de estructura piden maxTimeMS al servidor', async () => {
    const { db, log } = fakeDb({ collection: true, seqIndex: true, keyIndex: true }); await new MongoLedger({ db, timeoutMs: 1234 }).ready();
    expect(log.join('|')).toContain('"maxTimeMS":1234');
  });
});
