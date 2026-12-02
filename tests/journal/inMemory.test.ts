// Grupo A: implementación de memoria (solo para pruebas) frente a la batería de contrato, y su rechazo donde se exige durabilidad.
import { describe, expect, it } from 'vitest';
import { randomUUID } from 'node:crypto';
import { InMemoryOrderJournal, assertDurablePort, createInMemoryStore } from '../../projects/rest-api/options_api/src/journal/index.js';
import { runJournalContract } from './contractBattery.js';
import { codeOf, makeIntent, scopeFor } from './helpers.js';

runJournalContract('memoria', async () => {
  const store = createInMemoryStore();
  const port = new InMemoryOrderJournal({ datastore: 'MONGODB', store });
  return { port, reopen: () => new InMemoryOrderJournal({ datastore: 'MONGODB', store }), newAccountId: async () => randomUUID() };
});

describe('OJP-09: la memoria no es journal durable', () => {
  it('se declara no durable y una operación que exige durabilidad la rechaza', async () => {
    const port = new InMemoryOrderJournal({ datastore: 'POSTGRES_SUPABASE' });
    expect(port.durable).toBe(false);
    expect(() => assertDurablePort(port)).toThrowError(/no durable/i);
    expect(await codeOf(Promise.resolve().then(() => assertDurablePort(port)))).toBe('JOURNAL_CONTRACT');
  });
  it('dos puertos de memoria no comparten estado salvo que se les pase el mismo almacén', async () => {
    const a = new InMemoryOrderJournal({ datastore: 'MONGODB' });
    const b = new InMemoryOrderJournal({ datastore: 'MONGODB' });
    await a.append(scopeFor(a), makeIntent(randomUUID()));
    expect(await b.listUnresolved(scopeFor(b))).toEqual([]);
  });
});
