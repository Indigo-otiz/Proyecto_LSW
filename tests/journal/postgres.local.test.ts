// Grupos B y E: journal de PostgreSQL por PostgREST contra almacenes LOCALES y DESECHABLES (scripts/verify-order-journal-local.sh).
// Se omiten (SKIP, no PASS) si el script no exporta los destinos.
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { randomUUID } from 'node:crypto';
import type pg from 'pg';
import { PostgresOrderJournal } from '../../projects/rest-api/options_api/src/journal/index.js';
import { runJournalContract } from './contractBattery.js';
import { OWNER_A, codeOf, makeIntent, scopeFor } from './helpers.js';
import { REST_URL, connectAdmin, localEnabled, manifestStatements, newPgAccount, resetSchema } from './localStores.js';
import { LEGACY_001_JOURNAL_SCHEMA, LEGACY_002_JOURNAL_SCHEMA } from './legacySchemas.js';

vi.setConfig({ testTimeout: 60000, hookTimeout: 60000 });
const newPort = (over: Partial<ConstructorParameters<typeof PostgresOrderJournal>[0]> = {}) => new PostgresOrderJournal({ restBaseUrl: REST_URL, timeoutMs: 5000, ...over });
const objects = async (c: pg.Client) => (await c.query(`SELECT table_name, column_name FROM information_schema.columns WHERE table_schema='public' ORDER BY 1,2`)).rows.map((r) => `${r.table_name}.${r.column_name}`);

