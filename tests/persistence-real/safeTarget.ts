// Guardia previa a cualquier operación destructiva (DROP DATABASE/SCHEMA, dropDatabase): solo sandbox local explícito.
export const SANDBOX_TOKEN = 'sixseven-p6a-local-sandbox';
const LOOPBACK = new Set(['127.0.0.1', 'localhost', '[::1]']);
const hostOf = (u: string, protocols: string[]): string => {
  const url = new URL(u); // lanza si es ambiguo
  if (!protocols.includes(url.protocol)) throw new Error(`protocolo no permitido: ${url.protocol}`);
  if (/,/.test(u.slice(u.indexOf('//') + 2).split('/')[0] ?? '')) throw new Error('varios hosts');
  if (!LOOPBACK.has(url.hostname)) throw new Error(`host no local: ${url.hostname}`);
  return url.hostname;
};
/** Lanza si cualquier destino no es loopback inequívoco o falta la autorización explícita. */
export function assertLocalSandbox(env: Record<string, string | undefined>): void {
  if (env.REAL_DB_SANDBOX !== SANDBOX_TOKEN) throw new Error('Falta REAL_DB_SANDBOX: las pruebas destructivas exigen autorización explícita.');
  try {
    hostOf(env.REAL_PG_URL ?? '', ['postgres:', 'postgresql:']);
    hostOf(env.REAL_POSTGREST_URL ?? '', ['http:']);
    hostOf(env.REAL_MONGO_URI ?? '', ['mongodb:']);
  } catch (e) { throw new Error(`Destino rechazado antes de operar: ${(e as Error).message}`); }
}
export const SAFE_DB_NAME = /^(dep_|mig_|api_)[a-z0-9_]+$/;
export const assertDisposableName = (n: string): string => { if (!SAFE_DB_NAME.test(n)) throw new Error(`Nombre no desechable: ${n}`); return n; };
