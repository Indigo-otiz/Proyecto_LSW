// CFG-11/12/14: contrato privado del perfil F2A_PERSISTENCE. Funciones puras:
// devuelven solo nombres de variables inválidas, jamás valores.
export type Profile = 'CONTRACT_ONLY' | 'MARKET_DATA_READ_ONLY' | 'F2A_PERSISTENCE';
export type FlagName = 'SUPABASE_ENABLED' | 'MONGODB_ENABLED' | 'ALPACA_ENABLED' | 'IBKR_ENABLED' | 'WEBULL_ENABLED';
export const FLAG_NAMES: readonly FlagName[] = ['SUPABASE_ENABLED', 'MONGODB_ENABLED', 'ALPACA_ENABLED', 'IBKR_ENABLED', 'WEBULL_ENABLED'];
// Matriz normativa de CFG-02/CFG-11: valor exigido de cada flag por perfil.
export const PROFILE_FLAGS: Readonly<Record<Profile, Readonly<Record<FlagName, 'true' | 'false'>>>> = Object.freeze({
  CONTRACT_ONLY: { SUPABASE_ENABLED: 'false', MONGODB_ENABLED: 'false', ALPACA_ENABLED: 'false', IBKR_ENABLED: 'false', WEBULL_ENABLED: 'false' },
  MARKET_DATA_READ_ONLY: { SUPABASE_ENABLED: 'false', MONGODB_ENABLED: 'false', ALPACA_ENABLED: 'true', IBKR_ENABLED: 'false', WEBULL_ENABLED: 'false' },
  F2A_PERSISTENCE: { SUPABASE_ENABLED: 'true', MONGODB_ENABLED: 'true', ALPACA_ENABLED: 'false', IBKR_ENABLED: 'false', WEBULL_ENABLED: 'false' },
});
const SUPABASE_HTTPS = /^https:\/\/[a-z0-9_-]+\.supabase\.co\/?$/i;
const POSTGRES = /^postgres(?:ql)?:\/\/\S+$/;
const MONGO = /^mongodb(?:\+srv)?:\/\/\S+$/;
export type SupabaseUrlKind = 'CANONICAL' | 'LOCAL' | 'LEGACY' | 'INVALID' | 'ABSENT';
const HAS_HTTP_SCHEME = /https?:\/\//i;
// Local rescue/PostgREST accepts only an explicit loopback origin, never a LAN or arbitrary remote URL.
export function localPostgrestOrigin(value: string): string | undefined {
  if (!/^http:\/\/(?:127\.0\.0\.1|localhost|\[::1\]):[1-9]\d{0,4}\/?$/.test(value)) return undefined;
  try {
    const url = new URL(value);
    return Number(url.port) <= 65535 ? url.origin : undefined;
  } catch { return undefined; }
}

// Forma legada deprecada (CFG-12). Solo se acepta si DualDatabaseManager deriva de ella,
// sin ambigüedad, la URL HTTPS del proyecto; devuelve esa URL o undefined.
//  a) <cadena postgresql>-https://<ref>.supabase.co  (sufijo anclado; el prefijo no contiene otro esquema http(s))
//  b) postgresql://…@db.<ref>.supabase.co[:puerto]/…  (host directo; ".supabase.co" aparece una sola vez)
// No se usan coincidencias de subcadena sobre credenciales, rutas o parámetros.
export function deriveLegacySupabaseRestUrl(value: string): string | undefined {
  if (!value.startsWith('postgresql://')) return undefined;
  const suffixed = /^(postgresql:\/\/\S+?)-https:\/\/([a-z0-9_-]+)\.supabase\.co\/?$/i.exec(value);
  if (suffixed) {
    const [, connection, ref] = suffixed;
    if (HAS_HTTP_SCHEME.test(connection!) || /\.supabase\.co/i.test(connection!)) return undefined;
    return `https://${ref}.supabase.co`;
  }
  if (/\s/.test(value) || HAS_HTTP_SCHEME.test(value) || (value.match(/\.supabase\.co/gi) ?? []).length !== 1) return undefined;
  let url: URL;
  try { url = new URL(value); } catch { return undefined; }
  if (url.protocol !== 'postgresql:') return undefined; // el consumidor solo usa SUPABASE_URL como cadena PG si empieza por postgresql://
  const host = /^db\.([a-z0-9_-]+)\.supabase\.co$/i.exec(url.hostname);
  return host ? `https://${host[1]}.supabase.co` : undefined;
}
// URL HTTPS del proyecto que los consumidores pueden usar, o undefined (SEC-1).
export function resolveSupabaseRestUrl(value: string | undefined): string | undefined {
  if (!value) return undefined;
  const trimmed = value.trim();
  if (SUPABASE_HTTPS.test(trimmed)) return trimmed.replace(/\/$/, '');
  return deriveLegacySupabaseRestUrl(trimmed);
}
/**
 * PostgREST base for the data manager: Supabase mounts it under /rest/v1; a standalone local PostgREST
 * (explicit loopback origin only) serves the same API at its root. resolveSupabaseRestUrl is unchanged,
 * so consumers such as the order journal keep treating a loopback URL as invalid (ISO-12, J-04).
 */
export function resolveSupabaseRestBaseUrl(value: string | undefined): string | undefined {
  const local = value ? localPostgrestOrigin(value.trim()) : undefined;
  if (local) return local;
  const origin = resolveSupabaseRestUrl(value);
  return origin ? `${origin}/rest/v1` : undefined;
}
export function supabaseUrlKind(value: string | undefined): SupabaseUrlKind {
  if (value === undefined || value === '') return 'ABSENT';
  if (SUPABASE_HTTPS.test(value)) return 'CANONICAL';
  if (localPostgrestOrigin(value)) return 'LOCAL';
  return deriveLegacySupabaseRestUrl(value) ? 'LEGACY' : 'INVALID';
}
export interface PersistenceVariables {
  SUPABASE_URL?: string | undefined; SUPABASE_DB_URL?: string | undefined; SUPABASE_SERVICE_ROLE_KEY?: string | undefined;
  MONGODB_URI?: string | undefined; MONGODB_DATABASE?: string | undefined;
}
export function invalidPersistenceVariables(v: PersistenceVariables): string[] {
  const bad: string[] = [];
  const kind = supabaseUrlKind(v.SUPABASE_URL);
  if (kind === 'ABSENT' || kind === 'INVALID') bad.push('SUPABASE_URL');
  const db = v.SUPABASE_DB_URL;
  if (db ? !POSTGRES.test(db) : (kind === 'CANONICAL' || kind === 'LOCAL')) bad.push('SUPABASE_DB_URL');
  if (!v.SUPABASE_SERVICE_ROLE_KEY || !/^\S+$/.test(v.SUPABASE_SERVICE_ROLE_KEY)) bad.push('SUPABASE_SERVICE_ROLE_KEY');
  if (!v.MONGODB_URI || !MONGO.test(v.MONGODB_URI)) bad.push('MONGODB_URI');
  if (!v.MONGODB_DATABASE || !v.MONGODB_DATABASE.trim()) bad.push('MONGODB_DATABASE');
  return bad;
}
