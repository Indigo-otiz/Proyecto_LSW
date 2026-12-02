// Libro de PostgreSQL por PostgREST contra almacenes LOCALES y DESECHABLES (scripts/verify-order-journal-local.sh). SKIP, no PASS, sin el script.
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import type pg from 'pg';
import { PostgresOrderJournal } from '../../projects/rest-api/options_api/src/journal/index.js';
import { PostgresLedger, createJournalIntentLookup } from '../../projects/rest-api/options_api/src/ledger/index.js';
import { makeIntent } from '../journal/helpers.js';
import { REST_URL, connectAdmin, localEnabled, newPgAccount, resetSchema } from '../journal/localStores.js';
import { runLedgerContract } from './contractBattery.js';
import { LEDGER_DDL, LEDGER_TABLE, ledgerStatements } from './fixtures/ledgerSchema.js';
import { OWNER_A, codeOf, deposit, scopeFor, seed } from './helpers.js';

vi.setConfig({ testTimeout: 90000, hookTimeout: 60000 });
const objects = async (c: pg.Client) => (await c.query(`SELECT table_name, column_name FROM information_schema.columns WHERE table_schema='public' ORDER BY 1,2`)).rows.map((r) => `${r.table_name}.${r.column_name}`);

describe.skipIf(!localEnabled)('libro en PostgreSQL por PostgREST (local desechable)', () => {
  let admin: pg.Client;
  const journal = () => new PostgresOrderJournal({ restBaseUrl: REST_URL, timeoutMs: 8000 });
  const ledger = (over: Partial<ConstructorParameters<typeof PostgresLedger>[0]> = {}) => new PostgresLedger({ restBaseUrl: REST_URL, timeoutMs: 8000, intentLookup: createJournalIntentLookup(journal()), ...over });
  beforeAll(async () => { admin = await connectAdmin(); await resetSchema(admin, ledgerStatements(), LEDGER_TABLE); });
  afterAll(async () => { await admin?.end(); });

  runLedgerContract('PostgreSQL por PostgREST', async () => {
    await admin.query(`TRUNCATE ${LEDGER_TABLE}, f2a_order_intents`);
    return {
      port: ledger(), reopen: () => ledger(), newAccountId: () => newPgAccount(admin),
      seedIntent: async (accountId, ownerRef = OWNER_A) => (await journal().append(scopeFor({ datastore: 'POSTGRES_SUPABASE' }, ownerRef), makeIntent(accountId, { ownerRef }))).record.intent.id,
    };
  });

  describe('esquema y disponibilidad: nada se crea', () => {
    it('sin la tabla del libro: ready() no listo y toda operación es JOURNAL_NOT_READY, sin crear objetos', async () => {
      await resetSchema(admin, ledgerStatements().slice(0, -1), LEDGER_TABLE);
      const before = await objects(admin); const port = ledger(); const acc = await newPgAccount(admin);
      expect(await port.ready()).toMatchObject({ ok: false, reason: 'SCHEMA' });
      expect(await codeOf(port.appendLedger(scopeFor(port), deposit(acc, 1)))).toBe('JOURNAL_NOT_READY');
      expect(await codeOf(port.readLast(scopeFor(port), acc))).toBe('JOURNAL_NOT_READY');
      expect(await codeOf(port.list(scopeFor(port), acc))).toBe('JOURNAL_NOT_READY');
      expect(await objects(admin)).toEqual(before);
    });
    it('una columna ausente (payload_hash) se informa por nombre y las escrituras fallan cerrado', async () => {
      await resetSchema(admin, [...ledgerStatements().slice(0, -1), LEDGER_DDL.replace('  payload_hash text NOT NULL,\n', '')], LEDGER_TABLE);
      const port = ledger(); const acc = await newPgAccount(admin);
      const r = await port.ready();
      expect(r.ok).toBe(false); expect(r.missing).toEqual(['f2a_cash_ledger.payload_hash']);
      expect(await codeOf(port.appendLedger(scopeFor(port), deposit(acc, 1)))).toBe('JOURNAL_NOT_READY');
      expect((await admin.query(`SELECT count(*)::int n FROM ${LEDGER_TABLE}`)).rows[0].n).toBe(0);
      await resetSchema(admin, ledgerStatements(), LEDGER_TABLE);
    });
  });

  describe('resultado ambiguo y fallos del almacén', () => {
    it('la escritura llegó pero se perdió la respuesta: se verifica por la clave natural y es DUPLICATE, sin duplicar', async () => {
      const acc = await newPgAccount(admin); const real = fetch;
      const http = (async (u: string | URL, init?: RequestInit) => { const r = await real(u, init); if (init?.method === 'POST') throw new Error('respuesta perdida'); return r; }) as unknown as typeof fetch;
      const port = ledger({ http });
      const out = await port.appendLedger(scopeFor(port), deposit(acc, 1, { referenceId: 'dep-ambigua-1' }));
      expect(out.outcome).toBe('DUPLICATE');
      expect((await admin.query(`SELECT count(*)::int n FROM ${LEDGER_TABLE} WHERE account_id=$1`, [acc])).rows[0].n).toBe(1);
    });
    it('la escritura no llegó y no se puede verificar: JOURNAL_UNAVAILABLE, no se da por hecha', async () => {
      const acc = await newPgAccount(admin); const real = fetch;
      const http = (async (u: string | URL, init?: RequestInit) => { if (init?.method === 'POST') throw new Error('timeout'); return real(u, init); }) as unknown as typeof fetch;
      const port = ledger({ http });
      expect(await codeOf(port.appendLedger(scopeFor(port), deposit(acc, 1)))).toBe('JOURNAL_UNAVAILABLE');
      expect((await admin.query(`SELECT count(*)::int n FROM ${LEDGER_TABLE} WHERE account_id=$1`, [acc])).rows[0].n).toBe(0);
    });
    it('un almacén que no responde es «no disponible», sin dirección ni clave, y ready() lo indica', async () => {
      const port = new PostgresLedger({ restBaseUrl: 'http://usuario:CLAVE@127.0.0.1:1', apiKey: 'CLAVE-SECRETA', timeoutMs: 700 });
      const e = await port.readLast(scopeFor(port), '11111111-1111-4111-8111-111111111111').catch((x) => x);
      expect(e.code).toBe('JOURNAL_UNAVAILABLE'); expect(`${e.message}${e.stack}${JSON.stringify(e)}`).not.toMatch(/127[.]0[.]0[.]1|CLAVE/);
      expect((await port.ready()).reason).toBe('UNAVAILABLE');
    });
    it('dos movimientos concurrentes con la misma secuencia: una sola fila en la base', async () => {
      const acc = await newPgAccount(admin); const a = ledger(); const b = ledger();
      await seed(a, scopeFor(a), acc, 1);
      const out = await Promise.all([a.appendLedger(scopeFor(a), deposit(acc, 2)), b.appendLedger(scopeFor(b), deposit(acc, 2))]);
      expect(out.map((o) => o.outcome).sort()).toEqual(['NEW', 'SEQ_CONFLICT']);
      expect((await admin.query(`SELECT array_agg(seq ORDER BY seq) s FROM ${LEDGER_TABLE} WHERE account_id=$1`, [acc])).rows[0].s).toEqual(['1', '2']);
    });
  });
});
