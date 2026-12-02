import { afterEach, describe, expect, it, vi } from 'vitest';
import { EventEmitter } from 'node:events';
import { MongoClient } from 'mongodb';
import { bootstrap } from '../../projects/rest-api/options_api/src/index.js';
import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { composeJournalPorts, type MongoClientLike } from '../../projects/rest-api/options_api/src/composition/composeJournalPorts.js';
import { createOrderJournalRouter } from '../../projects/rest-api/options_api/src/journal/index.js';
import { createDefaultV2Router } from '../../projects/rest-api/options_api/src/bootstrapV2.js';
import { parseConfiguration } from '../../projects/rest-api/options_api/src/config/configuration.js';
import { RuntimeSettings } from '../../projects/rest-api/options_api/src/config/runtimeSettings.js';

// v2-paper-composicion-aislada · ISO-12: composición de los puertos durables reales del journal.
// SOLO dobles locales (fetch y cliente Mongo simulados): sin red, sin DDL. No acredita nada de un almacén remoto ni del broker.
const URL_S = 'https://proyecto-centinela.supabase.co';
const KEY_S = 'SRK-CENTINELA-SECRETA-0001';
const URI_S = 'mongodb://usuario-centinela:clave-centinela@host-centinela.invalid:27017/base';
const settings = (v: Record<string, string>) => new RuntimeSettings(v as never);
const BOTH = { SUPABASE_URL: URL_S, SUPABASE_SERVICE_ROLE_KEY: KEY_S, MONGODB_URI: URI_S };

const json = (status: number, body: unknown = null) => ({ status, ok: status < 300, text: async () => (body === null ? '' : JSON.stringify(body)) }) as unknown as Response;

/** Cliente Mongo simulado: cuenta conexiones/DDL y expone una base con o sin esquema. */
function fakeMongo(opts: { schema?: boolean } = {}) {
  const calls = { constructed: 0, closed: 0, ddl: [] as string[], listed: 0, dbName: '' };
  const make = (uri: string): MongoClientLike => {
    calls.constructed += 1;
    void uri;
    const col = { indexes: async () => (opts.schema ? [{ key: { clientOrderId: 1 }, unique: true }] : []), createIndex: async () => { calls.ddl.push('createIndex'); }, insertOne: async () => { throw new Error('no debe escribir'); } };
    const db = {
      collection: () => col,
      listCollections: () => ({ toArray: async () => { calls.listed += 1; return opts.schema ? [{ name: 'orderIntents' }] : []; } }),
      createCollection: async () => { calls.ddl.push('createCollection'); },
      dropDatabase: async () => { calls.ddl.push('dropDatabase'); },
    };
    return { db: (n: string) => { calls.dbName = n; return db as never; }, close: async () => { calls.closed += 1; } };
  };
  return { make, calls };
}

