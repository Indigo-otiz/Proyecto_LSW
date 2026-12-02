// Almacenes LOCALES y DESECHABLES de las pruebas del journal. Las estructuras salen del instalador definitivo (`database/`,
// solo lectura) y jamás se ejecutan sobre un destino no desechable; las tablas adicionales de las pruebas son fixtures locales.
import { readFileSync } from 'node:fs';
import { randomUUID } from 'node:crypto';
import { fileURLToPath } from 'node:url';
import pg from 'pg';
import { SANDBOX_TOKEN, assertDisposableName, assertLocalSandbox } from '../persistence-real/safeTarget.js';

const env = process.env;
export const JOURNAL_SANDBOX = 'sixseven-journal-local-sandbox';
export const localEnabled = !!(env.JOURNAL_DB_SANDBOX && env.JOURNAL_PG_URL && env.JOURNAL_REST_URL && env.JOURNAL_MONGO_URI);
export const PG_DB = 'api_journal';
export const REST_URL = env.JOURNAL_REST_URL ?? '';
export const MONGO_URI = env.JOURNAL_MONGO_URI ?? '';
export const pgDbUrl = (): string => env.JOURNAL_PG_URL!.replace(/\/[^/]*$/, `/${assertDisposableName(PG_DB)}`);

if (!localEnabled) console.warn('[journal] OMITIDAS: las pruebas con PostgreSQL, PostgREST y MongoDB no se ejecutan sin scripts/verify-order-journal-local.sh (SKIP, no PASS).');

/** Falla antes de operar si cualquier destino no es loopback, o falta la autorización explícita del sandbox propio. */
export function assertJournalSandbox(): void {
  if (env.JOURNAL_DB_SANDBOX !== JOURNAL_SANDBOX) throw new Error('Falta JOURNAL_DB_SANDBOX: las pruebas con almacenes exigen autorización explícita.');
  assertLocalSandbox({ REAL_DB_SANDBOX: SANDBOX_TOKEN, REAL_PG_URL: env.JOURNAL_PG_URL, REAL_POSTGREST_URL: env.JOURNAL_REST_URL, REAL_MONGO_URI: env.JOURNAL_MONGO_URI });
}

const DATABASE = fileURLToPath(new URL('../../database/', import.meta.url));
/** Esquema PostgreSQL del instalador definitivo (diez tablas, siete estados canónicos); se aplica como una sola sentencia múltiple. */
export const manifestStatements = (): string[] => [readFileSync(`${DATABASE}postgres/001_initial.sql`, 'utf8')];
/** Colección e índices MongoDB del paquete del instalador definitivo. */
export const manifestMongo = (): { name: string; indexes: Array<{ name: string; key: Record<string, 1 | -1>; unique?: boolean }> } =>
  (JSON.parse(readFileSync(`${DATABASE}mongo/001_initial.json`, 'utf8')) as { collections: Array<{ name: string; indexes: Array<{ name: string; key: Record<string, 1 | -1>; unique?: boolean }> }> }).collections.find((c) => c.name === 'orderIntents')!;
// Tras `DROP SCHEMA public CASCADE` la plataforma deja de conceder USO del esquema; las tablas del instalador ya llevan SELECT/INSERT/UPDATE/DELETE
// (perfil CRUD) y las tablas de fixtures reciben exactamente lo mismo: nunca `GRANT ALL`, que ocultaría incompatibilidades del perfil CRUD.
const GRANTS = `GRANT USAGE ON SCHEMA public TO service_role; GRANT SELECT, INSERT, UPDATE, DELETE ON ALL TABLES IN SCHEMA public TO service_role; NOTIFY pgrst, 'reload schema'`;

export async function connectAdmin(): Promise<pg.Client> {
  assertJournalSandbox();
  const c = new pg.Client({ connectionString: pgDbUrl() });
  await c.connect();
  expectDb(await c.query('SELECT current_database() AS d'));
  return c;
}
const expectDb = (r: { rows: Array<{ d: string }> }): void => { if (r.rows[0]?.d !== PG_DB) throw new Error('la base conectada no es la desechable del journal'); };

/**
 * Reinicia el esquema público de la base DESECHABLE y aplica `statements`; espera a que la caché de esquema de PostgREST
 * coincida con la base. (Las lecturas consultan la base real, pero las escrituras usan la caché: por eso se compara el
 * documento OpenAPI, que sale de la caché, con las columnas reales de `f2a_order_intents`.)
 */
export async function resetSchema(c: pg.Client, statements: string[], table = 'f2a_order_intents'): Promise<void> {
  expectDb(await c.query('SELECT current_database() AS d'));
  await c.query('DROP SCHEMA public CASCADE; CREATE SCHEMA public');
  for (const s of statements) await c.query(s);
  await c.query(GRANTS);
  const real = ((await c.query(`SELECT column_name FROM information_schema.columns WHERE table_schema='public' AND table_name='${table}'`)).rows as Array<{ column_name: string }>).map((r) => r.column_name).sort();
  for (let i = 0; i < 80; i++) {
    const r = await fetch(`${REST_URL}/`, { headers: { Accept: 'application/openapi+json' } }).catch(() => null);
    if (r && r.ok) {
      const props = ((await r.json()) as { definitions?: Record<string, { properties?: Record<string, unknown> }> }).definitions?.[table]?.properties;
      const cached = props ? Object.keys(props).sort() : [];
      if (JSON.stringify(cached) === JSON.stringify(real)) return;
    }
    await new Promise((res) => setTimeout(res, 250));
  }
  throw new Error('PostgREST no refrescó la caché de esquema a tiempo');
}

let seq = 0;
/** Crea un usuario y una cuenta reales (la clave foránea de `f2a_order_intents` lo exige) y devuelve el id de la cuenta. */
export async function newPgAccount(c: pg.Client): Promise<string> {
  seq += 1;
  const userId = (await c.query(`INSERT INTO f2a_users (global_user_id, email, password_hash) VALUES ($1,$2,'h') RETURNING id`, [randomUUID(), `journal-${randomUUID().slice(0, 8)}-${seq}@ficticio.test`])).rows[0].id as string;
  return (await c.query(`INSERT INTO f2a_broker_accounts (user_id, global_user_id, broker, account_number, environment, alias, total_cash_cents, options_level) VALUES ($1,$2,'ALPACA',$3,'PAPER','Cuenta sintética',2500000,3) RETURNING id`, [userId, randomUUID(), `JRN-${randomUUID().slice(0, 8)}-${seq}`])).rows[0].id as string;
}
