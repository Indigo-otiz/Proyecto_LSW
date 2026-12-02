// OJP-12: el código del journal no contiene DDL ni creación de esquema; ningún módulo alcanza el gestor heredado ni el instalador.
import { describe, expect, it } from 'vitest';
import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';

const DIR = 'projects/rest-api/options_api/src/journal';
const strip = (s: string) => s.replace(/\/\*[\s\S]*?\*\//g, '').replace(/^\s*\/\/.*$/gm, '');
const files = readdirSync(DIR).filter((f) => f.endsWith('.ts')).map((f) => ({ f, s: strip(readFileSync(join(DIR, f), 'utf8')) }));

describe('módulos del journal', () => {
  it('hay módulos que inspeccionar', () => {
    expect(files.length).toBeGreaterThan(3);
  });
  it('no contienen sentencias de esquema ni creación de colecciones o índices', () => {
    const re = /\b(CREATE\s+(TABLE|INDEX|EXTENSION|SCHEMA|ROLE)|ALTER\s+TABLE|DROP\s+(TABLE|SCHEMA|DATABASE|INDEX)|TRUNCATE|createIndex|createIndexes|createCollection|dropDatabase|dropCollection|dropIndex)\b/i;
    for (const { f, s } of files) expect(s, f).not.toMatch(re);
  });
  it('no importan el gestor heredado ni el instalador', () => {
    for (const { f, s } of files) expect(s, f).not.toMatch(/dualDatabaseManager|clean-install|saveOrderIntent|listOrderIntents/);
  });
  it('el módulo de PostgreSQL no usa el cliente de MongoDB y viceversa (OJP-01)', () => {
    const pg = files.find((x) => x.f === 'postgresOrderJournal.ts');
    const mg = files.find((x) => x.f === 'mongoOrderJournal.ts');
    expect(pg?.s).not.toMatch(/mongodb/);
    expect(mg?.s).not.toMatch(/fetch\s*\(|PostgREST/);
  });
});
