#!/usr/bin/env node
// Genera los scripts de preparacion directa (sixseven-postgres.sql y sixseven-mongodb.js) a partir del paquete canonico de database/.
// No mantiene una segunda definicion de estructuras ni semillas: todo se deriva de database/ y de loadPackage().
//   node scripts/direct-scripts/generate.mjs --write            regenera database/direct/
//   node scripts/direct-scripts/generate.mjs --check            falla si database/direct/ difiere del paquete canonico
//   node scripts/direct-scripts/generate.mjs --export <carpeta> copia byte a byte los mismos archivos (p. ej. para distribuirlos aparte)
import { createHash } from 'node:crypto';
import { cpSync, existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { PACKAGE_ROOT, loadPackage } from '../database/manifest.mjs';

const HERE = path.dirname(fileURLToPath(import.meta.url));
export const OUT_DIR = 'database/direct';
export const POSTGRES_FILE = 'sixseven-postgres.sql';
export const MONGO_FILE = 'sixseven-mongodb.js';
const sha = (s) => createHash('sha256').update(s).digest('hex');
const sqlLit = (s) => `'${String(s).replace(/'/g, "''")}'`;
const jsonLit = (v) => `${sqlLit(JSON.stringify(v))}::jsonb`;
const tpl = (name) => readFileSync(path.join(HERE, name), 'utf8');
const fill = (text, map) => Object.entries(map).reduce((t, [k, v]) => t.split(`@@${k}@@`).join(v), text);
const nullable = (v) => (v === null || v === undefined ? 'NULL' : sqlLit(v));

function postgresSeeds(pkg) {
  const s = pkg.seeds.postgres; const L = [];
  for (const p of s.providers) {
    L.push(`INSERT INTO public.f2a_market_data_providers (id, code, display_name, enabled, adapter_key, capabilities, revision, connection_config) VALUES (${sqlLit(p.id)}, ${sqlLit(p.code)}, ${sqlLit(p.displayName)}, ${p.enabled}, ${sqlLit(p.adapterKey)}, ${jsonLit(p.capabilities)}, 1, ${jsonLit(p.connectionConfig ?? {})}) ON CONFLICT (code) DO NOTHING;`);
  }
  for (const d of s.defaults) {
    L.push(`INSERT INTO public.f2a_market_data_defaults (capability, provider_id, revision) SELECT ${sqlLit(d.capability)}, id, 1 FROM public.f2a_market_data_providers WHERE code = ${sqlLit(d.provider)} ON CONFLICT (capability) DO NOTHING;`);
  }
  for (const c of pkg.catalogs) {
    L.push(`INSERT INTO public.catalogs (id, sequence, active, description, image_url, key, label, collection, section, route, created_at, updated_at) VALUES (${sqlLit(c.id)}, ${Number(c.sequence)}, ${c.active}, ${nullable(c.description)}, ${nullable(c.imageUrl)}, ${sqlLit(c.key)}, ${sqlLit(c.label)}, ${nullable(c.collection)}, ${nullable(c.section)}, ${nullable(c.route)}, ${sqlLit(c.createdAt)}, ${sqlLit(c.updatedAt)}) ON CONFLICT (key) DO NOTHING;`);
    for (const v of c.values) {
      L.push(`INSERT INTO public.catalog_values (id, sequence, active, description, image_url, catalog_id, parent_id, code, value, alias) VALUES (${sqlLit(v.id)}, ${Number(v.sequence)}, ${v.active}, ${nullable(v.description)}, ${nullable(v.imageUrl)}, ${sqlLit(c.id)}, ${nullable(v.parentId)}, ${sqlLit(v.code)}, ${sqlLit(v.value)}, ${nullable(v.alias)}) ON CONFLICT (catalog_id, code) DO NOTHING;`);
    }
  }
  return L.join('\n');
}

export function buildPostgres(pkg = loadPackage()) {
  const tables = pkg.structure.tables;
  const appTables = Object.keys(tables).sort();
  const expectedSeeds = {
    providers: pkg.seeds.postgres.providers.map((p) => p.code).sort(),
    defaults: pkg.seeds.postgres.defaults.map((d) => `${d.capability}=${d.provider}`).sort(),
    catalogs: Object.fromEntries(pkg.catalogs.map((c) => [c.key, c.values.map((v) => v.code).sort()])),
  };
  const h = pkg.hashes.postgres;
  return fill(tpl('template-postgres.sql'), {
    VERSION: pkg.version, MANIFEST_SHA: h.manifestSha256, SCHEMA_SHA: h.schemaSha256, SEEDS_SHA: h.seedsSha256,
    APP_TABLES: appTables.map(sqlLit).join(','), SQL_001: pkg.sql.trimEnd(), SEEDS: postgresSeeds(pkg),
    EXPECTED_STRUCTURE: jsonLit(tables), EXPECTED_SEEDS: jsonLit(expectedSeeds),
  });
}

export function buildMongo(pkg = loadPackage()) {
  const h = pkg.hashes.mongo;
  const data = { version: pkg.version, hashes: h, registry: pkg.mongo.registry, collections: pkg.mongo.collections, seeds: { providers: pkg.seeds.mongo.providers, defaults: pkg.seeds.mongo.defaults }, catalogs: pkg.catalogs };
  return fill(tpl('template-mongodb.js'), {
    VERSION: pkg.version, MANIFEST_SHA: h.manifestSha256, SCHEMA_SHA: h.schemaSha256, SEEDS_SHA: h.seedsSha256,
    REGISTRY: pkg.mongo.registry.collection, PACKAGE: JSON.stringify(data, null, 1).replace(/\n/g, '\n  '),
  });
}

export function buildAll(root = PACKAGE_ROOT) {
  const pkg = loadPackage(root);
  const files = { [POSTGRES_FILE]: buildPostgres(pkg), [MONGO_FILE]: buildMongo(pkg) };
  const sums = Object.entries(files).map(([name, text]) => ({ name, bytes: Buffer.byteLength(text), sha256: sha(text) }));
  files['README.md'] = fill(tpl('template-readme.md'), { VERSION: pkg.version, PG_SHA: sums[0].sha256, MONGO_SHA: sums[1].sha256 });
  files['SHA256SUMS.txt'] = sums.map((s) => `${s.sha256}  ${s.name}`).join('\n') + '\n';
  files['release.json'] = JSON.stringify({ product: 'SIXSEVEN', packageVersion: pkg.version, manifestSha256: pkg.hashes.postgres.manifestSha256, files: sums }, null, 2) + '\n';
  return files;
}

function main(argv) {
  const files = buildAll();
  const outDir = path.join(PACKAGE_ROOT, OUT_DIR);
  if (argv[0] === '--write') {
    mkdirSync(outDir, { recursive: true });
    for (const [n, t] of Object.entries(files)) writeFileSync(path.join(outDir, n), t, 'utf8');
    console.log(`Escrito ${OUT_DIR}: ${Object.keys(files).join(', ')}`);
  } else if (argv[0] === '--check') {
    const bad = Object.entries(files).filter(([n, t]) => !existsSync(path.join(outDir, n)) || readFileSync(path.join(outDir, n), 'utf8') !== t).map(([n]) => n);
    if (bad.length) { console.error(`Difieren del paquete canonico: ${bad.join(', ')}. Ejecute --write.`); return 1; }
    console.log('Scripts directos coherentes con el paquete canonico.');
  } else if (argv[0] === '--export' && argv[1]) {
    const dest = path.resolve(argv[1]); mkdirSync(dest, { recursive: true });
    for (const n of [...Object.keys(files), 'README.md']) cpSync(path.join(outDir, n), path.join(dest, n));
    console.log(`Copiados a ${dest} (mismos bytes que ${OUT_DIR}).`);
  } else { console.error('Uso: direct-scripts.mjs --write | --check | --export <carpeta>'); return 2; }
  return 0;
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) process.exitCode = main(process.argv.slice(2));
