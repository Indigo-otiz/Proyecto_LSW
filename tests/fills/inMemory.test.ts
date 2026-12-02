import { describe, expect, it } from 'vitest';
import { randomUUID } from 'node:crypto';
import { InMemoryOrderJournal } from '../../projects/rest-api/options_api/src/journal/index.js';
import { runFillContract } from './contractBattery.js';
import { makeIntent, scopeFor } from '../journal/helpers.js';

// RED: importa de forma controlada para que la ausencia del puerto falle como una asercion de capacidad.
const api = await import('../../projects/rest-api/options_api/src/fills/index.js').catch(() => null);
describe('M2b-1 capacidad requerida', () => {
  it('expone el repositorio y el lookup verificado del journal', () => {
    expect(api?.InMemoryFills).toBeTypeOf('function');
    expect(api?.createFillIntentLookup).toBeTypeOf('function');
  });
  it('expone implementaciones durables PostgreSQL y MongoDB', () => {
    expect(api?.PostgresFills).toBeTypeOf('function');
    expect(api?.MongoFills).toBeTypeOf('function');
  });
});
if (api) runFillContract('memoria', async () => {
  const journal = new InMemoryOrderJournal({ datastore: 'MONGODB' });
  const store = api.createInMemoryFillStore();
  const reopen = () => new api.InMemoryFills({ datastore: 'MONGODB', store, intentLookup: api.createFillIntentLookup(journal) });
  return { port: reopen(), reopen, account: async () => randomUUID(), intent: async (accountId, owner) => {
    const id = randomUUID(); const s = scopeFor(journal, owner);
    await journal.append(s, makeIntent(accountId, { id, ownerRef: s.ownerRef, brokerOrderId: `ord-${id}`, contractsCount: 10 }));
    return id;
  } };
});
