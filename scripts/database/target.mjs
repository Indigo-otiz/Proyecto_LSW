// Validacion del destino ANTES de abrir cualquier conexion. Sin valores predeterminados ni lectura de .env.
// La cadena se analiza una sola vez: el driver recibe unicamente los componentes validados (`connection`), nunca la URL original.
export class InstallError extends Error {
  constructor(code, message, extra = {}) { super(message); this.code = code; Object.assign(this, extra); }
}

const LOOPBACK = new Set(['127.0.0.1', 'localhost', '::1']);
export const DISPOSABLE_NAME = /^(dep_|mig_|api_|inst_|ci_)[a-z0-9_]+$/;
/** Marcador que debe existir en el propio servidor para tratarlo como sandbox desechable. */
export const SANDBOX_MARKER = Object.freeze({ postgresDatabase: 'sixseven_local_sandbox', mongoDatabase: 'sixseven_local_sandbox', mongoCollection: 'marker' });

const HOSTNAME = /^(?:[A-Za-z0-9](?:[A-Za-z0-9.-]*[A-Za-z0-9])?|\[[0-9A-Fa-f:]+\])$/;
const PG_SSLMODE = { disable: false, require: { rejectUnauthorized: false }, 'verify-full': true };
const MONGO_OPTIONS = new Map(['directConnection', 'authSource', 'authMechanism', 'tls', 'ssl', 'retryWrites', 'w', 'appName'].map((k) => [k.toLowerCase(), k]));

const bad = (msg) => new InstallError('INVALID_TARGET', msg);
const decode = (s, what) => { try { return decodeURIComponent(s); } catch { throw bad(`La cadena de conexion tiene ${what} mal codificado.`); } };

function closedQuery(parsed, canonical, store) {
  const seen = new Set(); const out = [];
  for (const [rawKey, value] of parsed.searchParams) {
    const key = canonical(rawKey);
    if (!key) throw bad(`Parametro de conexion no permitido para ${store}: «${rawKey.slice(0, 40)}».`);
    if (seen.has(key)) throw bad(`Parametro de conexion duplicado: «${key}».`);
    seen.add(key); out.push([key, value]);
  }
  return out;
}

/**
 * @param {{store?:string,url?:string,database?:string,allowRemote?:boolean,urlVar?:string}} t
 * @returns {{store:string,host:string,port:number|null,database:string,local:boolean,disposableName:boolean,disposable:boolean,label:string,connection:object}}
 *   `disposable` es false aqui: solo la conexion lo confirma tras leer el marcador del sandbox.
 */
