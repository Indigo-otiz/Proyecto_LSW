// SEC-1: los errores de persistencia nunca reproducen mensajes arbitrarios de
// drivers, proveedores o fetch (pueden incluir URIs, contraseñas o tokens).
export const PUBLIC_PERSISTENCE_ERROR = 'Operación de persistencia no disponible.';
// W-1: lista explícita; un identificador controlado por un proveedor no aparece en logs
// aunque tenga forma inocua. Lo desconocido se reduce a un valor constante.
const KNOWN_NAMES: ReadonlySet<string> = new Set([
  'Error', 'TypeError', 'RangeError', 'SyntaxError', 'AbortError', 'TimeoutError', 'AggregateError',
  'MongoError', 'MongoServerError', 'MongoNetworkError', 'MongoNetworkTimeoutError',
  'MongoServerSelectionError', 'MongoParseError', 'MongoAPIError', 'MongoRuntimeError',
]);
const KNOWN_CODES: ReadonlySet<string> = new Set([
  'ECONNREFUSED', 'ECONNRESET', 'ECONNABORTED', 'ETIMEDOUT', 'ENOTFOUND', 'EAI_AGAIN', 'EPIPE', 'EHOSTUNREACH', 'ENETUNREACH',
  'UND_ERR_CONNECT_TIMEOUT', 'UND_ERR_HEADERS_TIMEOUT', 'UND_ERR_BODY_TIMEOUT', 'UND_ERR_SOCKET',
  'ERR_INVALID_URL', 'ERR_INVALID_ARG_TYPE', 'ERR_INVALID_ARG_VALUE',
  'DEPTH_ZERO_SELF_SIGNED_CERT', 'SELF_SIGNED_CERT_IN_CHAIN', 'CERT_HAS_EXPIRED', 'UNABLE_TO_VERIFY_LEAF_SIGNATURE',
]);
export const UNKNOWN_ERROR_DIAGNOSTIC = 'Error';
// Lectura defensiva: getters y Proxy pueden lanzar o devolver cualquier cosa.
function read(error: unknown, key: 'name' | 'code'): unknown {
  try { return (error as Record<string, unknown>)[key]; } catch { return undefined; }
}
// Solo elementos de las listas permitidas; jamás el mensaje ni valores arbitrarios.
export function safeDiagnostic(error: unknown): string {
  try {
    const name = read(error, 'name'), code = read(error, 'code');
    const safeName = typeof name === 'string' && KNOWN_NAMES.has(name) ? name : UNKNOWN_ERROR_DIAGNOSTIC;
    return typeof code === 'string' && KNOWN_CODES.has(code) ? `${safeName}:${code}` : safeName;
  } catch { return UNKNOWN_ERROR_DIAGNOSTIC; }
}
// Red de seguridad: cualquier excepción que escape de un método público se
// sustituye por un error constante y se registra solo el diagnóstico seguro.
export function sanitizeThrownErrors(prototype: object, except: readonly string[]): void {
  for (const key of Object.getOwnPropertyNames(prototype)) {
    const original = (prototype as Record<string, unknown>)[key];
    if (key === 'constructor' || except.includes(key) || typeof original !== 'function') continue;
    const fn = original as (...args: unknown[]) => unknown;
    const fail = (error: unknown): never => {
      console.warn('Persistence operation failed:', key, safeDiagnostic(error));
      throw new Error(PUBLIC_PERSISTENCE_ERROR);
    };
    Object.defineProperty(prototype, key, {
      configurable: true, writable: true,
      value(this: unknown, ...args: unknown[]) {
        try {
          const result = fn.apply(this, args);
          return result instanceof Promise ? result.catch(fail) : result;
        } catch (error) { return fail(error); }
      },
    });
  }
}
