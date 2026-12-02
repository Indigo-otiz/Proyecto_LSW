// OJP-03/12 en el puerto de MongoDB, sin Docker: la estructura se exige antes de operar. Una escritura nunca crea la colección;
// las lecturas aceptan una verificación positiva reciente, el resultado negativo no se memoriza y ninguna operación escribe si falla.
import { describe, expect, it } from 'vitest';
import { randomUUID } from 'node:crypto';
import { MongoOrderJournal } from '../../projects/rest-api/options_api/src/journal/index.js';
import { codeOf, makeIntent, scopeFor } from './helpers.js';

function fakeDb(state: { collection: boolean; unique: boolean }) {
  const log: string[] = [];
  const col = {
    indexes: async () => { log.push('indexes'); return state.unique ? [{ key: { clientOrderId: 1 }, unique: true }] : [{ key: { brokerAccountId: 1, clientOrderId: 1 }, unique: true }]; },
    insertOne: async () => { log.push('ESCRIBE:insertOne'); return { acknowledged: true }; },
    findOne: async () => { log.push('findOne'); return null; },
    findOneAndUpdate: async () => { log.push('ESCRIBE:findOneAndUpdate'); return null; },
    find: () => ({ sort: () => ({ skip: () => ({ limit: () => ({ toArray: async () => { log.push('find'); return []; } }) }), limit: () => ({ toArray: async () => { log.push('find'); return []; } }) }) }),
  };
  const db = { collection: () => col, listCollections: () => ({ toArray: async () => { log.push('listCollections'); return state.collection ? [{ name: 'orderIntents' }] : []; } }) };
  return { db: db as never, log };
}
const count = (log: string[], what: string) => log.filter((l) => l === what).length;

describe('MongoOrderJournal exige la estructura antes de operar', () => {
  it('append comprueba SIEMPRE la estructura y, si falta, no escribe', async () => {
    const st = { collection: false, unique: true }; const { db, log } = fakeDb(st);
    const port = new MongoOrderJournal({ db });
    expect(await codeOf(port.append(scopeFor(port), makeIntent(randomUUID())))).toBe('JOURNAL_NOT_READY');
    st.collection = true; // ahora existe: cada append vuelve a comprobar, sin memoria del resultado anterior
    await port.append(scopeFor(port), makeIntent(randomUUID())).catch(() => 0);
    await port.append(scopeFor(port), makeIntent(randomUUID())).catch(() => 0);
    expect(count(log, 'listCollections')).toBe(5); // 1 previa fallida + (previa y posterior) por cada escritura confirmada
    expect(count(log, 'ESCRIBE:insertOne')).toBe(2);
    st.collection = false;
    expect(await codeOf(port.append(scopeFor(port), makeIntent(randomUUID())))).toBe('JOURNAL_NOT_READY');
    expect(count(log, 'ESCRIBE:insertOne')).toBe(2); // la colección desapareció: no hubo escritura que la recreara
  });
  it('sin índice único global (solo el compuesto) no se escribe', async () => {
    const { db, log } = fakeDb({ collection: true, unique: false });
    const port = new MongoOrderJournal({ db });
    expect(await codeOf(port.append(scopeFor(port), makeIntent(randomUUID())))).toBe('JOURNAL_NOT_READY');
    expect(log.some((l) => l.startsWith('ESCRIBE'))).toBe(false);
  });
  it('las lecturas aceptan una verificación positiva reciente y la repiten al vencer; el negativo no se memoriza', async () => {
    let now = 0; const st = { collection: true, unique: true }; const { db, log } = fakeDb(st);
    const port = new MongoOrderJournal({ db, now: () => now, schemaTtlMs: 1000 });
    await port.getById(scopeFor(port), randomUUID()); await port.listUnresolved(scopeFor(port)); await port.getByClientOrderId(scopeFor(port), 'ord-xxxxxxxx');
    expect(count(log, 'listCollections')).toBe(1);
    now = 1001; await port.getById(scopeFor(port), randomUUID());
    expect(count(log, 'listCollections')).toBe(2);
    st.collection = false; now = 5000;
    expect(await codeOf(port.getById(scopeFor(port), randomUUID()))).toBe('JOURNAL_NOT_READY');
    expect(await codeOf(port.getById(scopeFor(port), randomUUID()))).toBe('JOURNAL_NOT_READY'); // sigue comprobando
    expect(count(log, 'listCollections')).toBe(4);
  });
  it('una transición sobre una colección ausente falla como no lista, sin escribir', async () => {
    const { db, log } = fakeDb({ collection: false, unique: true });
    const port = new MongoOrderJournal({ db });
    expect(await codeOf(port.transition(scopeFor(port), randomUUID(), { expectedRevision: 1, expectedStatus: 'CREATED' }, { status: 'SUBMITTED' }))).toBe('JOURNAL_NOT_READY');
    expect(log.some((l) => l.startsWith('ESCRIBE'))).toBe(false);
  });
});

