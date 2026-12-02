// Grupo F (4.1): adaptador al repositorio de órdenes sobre el puerto, y raíz de composición de pruebas. Sin Docker.
import { describe, expect, it } from 'vitest';
import { randomUUID } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { InMemoryOrderJournal, createInMemoryStore, createJournalOrderIntentRepository } from '../../projects/rest-api/options_api/src/journal/index.js';
import { runAdapterContract } from './adapterBattery.js';
import { createIsolatedTestRoot } from './isolatedCompositionRoot.js';
import { OWNER_A, codeOf, makeIntent } from './helpers.js';

runAdapterContract('memoria', async () => {
  const store = createInMemoryStore();
  return {
    repoFor: (ownerRef = OWNER_A) => createJournalOrderIntentRepository({ port: new InMemoryOrderJournal({ datastore: 'MONGODB', store }), scope: { datastore: 'MONGODB', ownerRef, sid: 'sid-prueba' }, requireDurable: false }),
    newAccountId: async () => randomUUID(),
  };
});

describe('construcción del adaptador (OJP-09)', () => {
  it('exige un puerto durable salvo prueba explícita', () => {
    const port = new InMemoryOrderJournal({ datastore: 'MONGODB' });
    const scope = { datastore: 'MONGODB' as const, ownerRef: OWNER_A, sid: 's' };
    expect(() => createJournalOrderIntentRepository({ port, scope })).toThrowError(/no durable/i);
    expect(() => createJournalOrderIntentRepository({ port, scope, requireDurable: false })).not.toThrow();
  });
  it('rechaza un alcance de otro almacén al construir', () => {
    const port = new InMemoryOrderJournal({ datastore: 'MONGODB' });
    expect(() => createJournalOrderIntentRepository({ port, scope: { datastore: 'POSTGRES_SUPABASE', ownerRef: OWNER_A, sid: 's' }, requireDurable: false })).toThrowError(/almacén/i);
  });
  it('el adaptador no conserva revisiones: ni mapas ni cachés en su código', () => {
    const src = readFileSync('projects/rest-api/options_api/src/journal/orderIntentRepositoryAdapter.ts', 'utf8').replace(/\/\*[\s\S]*?\*\//g, '').replace(/^\s*\/\/.*$/gm, '');
    expect(src).not.toMatch(/new\s+(Weak)?Map\b|new\s+Set\b|\bcache\b|lastRevision|observedRevision/i);
  });
});

describe('raíz de composición de pruebas (4.1)', () => {
  const principal = (datastore: 'MONGODB' | 'POSTGRES_SUPABASE' = 'MONGODB') => ({ email: OWNER_A, datastore, sid: 'sid-0001' });
  const ports = () => ({ MONGODB: new InMemoryOrderJournal({ datastore: 'MONGODB' }), POSTGRES_SUPABASE: new InMemoryOrderJournal({ datastore: 'POSTGRES_SUPABASE' }) });

  it('con el modo aislado entrega un repositorio ligado al almacén y al dueño de la sesión', async () => {
    const root = createIsolatedTestRoot({ mode: 'isolated', ports: ports(), allowNonDurable: true });
    const { repository, scope } = await root.repositoryFor(principal());
    expect(scope).toEqual({ datastore: 'MONGODB', ownerRef: OWNER_A, sid: 'sid-0001' });
    const v = await repository.create(makeIntent(randomUUID()));
    expect(v.revision).toBe(1);
  });
  it('dos sesiones en almacenes distintos no ven las órdenes una de otra', async () => {
    const root = createIsolatedTestRoot({ mode: 'isolated', ports: ports(), allowNonDurable: true });
    const acc = randomUUID();
    const m = await root.repositoryFor(principal('MONGODB'));
    const s = await root.repositoryFor(principal('POSTGRES_SUPABASE'));
    const v = await m.repository.create(makeIntent(acc));
    expect(await s.repository.findIntentById(v.id)).toBeNull();
    expect(await s.repository.listByAccount(acc)).toEqual([]);
  });
  it('modo inactivo o inválido, encabezado discrepante y puerto no durable fallan cerrados', async () => {
    for (const mode of [undefined, 'legacy', 'x']) {
      expect(await codeOf(createIsolatedTestRoot({ mode, ports: ports(), allowNonDurable: true }).repositoryFor(principal()))).toBe('JOURNAL_NOT_READY');
    }
    const root = createIsolatedTestRoot({ mode: 'isolated', ports: ports(), allowNonDurable: true });
    expect(await codeOf(root.repositoryFor(principal('MONGODB'), { requestedDatastore: 'POSTGRES_SUPABASE' }))).toBe('JOURNAL_CONTRACT');
    expect(await codeOf(createIsolatedTestRoot({ mode: 'isolated', ports: ports() }).repositoryFor(principal()))).toBe('JOURNAL_NOT_READY');
  });
});