describe('composeJournalPorts (ISO-12)', () => {
  it.each([[undefined], ['inactive'], ['legacy'], ['invalid'], ['']])('J-01: modo %j → sin puertos, sin recursos, sin construir clientes ni leer URI', (mode) => {
    const get = vi.fn();
    const f = fakeMongo();
    const r = composeJournalPorts({ mode, settings: { get } as never, deps: { createMongoClient: f.make } });
    expect(r.ports).toEqual({});
    expect(r.resources).toEqual([]);
    expect(get).not.toHaveBeenCalled();
    expect(f.calls.constructed).toBe(0);
  });

  it('J-02: aislado + PostgreSQL → puerto durable PostgREST; ready() solo hace GET (sin DDL)', async () => {
    const calls: Array<[string, string, Record<string, string>]> = [];
    const fetchFn = vi.fn(async (url: string, init: RequestInit) => { calls.push([init.method as string, url, init.headers as Record<string, string>]); return json(200, []); });
    const r = composeJournalPorts({ mode: 'isolated', settings: settings(BOTH), deps: { fetchFn: fetchFn as never, createMongoClient: fakeMongo().make } });
    const pg = r.ports.POSTGRES_SUPABASE!;
    expect(pg.durable).toBe(true);
    expect(pg.datastore).toBe('POSTGRES_SUPABASE');
    expect(await pg.ready()).toEqual({ ok: true, missing: [] });
    expect(calls.length).toBeGreaterThan(0);
    for (const [method, url, headers] of calls) {
      expect(method).toBe('GET');
      expect(url.startsWith(`${URL_S}/rest/v1/`)).toBe(true);
      expect(headers.apikey).toBe(KEY_S);
    }
  });

  it('J-03: aislado + Mongo → cliente propio, SIN conectar al construir; ready() abre; el DDL nunca se invoca', async () => {
    const f = fakeMongo({ schema: true });
    const r = composeJournalPorts({ mode: 'isolated', settings: settings({ MONGODB_URI: URI_S, MONGODB_DATABASE: 'basePrueba' }), deps: { createMongoClient: f.make } });
    expect(f.calls.constructed).toBe(1);
    expect(f.calls.listed).toBe(0);
    expect(f.calls.dbName).toBe('basePrueba');
    expect(r.ports.POSTGRES_SUPABASE).toBeUndefined();
    expect(r.ports.MONGODB?.durable).toBe(true);
    expect(await r.ports.MONGODB!.ready()).toEqual({ ok: true, missing: [] });
    expect(f.calls.listed).toBe(1);
    expect(f.calls.ddl).toEqual([]);
  });

  it('J-03b: base por omisión «Inversions» si no hay MONGODB_DATABASE', () => {
    const f = fakeMongo();
    composeJournalPorts({ mode: 'isolated', settings: settings({ MONGODB_URI: URI_S }), deps: { createMongoClient: f.make } });
    expect(f.calls.dbName).toBe('Inversions');
  });

  it.each([
    ['sin URL', { SUPABASE_SERVICE_ROLE_KEY: KEY_S }],
    ['sin clave', { SUPABASE_URL: URL_S }],
    ['URL no válida', { SUPABASE_URL: 'http://127.0.0.1:9', SUPABASE_SERVICE_ROLE_KEY: KEY_S }],
  ])('J-04: PostgreSQL %s → sin puerto', (_n, v) => {
    expect(composeJournalPorts({ mode: 'isolated', settings: settings(v), deps: { createMongoClient: fakeMongo().make } }).ports.POSTGRES_SUPABASE).toBeUndefined();
  });

  it('J-05: sin MONGODB_URI → sin puerto y el cliente Mongo no se construye', () => {
    const f = fakeMongo();
    const r = composeJournalPorts({ mode: 'isolated', settings: settings({ SUPABASE_URL: URL_S, SUPABASE_SERVICE_ROLE_KEY: KEY_S }), deps: { createMongoClient: f.make } });
    expect(r.ports.MONGODB).toBeUndefined();
    expect(r.resources).toEqual([]);
    expect(f.calls.constructed).toBe(0);
  });

  it('J-06: ausencia de esquema → ready() no listo, 503 por el router, 0 escrituras y 0 DDL', async () => {
    const f = fakeMongo({ schema: false });
    const fetchFn = vi.fn(async () => json(404, { code: 'PGRST205' }));
    const r = composeJournalPorts({ mode: 'isolated', settings: settings(BOTH), deps: { fetchFn: fetchFn as never, createMongoClient: f.make } });
    expect((await r.ports.POSTGRES_SUPABASE!.ready()).ok).toBe(false);
    expect((await r.ports.MONGODB!.ready()).ok).toBe(false);
    const router = createOrderJournalRouter({ mode: 'isolated', ports: r.ports });
    for (const datastore of ['POSTGRES_SUPABASE', 'MONGODB'] as const) {
      await expect(router.portFor({ email: 'a@b.test', datastore, sid: 's1' })).rejects.toMatchObject({ code: 'JOURNAL_NOT_READY' });
    }
    expect(f.calls.ddl).toEqual([]);
    for (const [, init] of fetchFn.mock.calls as unknown as Array<[string, RequestInit]>) expect(init.method).toBe('GET');
  });

  it('J-07: un almacén caído o sin puerto no afecta al otro y nunca cae al otro ni a memoria', async () => {
    const fetchFn = vi.fn(async () => json(200, []));
    const onlyPg = composeJournalPorts({ mode: 'isolated', settings: settings({ SUPABASE_URL: URL_S, SUPABASE_SERVICE_ROLE_KEY: KEY_S }), deps: { fetchFn: fetchFn as never } });
    const router = createOrderJournalRouter({ mode: 'isolated', ports: onlyPg.ports });
    expect((await router.portFor({ email: 'a@b.test', datastore: 'POSTGRES_SUPABASE', sid: 's1' })).scope.datastore).toBe('POSTGRES_SUPABASE');
    await expect(router.portFor({ email: 'a@b.test', datastore: 'MONGODB', sid: 's1' })).rejects.toMatchObject({ code: 'JOURNAL_NOT_READY' });
    // PG caído (red) mientras Mongo funciona
    const down = vi.fn(async () => { throw new Error(`ECONNRESET ${URL_S} ${KEY_S}`); });
    const f = fakeMongo({ schema: true });
    const both = composeJournalPorts({ mode: 'isolated', settings: settings(BOTH), deps: { fetchFn: down as never, createMongoClient: f.make } });
    const r2 = createOrderJournalRouter({ mode: 'isolated', ports: both.ports });
    await expect(r2.portFor({ email: 'a@b.test', datastore: 'POSTGRES_SUPABASE', sid: 's1' })).rejects.toMatchObject({ code: 'JOURNAL_UNAVAILABLE' });
    expect((await r2.portFor({ email: 'a@b.test', datastore: 'MONGODB', sid: 's1' })).scope.datastore).toBe('MONGODB');
  });

  it('J-08: ni los errores del puerto ni la composición exponen URL, clave, URI o base', async () => {
    const down = vi.fn(async () => { throw new Error(`fallo ${URL_S} ${KEY_S} ${URI_S}`); });
    const r = composeJournalPorts({ mode: 'isolated', settings: settings(BOTH), deps: { fetchFn: down as never, createMongoClient: fakeMongo().make } });
    // Nota: serializar el puerto PG completo expone `apiKey` (campo privado enumerable de `PostgresOrderJournal`, journal/** es de C): se registra como SUGGESTION, no se asume aquí.
    const seen: string[] = [String(r.ports.POSTGRES_SUPABASE), JSON.stringify(r.resources)];
    try { expect((await r.ports.POSTGRES_SUPABASE!.ready()).ok).toBe(false); } catch (e) { seen.push(String(e)); }
    try {
      await r.ports.POSTGRES_SUPABASE!.append({ datastore: 'POSTGRES_SUPABASE', ownerRef: 'a@b.test', sid: 's1' }, { id: 'x' } as never);
    } catch (e) { seen.push(String((e as Error).message), JSON.stringify(e), String(e)); }
    const text = seen.join('|');
    for (const secret of [KEY_S, URI_S, 'clave-centinela', 'host-centinela', 'proyecto-centinela']) expect(text).not.toContain(secret);
  });

  it('J-09: el recurso Mongo se cierra una sola vez (idempotente), un cierre que falla no propaga y no registra la URI', async () => {
    const f = fakeMongo();
    const r = composeJournalPorts({ mode: 'isolated', settings: settings({ MONGODB_URI: URI_S }), deps: { createMongoClient: f.make } });
    expect(r.resources).toHaveLength(1);
    const res = r.resources[0]!;
    expect(res.isOpen).toBe(true);
    await res.close();
    await res.close();
    expect(res.isOpen).toBe(false);
    expect(f.calls.closed).toBe(1);
    const bad = composeJournalPorts({ mode: 'isolated', settings: settings({ MONGODB_URI: URI_S }), deps: { createMongoClient: () => ({ db: () => ({ collection: () => ({}), listCollections: () => ({ toArray: async () => [] }) }) as never, close: async () => { throw new Error(URI_S); } }) } });
    await expect(bad.resources[0]!.close()).resolves.toBeUndefined();
  });

  it('J-10: los puertos inyectados en pruebas tienen prioridad: el almacén omitido no se construye y allowNonDurable nunca se activa', () => {
    const f = fakeMongo();
    const r = composeJournalPorts({ mode: 'isolated', settings: settings(BOTH), skip: new Set(['MONGODB']), deps: { createMongoClient: f.make } });
    expect(r.ports.MONGODB).toBeUndefined();
    expect(f.calls.constructed).toBe(0);
    expect(createOrderJournalRouter({ mode: 'isolated', ports: r.ports }).allowNonDurable).toBe(false);
  });

  it('W-1: un fallo al construir el cliente Mongo (URI inválida) NO aborta ni afecta a PostgreSQL: Mongo queda sin puerto (503) y el error no filtra la URI', async () => {
    const boom = () => { throw new Error(`MongoParseError: ${URI_S}`); };
    let out: ReturnType<typeof composeJournalPorts> | undefined;
    expect(() => { out = composeJournalPorts({ mode: 'isolated', settings: settings(BOTH), deps: { createMongoClient: boom, fetchFn: vi.fn(async () => json(200, [])) as never } }); }).not.toThrow();
    expect(out!.ports.MONGODB).toBeUndefined();
    expect(out!.resources).toEqual([]);
    expect(out!.ports.POSTGRES_SUPABASE?.durable).toBe(true);
    expect(JSON.stringify(out!.resources)).not.toContain('clave-centinela');
    const router = createOrderJournalRouter({ mode: 'isolated', ports: out!.ports });
    await expect(router.portFor({ email: 'a@b.test', datastore: 'MONGODB', sid: 's1' })).rejects.toMatchObject({ code: 'JOURNAL_NOT_READY' });
    expect((await router.portFor({ email: 'a@b.test', datastore: 'POSTGRES_SUPABASE', sid: 's1' })).scope.datastore).toBe('POSTGRES_SUPABASE');
  });

  it('W-1b: con el cliente REAL del driver, una MONGODB_URI mal formada tampoco lanza ni deja recursos', () => {
    const r = composeJournalPorts({ mode: 'isolated', settings: settings({ ...BOTH, MONGODB_URI: 'esto-no-es-una-uri-clave-centinela' }), deps: { fetchFn: vi.fn() as never } });
    expect(r.ports.MONGODB).toBeUndefined();
    expect(r.resources).toEqual([]);
    expect(r.ports.POSTGRES_SUPABASE).toBeDefined();
  });

  it('W-1c: si db() falla tras crear el cliente, se libera sin propagar y no queda puerto ni recurso', async () => {
    const close = vi.fn(async () => { throw new Error(URI_S); });
    const r = composeJournalPorts({ mode: 'isolated', settings: settings({ MONGODB_URI: URI_S }), deps: { createMongoClient: () => ({ db: () => { throw new Error(URI_S); }, close }) } });
    await Promise.resolve();
    expect(r.ports.MONGODB).toBeUndefined();
    expect(r.resources).toEqual([]);
    expect(close).toHaveBeenCalledTimes(1);
  });

  it('J-11 (estática): el cliente Mongo y el Db no salen de la composición ni entran al grafo aislado', () => {
    const importers: string[] = [];
    const walk = (dir: string) => {
      for (const e of readdirSync(dir, { withFileTypes: true })) {
        const p = join(dir, e.name);
        if (e.isDirectory()) walk(p);
        else if (/\.ts$/.test(e.name) && /\bfrom ['"]mongodb['"]/.test(readFileSync(p, 'utf8'))) importers.push(p.replace(/\\/g, '/'));
      }
    };
    walk('projects/rest-api/options_api/src/services/f2a/isolated');
    expect(importers).toEqual([]);
    const src = readFileSync('projects/rest-api/options_api/src/composition/composeJournalPorts.ts', 'utf8');
    expect(src).not.toMatch(/export\s+(const|function)\s+\w*[Cc]lient/);
    expect(src).not.toMatch(/dualDatabaseManager/);
    for (const f of readdirSync('projects/rest-api/options_api/src/services/f2a/isolated')) {
      expect(readFileSync(join('projects/rest-api/options_api/src/services/f2a/isolated', f), 'utf8')).not.toMatch(/^\s*(import|export)[^;\n]*from ['"][^'"]*(composeJournalPorts|dualDatabaseManager)[^'"]*['"]/m);
    }
  });
});

describe('createDefaultV2Router · ISO-12 cableado', () => {
  const cfg = (extra: Record<string, string> = {}) => parseConfiguration({ SESSION_SIGNING_KEY: 'k'.repeat(40), ...extra } as never);

  it('modo aislado con MONGODB_URI: registra un recurso de cierre y no abre conexión al arrancar (URI inalcanzable)', async () => {
    const registered: Array<{ isOpen: boolean; close(): Promise<void> }> = [];
    createDefaultV2Router(cfg({ MONGODB_URI: 'mongodb://127.0.0.1:1/x' }), { orderJournalMode: 'isolated', registerResource: (r) => registered.push(r) });
    expect(registered).toHaveLength(1);
    expect(registered[0]!.isOpen).toBe(true);
    await registered[0]!.close();
    expect(registered[0]!.isOpen).toBe(false);
  });

  it.each([[undefined], ['inactive']])('modo %j no registra recursos aunque haya URI', (mode) => {
    const registered: unknown[] = [];
    createDefaultV2Router(cfg({ MONGODB_URI: 'mongodb://127.0.0.1:1/x' }), { orderJournalMode: mode, registerResource: (r) => registered.push(r) });
    expect(registered).toEqual([]);
  });

  it('un puerto inyectado para MONGODB evita construir el cliente real', () => {
    const registered: unknown[] = [];
    const port = { datastore: 'MONGODB', durable: true, ready: async () => ({ ok: true, missing: [] }) } as never;
    createDefaultV2Router(cfg({ MONGODB_URI: 'mongodb://127.0.0.1:1/x' }), { orderJournalMode: 'isolated', journalPorts: { MONGODB: port }, registerResource: (r) => registered.push(r) });
    expect(registered).toEqual([]);
  });
});

describe('apagado real · ISO-12 (W-2)', () => {
  afterEach(() => { vi.restoreAllMocks(); vi.unstubAllEnvs(); });
  const fakeServer = () => Object.assign(new EventEmitter(), { close: (done: () => void) => done() });

  it('bootstrap().stop() cierra el cliente Mongo del journal (detecta la omisión de ownedResources)', async () => {
    vi.stubEnv('ORDER_JOURNAL_MODE', 'isolated');
    const close = vi.spyOn(MongoClient.prototype, 'close').mockResolvedValue(undefined);
    const logs: unknown[] = [];
    const runtime = bootstrap({ environment: () => ({ SESSION_SIGNING_KEY: 'k'.repeat(40), MONGODB_URI: 'mongodb://127.0.0.1:1/x' }) as never, listen: () => fakeServer() as never, logger: { log: (e: unknown) => logs.push(e) } as never });
    expect(close).not.toHaveBeenCalled();
    const result = await runtime.stop();
    expect(result).toMatchObject({ status: 'CLOSED', closedResources: 1 });
    expect(close).toHaveBeenCalledTimes(1);
    await runtime.stop();
    expect(close).toHaveBeenCalledTimes(1);
    expect(JSON.stringify(logs)).not.toContain('127.0.0.1');
  });

  it('sin modo aislado no hay recurso que cerrar', async () => {
    const close = vi.spyOn(MongoClient.prototype, 'close').mockResolvedValue(undefined);
    const runtime = bootstrap({ environment: () => ({ MONGODB_URI: 'mongodb://127.0.0.1:1/x' }) as never, listen: () => fakeServer() as never, logger: { log: () => undefined } as never });
    expect(await runtime.stop()).toMatchObject({ status: 'CLOSED', closedResources: 0 });
    expect(close).not.toHaveBeenCalled();
  });

  it('un MONGODB_URI mal formado no impide arrancar ni apagar (W-1 en el arranque real)', async () => {
    vi.stubEnv('ORDER_JOURNAL_MODE', 'isolated');
    let runtime: ReturnType<typeof bootstrap> | undefined;
    expect(() => { runtime = bootstrap({ environment: () => ({ SESSION_SIGNING_KEY: 'k'.repeat(40), MONGODB_URI: 'basura-clave-centinela' }) as never, listen: () => fakeServer() as never, logger: { log: () => undefined } as never }); }).not.toThrow();
    expect(await runtime!.stop()).toMatchObject({ status: 'CLOSED', closedResources: 0 });
  });
});
