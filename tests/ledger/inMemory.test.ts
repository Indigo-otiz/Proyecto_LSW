// Libro en memoria (solo pruebas) frente a la batería de contrato, y su rechazo donde se exige durabilidad.
import { describe, expect, it } from 'vitest';
import { randomUUID } from 'node:crypto';
import { InMemoryOrderJournal } from '../../projects/rest-api/options_api/src/journal/index.js';
import { InMemoryLedger, assertDurableLedger, createInMemoryLedgerStore, createJournalIntentLookup } from '../../projects/rest-api/options_api/src/ledger/index.js';
import { makeIntent } from '../journal/helpers.js';
import { runLedgerContract } from './contractBattery.js';
import { OWNER_A, codeOf, deposit, scopeFor } from './helpers.js';

runLedgerContract('memoria', async () => {
  const store = createInMemoryLedgerStore();
  const journal = new InMemoryOrderJournal({ datastore: 'MONGODB' });
  const lookup = createJournalIntentLookup(journal);
  const mk = () => new InMemoryLedger({ datastore: 'MONGODB', store, intentLookup: lookup });
  return {
    port: mk(), reopen: mk, newAccountId: async () => randomUUID(),
    seedIntent: async (accountId, ownerRef = OWNER_A) => (await journal.append({ datastore: 'MONGODB', ownerRef, sid: 's' }, makeIntent(accountId, { ownerRef }))).record.intent.id,
  };
});

describe('el libro en memoria no es durable', () => {
  it('se declara no durable y una operación que exige durabilidad lo rechaza', async () => {
    const port = new InMemoryLedger({ datastore: 'POSTGRES_SUPABASE' });
    expect(port.durable).toBe(false);
    expect(await codeOf(Promise.resolve().then(() => assertDurableLedger(port)))).toBe('JOURNAL_CONTRACT');
  });
  it('dos libros de memoria no comparten estado salvo que se les pase el mismo almacén', async () => {
    const a = new InMemoryLedger({ datastore: 'MONGODB' }); const b = new InMemoryLedger({ datastore: 'MONGODB' });
    const acc = randomUUID();
    await a.appendLedger(scopeFor(a), deposit(acc, 1));
    expect(await b.readLast(scopeFor(b), acc)).toBeNull();
  });
  it('sin verificador de intenciones, ORDER_INTENT no es una procedencia soportada', async () => {
    const port = new InMemoryLedger({ datastore: 'MONGODB' });
    const acc = randomUUID();
    const e = await port.appendLedger(scopeFor(port), { accountId: acc, seq: 1, movementType: 'RESERVE_COLLATERAL', amountCents: 5, balanceAfterCents: 5, reservedAfterCents: 5, referenceType: 'ORDER_INTENT', referenceId: randomUUID(), description: '' }).catch((x) => x);
    expect(e.code).toBe('JOURNAL_CONTRACT');
  });
  it('el verificador del journal rechaza un journal de otro almacén', async () => {
    const lookup = createJournalIntentLookup(new InMemoryOrderJournal({ datastore: 'POSTGRES_SUPABASE' }));
    expect(await codeOf(lookup(scopeFor({ datastore: 'MONGODB' }), randomUUID()))).toBe('JOURNAL_CONTRACT');
  });
});
