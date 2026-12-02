import { describe, expect, it } from 'vitest';
import { assertDisposableName, assertLocalSandbox, SANDBOX_TOKEN } from './safeTarget.js';

const ok = { REAL_DB_SANDBOX: SANDBOX_TOKEN, REAL_PG_URL: 'postgres://postgres:t@127.0.0.1:55432/postgres', REAL_POSTGREST_URL: 'http://127.0.0.1:53000', REAL_MONGO_URI: 'mongodb://127.0.0.1:57017/?directConnection=true' };
describe('guardia de destinos destructivos', () => {
  it('acepta solo el sandbox local explícito', () => expect(() => assertLocalSandbox(ok)).not.toThrow());
  it.each([
    ['sin autorización explícita', { ...ok, REAL_DB_SANDBOX: undefined }],
    ['PostgreSQL remoto (Supabase)', { ...ok, REAL_PG_URL: 'postgres://u:p@db.abcd.supabase.co:5432/postgres' }],
    ['MongoDB Atlas (srv)', { ...ok, REAL_MONGO_URI: 'mongodb+srv://u:p@cluster0.x.mongodb.net/' }],
    ['MongoDB con varios hosts', { ...ok, REAL_MONGO_URI: 'mongodb://127.0.0.1:1,evil.example.com:2/' }],
    ['host remoto con loopback en userinfo', { ...ok, REAL_MONGO_URI: 'mongodb://127.0.0.1@evil.example.com/' }],
    ['PostgREST remoto', { ...ok, REAL_POSTGREST_URL: 'https://x.supabase.co' }],
    ['URL ambigua', { ...ok, REAL_PG_URL: 'no-es-url' }],
    ['vacío', { REAL_DB_SANDBOX: SANDBOX_TOKEN }],
  ])('rechaza %s', (_n, env) => expect(() => assertLocalSandbox(env)).toThrow());
  it('solo nombres de base desechables', () => {
    expect(assertDisposableName('api_mongo')).toBe('api_mongo');
    for (const n of ['Inversions', 'postgres', 'admin', 'sixseven', 'api_pg; DROP']) expect(() => assertDisposableName(n)).toThrow();
  });
});
