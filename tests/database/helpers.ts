// Utilidades de las pruebas del instalador de bases de datos. Solo destinos locales desechables (ver run-local.sh).
import { createHmac, randomBytes } from 'node:crypto';
import pg from 'pg';
import { MongoClient } from 'mongodb';
// @ts-expect-error módulos .mjs sin tipos
import { validateTarget } from '../../scripts/database/target.mjs';
// @ts-expect-error módulos .mjs sin tipos
import { loadPackage, planFingerprint } from '../../scripts/database/manifest.mjs';
// @ts-expect-error módulos .mjs sin tipos
import { installPg, openPg } from '../../scripts/database/postgres.mjs';
// @ts-expect-error módulos .mjs sin tipos
import { installMongo, openMongo } from '../../scripts/database/mongo.mjs';

export type Any = Record<string, any>;
export const ENV = {
  pgAdmin: process.env.INSTALLER_PG_ADMIN_URL, mongoAdmin: process.env.INSTALLER_MONGO_ADMIN_URI,
  rest: process.env.INSTALLER_REST_URL, jwtSecret: process.env.INSTALLER_JWT_SECRET, restDb: process.env.INSTALLER_REST_DB_URL,
};
export const NOMARK = { pg: process.env.INSTALLER_PG_NOMARK_URL, mongo: process.env.INSTALLER_MONGO_NOMARK_URI };
export const hasPg = !!ENV.pgAdmin; export const hasMongo = !!ENV.mongoAdmin; export const hasRest = !!(ENV.rest && ENV.jwtSecret && ENV.restDb);
export const pkg: Any = loadPackage();
export const rand = () => randomBytes(4).toString('hex');
export const withDb = (url: string, db: string) => url.replace(/\/[^/?]*(\?|$)/, `/${db}$1`);

/** Base PostgreSQL desechable que emula los privilegios por defecto que Supabase concede en public. */
export async function freshPgDb(): Promise<{ name: string; url: string }> {
  const name = `inst_${rand()}`;
  const admin = new pg.Client({ connectionString: ENV.pgAdmin }); await admin.connect();
  await admin.query(`CREATE DATABASE ${name}`); await admin.end();
  const url = withDb(ENV.pgAdmin!, name);
  const c = new pg.Client({ connectionString: url }); await c.connect();
  await c.query('GRANT USAGE ON SCHEMA public TO anon, authenticated, service_role; ALTER DEFAULT PRIVILEGES IN SCHEMA public GRANT ALL ON TABLES TO anon, authenticated, service_role');
  await c.end();
  return { name, url };
}
export async function dropPgDb(name: string) { const a = new pg.Client({ connectionString: ENV.pgAdmin }); await a.connect(); await a.query(`DROP DATABASE IF EXISTS ${name} WITH (FORCE)`); await a.end(); }
export const pgTarget = (url: string) => validateTarget({ store: 'postgres', url, urlVar: 'X' });
export const mongoTarget = (database: string, uri = ENV.mongoAdmin) => validateTarget({ store: 'mongo', url: uri, database, urlVar: 'X' });
export const newMongoName = () => `inst_${rand()}`;
export async function dropMongoDb(name: string) { const c = new MongoClient(ENV.mongoAdmin!); await c.connect(); await c.db(name).dropDatabase(); await c.close(); }

export async function installPgWith(url: string, extra: Any = {}) {
  const target = pgTarget(url); const client = await openPg(target);
  try { return await installPg(target, pkg, client, { write: true, confirm: planFingerprint(target, pkg), ...extra }); } finally { await client.end(); }
}
export async function installMongoWith(name: string, extra: Any = {}) {
  const target = mongoTarget(name); const { client, db } = await openMongo(target);
  try { return await installMongo(target, pkg, db, { write: true, confirm: planFingerprint(target, pkg), ...extra }); } finally { await client.close(); }
}
export const jwt = (role: string) => { const b = (o: object) => Buffer.from(JSON.stringify(o)).toString('base64url'); const h = `${b({ alg: 'HS256', typ: 'JWT' })}.${b({ role })}`; return `${h}.${createHmac('sha256', ENV.jwtSecret!).update(h).digest('base64url')}`; };
export const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