describe('W-1 (sin Docker): la estructura se pierde entre la comprobación y la escritura', () => {
  /** Base cuya escritura la recrea de forma implícita y sin índice único, como haría el controlador tras un `drop` concurrente. */
  function racingDb(state: { collection: boolean; unique: boolean }) {
    const log: string[] = [];
    const col = {
      indexes: async () => { log.push('indexes'); return state.unique ? [{ key: { clientOrderId: 1 }, unique: true }] : [{ key: { _id: 1 } }]; },
      insertOne: async () => { log.push('insertOne'); state.collection = true; state.unique = false; return { acknowledged: true }; },
      findOne: async () => { log.push('findOne'); return null; },
      find: () => ({ sort: () => ({ limit: () => ({ toArray: async () => [] }) }) }),
    };
    return { db: { collection: () => col, listCollections: () => ({ toArray: async () => (state.collection ? [{ name: 'orderIntents' }] : []) }) } as never, log };
  }
  it('el append no declara éxito: lo detecta tras la escritura, no repara y bloquea hasta que el esquema se restituya', async () => {
    const st = { collection: true, unique: true }; const { db, log } = racingDb(st);
    const port = new MongoOrderJournal({ db });
    expect(await codeOf(port.append(scopeFor(port), makeIntent(randomUUID())))).toBe('JOURNAL_NOT_READY');
    expect(log.filter((l) => l === 'insertOne')).toHaveLength(1); // se escribió una vez; no se repite ni se repara
    expect(await codeOf(port.getById(scopeFor(port), randomUUID()))).toBe('JOURNAL_NOT_READY');
    expect(await codeOf(port.listUnresolved(scopeFor(port)))).toBe('JOURNAL_NOT_READY');
    expect(await port.ready()).toMatchObject({ ok: false, reason: 'SCHEMA' });
    st.unique = true; // el operador restituye el índice declarado
    expect(await port.ready()).toEqual({ ok: true, missing: [] });
    expect(await port.getById(scopeFor(port), randomUUID())).toBeNull();
  });
  it('insertOne AMBIGUO (se escribe y el controlador lanza un error de red) sobre una colección recreada por la carrera: se detecta igual', async () => {
    const st = { collection: true, unique: true }; const { db } = racingDb(st);
    const col = (db as unknown as { collection: () => Record<string, unknown> }).collection();
    col.insertOne = async () => { st.collection = true; st.unique = false; throw new Error('read ECONNRESET'); }; // escribió y luego falló la red
    col.findOne = async () => ({ clientOrderId: 'ord-ambiguo-0001' }); // lo que vería una verificación ingenua
    const port = new MongoOrderJournal({ db });
    const e = await port.append(scopeFor(port), makeIntent(randomUUID(), { clientOrderId: 'ord-ambiguo-0001' })).catch((x) => x);
    expect(e.code).toBe('JOURNAL_NOT_READY'); // no se devuelve `existing: true` sobre una colección sin índice único
    expect(await codeOf(port.getById(scopeFor(port), randomUUID()))).toBe('JOURNAL_NOT_READY');
  });
  it('si la comprobación posterior no puede completarse, la escritura es ambigua: no se da por hecha y no filtra detalle', async () => {
    const st = { collection: true, unique: true }; const { db } = racingDb(st);
    const real = (db as unknown as { listCollections: (...x: unknown[]) => unknown }).listCollections;
    let calls = 0;
    const flaky = { collection: (db as unknown as { collection: () => unknown }).collection, listCollections: (...a: unknown[]) => { calls += 1; if (calls >= 2) throw new Error('boom mongodb://u:p@10.1.2.3'); return real(...a); } } as never;
    const port = new MongoOrderJournal({ db: flaky });
    const e = await port.append(scopeFor(port), makeIntent(randomUUID())).catch((x) => x);
    expect(e.code).toBe('JOURNAL_UNAVAILABLE');
    expect(`${e.message}${e.stack}`).not.toMatch(/10[.]1[.]2[.]3|mongodb:[/][/]/);
  });
});

describe('S-1/S-2: vigencia de la verificación positiva', () => {
  it('S-1: un fallo de verificación invalida la positiva previa: la lectura siguiente falla sin esperar al TTL', async () => {
    let now = 0; const st = { collection: true, unique: true }; const { db } = fakeDb(st);
    const port = new MongoOrderJournal({ db, now: () => now, schemaTtlMs: 60_000 });
    expect(await port.getById(scopeFor(port), randomUUID())).toBeNull(); // positiva memorizada
    st.collection = false; // desaparece dentro del TTL
    expect(await codeOf(port.append(scopeFor(port), makeIntent(randomUUID())))).toBe('JOURNAL_NOT_READY'); // la escritura comprueba siempre
    now = 1; // sigue dentro del TTL de 60 s
    expect(await codeOf(port.getById(scopeFor(port), randomUUID()))).toBe('JOURNAL_NOT_READY'); // y la invalidó
  });
  it('S-2: el TTL por omisión es de 30 s', async () => {
    let now = 1000; const { db, log } = fakeDb({ collection: true, unique: true });
    const port = new MongoOrderJournal({ db, now: () => now }); // sin schemaTtlMs
    await port.getById(scopeFor(port), randomUUID());
    now += 29_999; await port.getById(scopeFor(port), randomUUID());
    expect(count(log, 'listCollections')).toBe(1);
    now += 1; await port.getById(scopeFor(port), randomUUID());
    expect(count(log, 'listCollections')).toBe(2);
  });
});
