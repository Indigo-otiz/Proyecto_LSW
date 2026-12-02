// Sin DDL, sin imports de órdenes, sin entorno y sin efectos al construirse (M2a: solo primitivas; D-M2a-10).
import { describe, expect, it, vi } from 'vitest';
import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { InMemoryLedger, MongoLedger, PostgresLedger, createLedgerRouter } from '../../projects/rest-api/options_api/src/ledger/index.js';

const DIR = 'projects/rest-api/options_api/src/ledger';
const strip = (s: string) => s.replace(/\/\*[\s\S]*?\*\//g, '').replace(/^\s*\/\/.*$/gm, '');
const files = readdirSync(DIR).filter((f) => f.endsWith('.ts')).map((f) => ({ f, s: strip(readFileSync(join(DIR, f), 'utf8')) }));

describe('módulo del libro', () => {
  it('contiene exactamente los módulos autorizados', () => {
    expect(files.map((x) => x.f).sort()).toEqual(['common.ts', 'index.ts', 'inMemoryLedger.ts', 'ledgerRouter.ts', 'mongoLedger.ts', 'postgresLedger.ts', 'types.ts'].sort());
  });
  it('no contiene sentencias de esquema ni creación de colecciones o índices', () => {
    const re = /\b(CREATE\s+(TABLE|INDEX|EXTENSION|SCHEMA|ROLE)|ALTER\s+TABLE|DROP\s+(TABLE|SCHEMA|DATABASE|INDEX)|TRUNCATE|createIndex|createIndexes|createCollection|dropDatabase|dropCollection|dropIndex|deleteMany|deleteOne)\b/i;
    for (const { f, s } of files) expect(s, f).not.toMatch(re);
  });
  it('no importa cashService, servicios de órdenes, FailClosedCashPort, el gestor heredado, el instalador ni controladores', () => {
    for (const { f, s } of files) expect(s, f).not.toMatch(/cashService|orderIntentService|orderExecutionService|orderIntentCore|FailClosedCashPort|failClosedCashPort|dualDatabaseManager|clean-install|bootstrapV2|controllers\//);
  });
  it('no lee el entorno (lo inyecta D) y no usa las operaciones de M2b/M2c', () => {
    for (const { f, s } of files) { expect(s, f).not.toMatch(/process\s*\.\s*env/); expect(s, f).not.toMatch(/recordFill|markApplied|listUnapplied|readLastFill|outbox/i); }
  });
  it('PostgreSQL no usa el cliente de MongoDB y viceversa', () => {
    expect(files.find((x) => x.f === 'postgresLedger.ts')?.s).not.toMatch(/mongodb/);
    expect(files.find((x) => x.f === 'mongoLedger.ts')?.s).not.toMatch(/fetch\s*\(|PostgREST/);
  });
});

describe('construir no escribe ni consulta nada (sin efectos al arrancar)', () => {
  it('los puertos y el router no hacen ninguna petición ni llamada al almacén al construirse', () => {
    const http = vi.fn(); const db = { collection: vi.fn(), listCollections: vi.fn() };
    const pg = new PostgresLedger({ restBaseUrl: 'http://127.0.0.1:1', http: http as never });
    const mg = new MongoLedger({ db: db as never });
    createLedgerRouter({ mode: 'isolated', ports: { POSTGRES_SUPABASE: pg, MONGODB: mg } });
    new InMemoryLedger({ datastore: 'MONGODB' });
    expect(http).not.toHaveBeenCalled(); expect(db.collection).not.toHaveBeenCalled(); expect(db.listCollections).not.toHaveBeenCalled();
  });
});