export function validateTarget(t = {}) {
  const { store, url, database, allowRemote = false, urlVar } = t;
  if (store !== 'postgres' && store !== 'mongo') throw bad('Falta el almacen (postgres o mongo) o no es valido.');
  if (store === 'mongo' && !database) throw bad('Falta el nombre de la base MongoDB (--database); no hay valor predeterminado.');
  if (!url) throw new InstallError('MISSING_CREDENTIALS', `Falta la variable privada ${urlVar ?? 'de destino'} con la cadena de conexion.`, { variable: urlVar });
  let parsed;
  try { parsed = new URL(url); } catch { throw bad('La cadena de conexion no es una URL valida.'); }
  const allowed = store === 'postgres' ? ['postgres:', 'postgresql:'] : ['mongodb:', 'mongodb+srv:'];
  if (!allowed.includes(parsed.protocol)) throw bad(`Protocolo no permitido para ${store}.`);
  const authority = url.slice(url.indexOf('//') + 2).split(/[/?#]/)[0] ?? '';
  const hostPart = authority.includes('@') ? authority.slice(authority.lastIndexOf('@') + 1) : authority;
  if (hostPart.includes(',')) throw bad('Varios hosts: el destino debe ser inequivoco.');
  if (parsed.hash) throw bad('La cadena de conexion no admite fragmento (#).');
  if (!parsed.hostname || !HOSTNAME.test(parsed.hostname) || hostPart.includes('%')) throw bad('El host del destino falta o no es un nombre o direccion literal.');
  const host = parsed.hostname.replace(/^\[(.+)\]$/, '$1');
  const srv = parsed.protocol === 'mongodb+srv:';
  if (srv && parsed.port) throw bad('mongodb+srv no admite puerto.');
  const user = decode(parsed.username, 'el usuario'); const password = decode(parsed.password, 'la contrasena');
  const local = !srv && LOOPBACK.has(host);
  if (!local && allowRemote !== true) throw bad(`Destino no local (${host}) sin --allow-remote.`);

  let dbName; let connection; let port;
  if (store === 'postgres') {
    const fromPath = decode(parsed.pathname.replace(/^\//, ''), 'el nombre de la base');
    if (fromPath.includes('/')) throw bad('El nombre de la base PostgreSQL no puede contener «/».');
    dbName = database ?? fromPath;
    if (!dbName) throw bad('Falta el nombre de la base PostgreSQL en el destino.');
    if (!user) throw new InstallError('MISSING_CREDENTIALS', 'Falta el usuario en la cadena de conexion de PostgreSQL.', { variable: urlVar });
    const q = closedQuery(parsed, (k) => (k === 'sslmode' ? 'sslmode' : null), store);
    const sslmode = q.find(([k]) => k === 'sslmode')?.[1] ?? (local ? 'disable' : 'verify-full');
    if (!Object.hasOwn(PG_SSLMODE, sslmode)) throw bad(`sslmode no permitido: «${sslmode.slice(0, 20)}» (disable, require o verify-full).`);
    if (!local && sslmode !== 'verify-full') throw bad('Un destino remoto de PostgreSQL exige sslmode=verify-full.');
    port = parsed.port ? Number(parsed.port) : 5432;
    connection = { host, port, user, ...(password ? { password } : {}), database: dbName, ssl: PG_SSLMODE[sslmode] };
  } else {
    dbName = database;
    const q = closedQuery(parsed, (k) => MONGO_OPTIONS.get(k.toLowerCase()) ?? null, store);
    const options = Object.fromEntries(q);
    if (!local) {
      const tls = options.tls ?? options.ssl;
      if (srv ? tls === 'false' : tls !== 'true') throw bad('Un destino remoto de MongoDB exige TLS (tls=true).');
    }
    if (local) {
      if (options.directConnection !== undefined && options.directConnection !== 'true') throw bad('Un destino MongoDB local exige directConnection=true.');
      options.directConnection = 'true';
    }
    port = srv ? null : (parsed.port ? Number(parsed.port) : 27017);
    const hostOut = host.includes(':') ? `[${host}]` : host;
    const auth = user ? `${encodeURIComponent(user)}${password ? `:${encodeURIComponent(password)}` : ''}@` : '';
    connection = { uri: `${parsed.protocol}//${auth}${hostOut}${port ? `:${port}` : ''}/?${new URLSearchParams(options)}` };
  }
  const target = { store, host, port, database: dbName, local, disposableName: local && DISPOSABLE_NAME.test(dbName), disposable: false, label: `${store}://${host}${port ? `:${port}` : ''}/${dbName}` };
  Object.defineProperty(target, 'connection', { value: Object.freeze(connection), enumerable: false });
  return target;
}

/** Escribir en un destino local exige sandbox desechable: bucle local + nombre desechable + marcador leido en el servidor. */
export function assertDisposable(target, what) {
  if (target.disposable === true) return;
  const why = !target.local ? 'el destino no es de bucle local' : !target.disposableName ? 'el nombre de la base no es desechable (dep_/mig_/api_/inst_/ci_)' : 'el servidor no contiene el marcador del sandbox';
  throw new InstallError('NOT_DISPOSABLE', `${what} solo se aplica a un sandbox local desechable: ${why}; destino: ${target.label}.`);
}

/** Elimina cualquier credencial que pudiera aparecer en un mensaje de error. */
export function redact(message, secrets = []) {
  let out = String(message ?? '');
  for (const s of secrets) if (s && String(s).length >= 3) out = out.split(String(s)).join('***');
  return out.replace(/(postgres(?:ql)?|mongodb(?:\+srv)?):\/\/[^\s'"]+/gi, '$1://***');
}
