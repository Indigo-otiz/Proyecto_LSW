import { createHmac, randomBytes, timingSafeEqual } from 'node:crypto';

// Tokens de acceso firmados (HMAC-SHA256) emitidos al iniciar sesión: identifican al usuario, caducan y no se pueden
// falsificar con solo conocer un correo. La verificación es SIN ESTADO (ni registro de sesiones ni caché).
//  - `v1.<payload>.<firma>`: payload = {sub, exp}. Identifica al usuario, no al almacén ni a la sesión.
//  - `v2.<payload>.<firma>`: payload = {sub, ds, sid, exp}. `ds` es el almacén de la sesión y `sid` un identificador
//    único (>=128 bits aleatorios) por inicio de sesión (v2-sesion-token-v2, STV-01). El prefijo entra en el HMAC, así
//    que un token de una versión no verifica como otra.
export type Datastore = 'POSTGRES_SUPABASE' | 'MONGODB';
export const DATASTORES: readonly Datastore[] = ['POSTGRES_SUPABASE', 'MONGODB'];
export const isDatastore = (v: unknown): v is Datastore => typeof v === 'string' && (DATASTORES as readonly string[]).includes(v);
/**
 * Almacén pedido en una ruta de cuentas: encabezado `x-datastore-mode`, si no el cuerpo, si no el predeterminado
 * (PostgreSQL). Un valor presente pero desconocido (otro texto, mayúsculas distintas, lista) devuelve `null`: la ruta debe
 * rechazarlo con 400 ANTES de cualquier lectura o escritura; nunca se degrada a otro almacén.
 */
export function resolveRequestedDatastore(header: unknown, body?: unknown): Datastore | null {
  const given = (v: unknown): boolean => v !== undefined && v !== null && v !== '';
  const h = given(header); const b = given(body);
  if ((h && !isDatastore(header)) || (b && !isDatastore(body))) return null; // cualquiera de los dos presente e inválido
  return h ? (header as Datastore) : b ? (body as Datastore) : 'POSTGRES_SUPABASE';
}

const SID_BYTES = 16; // 128 bits
const SID_MIN_CHARS = Math.ceil((SID_BYTES * 8) / 6); // base64url: 22 caracteres para 16 bytes
// `sid` válido: base64url canónico (re-codificar el valor decodificado reproduce exactamente la cadena) y de al menos
// 128 bits decodificados; no basta con una longitud mínima de texto.
function isCanonicalSid(sid: unknown): sid is string {
  if (typeof sid !== 'string' || sid.length < SID_MIN_CHARS || !/^[A-Za-z0-9_-]+$/.test(sid)) return false;
  const raw = Buffer.from(sid, 'base64url');
  return raw.length >= SID_BYTES && raw.toString('base64url') === sid;
}
const b64 = (s: string | Buffer) => Buffer.from(s).toString('base64url');
const sign = (key: string, version: string, body: string) => createHmac('sha256', key).update(`${version}.${body}`).digest();

export type VerifiedAccess = { email: string; version: 'v1' | 'v2'; datastore?: Datastore; sid?: string };
export type OperationalSession = { email: string; datastore: Datastore; sid: string };

export function issueAccessToken(email: string, key: string, ttlSeconds = 28800, nowMs = Date.now()): string {
  const body = b64(JSON.stringify({ sub: email.toLowerCase(), exp: Math.floor(nowMs / 1000) + ttlSeconds }));
  return `v1.${body}.${b64(sign(key, 'v1', body))}`;
}

/** Emite un token v2 con almacén y `sid` nuevo. Sin clave de firma no se emite nada (lanza). */
export function issueAccessTokenV2(email: string, datastore: Datastore, key: string, ttlSeconds = 28800, nowMs = Date.now()): string {
  if (!key) throw new Error('SESSION_SIGNING_KEY requerida para emitir un token v2');
  if (!isDatastore(datastore)) throw new Error('Almacén de sesión inválido');
  const body = b64(JSON.stringify({
    sub: email.toLowerCase(),
    ds: datastore,
    sid: randomBytes(SID_BYTES).toString('base64url'),
    exp: Math.floor(nowMs / 1000) + ttlSeconds,
  }));
  return `v2.${body}.${b64(sign(key, 'v2', body))}`;
}

export function verifyAccessToken(token: string, key: string, nowMs = Date.now()): VerifiedAccess | null {
  if (!key || typeof token !== 'string') return null;
  const [v, body, sig, extra] = token.split('.');
  if ((v !== 'v1' && v !== 'v2') || !body || !sig || extra !== undefined) return null;
  const given = Buffer.from(sig, 'base64url');
  const want = sign(key, v, body);
  if (given.length !== want.length || !timingSafeEqual(given, want)) return null;
  try {
    const p = JSON.parse(Buffer.from(body, 'base64url').toString('utf8')) as { sub?: unknown; exp?: unknown; ds?: unknown; sid?: unknown };
    if (typeof p.sub !== 'string' || typeof p.exp !== 'number' || p.exp * 1000 <= nowMs) return null;
    if (v === 'v1') return { email: p.sub, version: 'v1' };
    if (!isDatastore(p.ds) || !isCanonicalSid(p.sid)) return null;
    return { email: p.sub, version: 'v2', datastore: p.ds, sid: p.sid };
  } catch { return null; }
}

/** Verificación operacional: SOLO acepta v2 (un v1 no identifica almacén ni sesión). */
export function verifyOperationalSession(token: string, key: string, nowMs = Date.now()): OperationalSession | null {
  const v = verifyAccessToken(token, key, nowMs);
  return v && v.version === 'v2' && v.datastore && v.sid ? { email: v.email, datastore: v.datastore, sid: v.sid } : null;
}

/**
 * Almacén efectivo de una petición con un token ya verificado (STV-04). Para un v2 manda el `ds` firmado: un
 * `x-datastore-mode` presente que lo contradiga (o que no sea un almacén válido) es conflicto y la petición debe
 * rechazarse con 409 ANTES de cualquier consulta; si falta, se usa `ds`. Un v1 conserva el comportamiento legado:
 * `undefined` indica que el llamador aplica su regla anterior (encabezado, con PostgreSQL por omisión).
 */
export function effectiveDatastore(access: VerifiedAccess, header: unknown): { conflict: false; datastore: Datastore | undefined } | { conflict: true } {
  if (access.version !== 'v2' || !access.datastore) return { conflict: false, datastore: undefined };
  if (header === undefined) return { conflict: false, datastore: access.datastore };
  return header === access.datastore ? { conflict: false, datastore: access.datastore } : { conflict: true };
}
