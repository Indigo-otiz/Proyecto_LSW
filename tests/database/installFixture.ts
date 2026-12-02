// Instalación del paquete DEFINITIVO (database/ + scripts/database) en destinos locales desechables, para las pruebas que necesitan
// bases ya instaladas pero cuyos almacenes arrancan los runners `verify-*.sh` (variables REAL_*). No usa el motor ni las contribuciones
// del instalador histórico. Solo destinos locales desechables: `validateTarget` exige el marcador del sandbox y nombres desechables.
import pg from 'pg';
// @ts-expect-error módulos .mjs sin tipos
import { validateTarget } from '../../scripts/database/target.mjs';
// @ts-expect-error módulos .mjs sin tipos
import { loadPackage, planFingerprint } from '../../scripts/database/manifest.mjs';
// @ts-expect-error módulos .mjs sin tipos
import { installPg, openPg } from '../../scripts/database/postgres.mjs';
// @ts-expect-error módulos .mjs sin tipos
import { installMongo, openMongo } from '../../scripts/database/mongo.mjs';

/** Deja la base PostgreSQL desechable `url` sin objetos de la aplicación ni registro de instalación (el rol `service_role` ya existe). */
export async function resetPgDatabase(url: string): Promise<void> {
  const target = validateTarget({ store: 'postgres', url, urlVar: 'X' });
  if (!target.local) throw new Error('resetPgDatabase solo opera sobre destinos locales');
  const c = new pg.Client({ connectionString: url }); await c.connect();
  try { await c.query('DROP SCHEMA IF EXISTS sixseven_installation CASCADE; DROP SCHEMA public CASCADE; CREATE SCHEMA public; GRANT USAGE ON SCHEMA public TO service_role'); } finally { await c.end(); }
}

/** Instala el paquete definitivo (esquema y semillas) en PostgreSQL y devuelve el resultado del instalador. */
export async function installPostgresDefinitive(url: string): Promise<{ executed?: boolean; phases?: string[] }> {
  const pkg = loadPackage(); const target = validateTarget({ store: 'postgres', url, urlVar: 'X' }); const client = await openPg(target);
  try { return await installPg(target, pkg, client, { write: true, confirm: planFingerprint(target, pkg) }); } finally { await client.end(); }
}

/** Instala el paquete definitivo en la base MongoDB desechable `database` del servidor `uri` (la reinstalación exige base vacía). */
export async function installMongoDefinitive(uri: string, database: string): Promise<{ executed?: boolean; phases?: string[] }> {
  const pkg = loadPackage(); const target = validateTarget({ store: 'mongo', url: uri, database, urlVar: 'X' }); const { client, db } = await openMongo(target);
  try { return await installMongo(target, pkg, db, { write: true, confirm: planFingerprint(target, pkg) }); } finally { await client.close(); }
}