describe.skipIf(!localEnabled)('PostgreSQL por PostgREST (local desechable)', () => {
  let admin: pg.Client;
  beforeAll(async () => { admin = await connectAdmin(); await resetSchema(admin, manifestStatements()); });
  afterAll(async () => { await admin?.end(); });

  runJournalContract('PostgreSQL por PostgREST', async () => {
    await admin.query('TRUNCATE f2a_order_intents');
    return { port: newPort(), reopen: () => newPort(), newAccountId: () => newPgAccount(admin) };
  });

  describe('esquema y disponibilidad (OJP-12/14)', () => {
    it('P1: el esquema renderizado del manifiesto está listo y ready() no escribe', async () => {
      await resetSchema(admin, manifestStatements());
      const before = await objects(admin);
      const r = await newPort().ready();
      expect(r).toEqual({ ok: true, missing: [] });
      expect(await objects(admin)).toEqual(before);
    });

    it('N1: el esquema heredado de las migraciones 001→006 (fixture) no crea revision ni request_hash: JOURNAL_NOT_READY sin crear nada', async () => {
      await resetSchema(admin, [LEGACY_001_JOURNAL_SCHEMA]);
      const before = await objects(admin);
      const r = await newPort().ready();
      expect(r.ok).toBe(false);
      expect(r.reason).toBe('SCHEMA');
      expect(r.missing).toEqual(expect.arrayContaining(['f2a_order_intents.revision', 'f2a_order_intents.request_hash']));
      expect(await codeOf(newPort().append(scopeFor({ datastore: 'POSTGRES_SUPABASE' }), makeIntent(randomUUID())))).toBe('JOURNAL_NOT_READY');
      expect(await objects(admin)).toEqual(before);
    });

    it('N2: la tabla heredada de 002 (fixture) tiene las columnas pero un CHECK de estados distinto: el primer append falla cerrado como contrato, sin escribir', async () => {
      await resetSchema(admin, [LEGACY_002_JOURNAL_SCHEMA]);
      const ready = await newPort().ready();
      expect(ready.ok).toBe(true); // ready() solo ve columnas: no certifica CHECK ni permisos (documentado)
      const intent = makeIntent(randomUUID());
      // La causa es el CHECK de estados (23514), no la clave foránea: PostgreSQL evalúa los CHECK antes que las claves foráneas.
      const raw = await fetch(`${REST_URL}/f2a_order_intents`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ id: intent.id, client_order_id: intent.clientOrderId, account_id: intent.accountId, owner_ref: intent.ownerRef, broker: 'ALPACA', strategy_type: 'CASH_SECURED_PUT', symbol: 'SPY', option_symbol: 'SPY261218P00400000', order_action: 'SELL_TO_OPEN', contracts_count: 1, strike_cents: 40000, status: 'CREATED' }) });
      expect((await raw.json()).code).toBe('23514');
      expect(await codeOf(newPort().append(scopeFor({ datastore: 'POSTGRES_SUPABASE' }), intent))).toBe('JOURNAL_CONTRACT');
      expect((await admin.query('SELECT count(*)::int n FROM f2a_order_intents')).rows[0].n).toBe(0);
    });

    it('sin la tabla del diario: no listo, y ningún objeto se crea', async () => {
      await resetSchema(admin, ['CREATE TABLE f2a_ajena (id int)']);
      const before = await objects(admin);
      const r = await newPort().ready();
      expect(r.ok).toBe(false); expect(r.missing).toContain('f2a_order_intents');
      expect(await objects(admin)).toEqual(before);
    });
  });

  describe('fallos del almacén (OJP-03/05/11)', () => {
    beforeAll(async () => { await resetSchema(admin, manifestStatements()); });

    it('un almacén que no responde es «no disponible», saneado, y no devuelve resultados de otro lado', async () => {
      const port = newPort({ restBaseUrl: 'http://127.0.0.1:1', apiKey: 'CLAVE-SECRETA-DE-PRUEBA', timeoutMs: 800 });
      const e = await port.listUnresolved(scopeFor(port)).catch((x) => x);
      expect(e.code).toBe('JOURNAL_UNAVAILABLE');
      expect(JSON.stringify([e.message, e.stack ?? ''].join(' ')).includes('CLAVE-SECRETA')).toBe(false);
      expect(e.message).not.toMatch(/127\.0\.0\.1|8\d{2}|CLAVE/);
      expect((await port.ready()).reason).toBe('UNAVAILABLE');
    });

    it('resultado ambiguo (la escritura expira y la lectura no la verifica): desconocido, sin dar por escrito', async () => {
      const acc = await newPgAccount(admin);
      const calls: string[] = [];
      const http = (async (url: string | URL, init?: RequestInit) => { calls.push(`${init?.method} ${String(url).split('?')[0]}`); throw new Error('boom'); }) as unknown as typeof fetch;
      const port = newPort({ http });
      expect(await codeOf(port.append(scopeFor(port), makeIntent(acc)))).toBe('JOURNAL_UNAVAILABLE');
      expect(calls).toEqual([`POST ${REST_URL}/f2a_order_intents`, `GET ${REST_URL}/f2a_order_intents`]);
    });

    it('cuerpo sin fila y sin verificación posible: no se da por escrito', async () => {
      const acc = await newPgAccount(admin);
      const http = (async (_u: string | URL, init?: RequestInit) => new Response(init?.method === 'POST' ? '[]' : '[]', { status: init?.method === 'POST' ? 201 : 200 })) as unknown as typeof fetch;
      const port = newPort({ http });
      expect(await codeOf(port.append(scopeFor(port), makeIntent(acc)))).toBe('JOURNAL_UNAVAILABLE');
    });

    it('una escritura con timeout que sí llegó se verifica leyendo y se devuelve como existente', async () => {
      const acc = await newPgAccount(admin);
      const intent = makeIntent(acc);
      await newPort().append(scopeFor({ datastore: 'POSTGRES_SUPABASE' }), intent);
      const real = fetch;
      const http = (async (u: string | URL, init?: RequestInit) => { if (init?.method === 'POST') throw new Error('timeout'); return real(u, init); }) as unknown as typeof fetch;
      const r = await newPort({ http }).append(scopeFor({ datastore: 'POSTGRES_SUPABASE' }), { ...intent });
      expect(r.existing).toBe(true);
    });

    it('todas las peticiones van al almacén configurado y a ningún otro (OJP-01)', async () => {
      const acc = await newPgAccount(admin);
      const urls: string[] = [];
      const real = fetch;
      const http = (async (u: string | URL, init?: RequestInit) => { urls.push(String(u)); return real(u, init); }) as unknown as typeof fetch;
      const port = newPort({ http });
      const { record } = await port.append(scopeFor(port), makeIntent(acc));
      await port.transition(scopeFor(port), record.intent.id, { expectedRevision: 1, expectedStatus: 'CREATED' }, { status: 'SUBMITTED' });
      await port.listUnresolved(scopeFor(port)); await port.getById(scopeFor(port), record.intent.id);
      expect(urls.length).toBeGreaterThan(3);
      expect(urls.every((u) => u.startsWith(`${REST_URL}/f2a_order_intents`))).toBe(true);
    });

    it('la fila persistida lleva revisión 1, huella de la solicitud y el dueño de la sesión', async () => {
      const acc = await newPgAccount(admin);
      const port = newPort();
      const { record } = await port.append(scopeFor(port, OWNER_A), makeIntent(acc));
      const row = (await admin.query('SELECT revision, status, owner_ref, request_hash FROM f2a_order_intents WHERE id=$1', [record.intent.id])).rows[0];
      expect(row).toEqual({ revision: '1', status: 'CREATED', owner_ref: OWNER_A, request_hash: record.requestHash });
    });
  });
});
