// Paquete de instalacion: carga, checksums de los archivos distribuidos y validacion de semillas antes de escribir.
// No depende del repositorio, de herramientas de planificacion ni de evidencia historica.
import { createHash } from 'node:crypto';
import { readFileSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { InstallError } from './target.mjs';

export const PACKAGE_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..');
const sha = (buf) => createHash('sha256').update(buf).digest('hex');
const PAYLOADS = [
  'database/postgres/001_initial.sql', 'database/postgres/structure.json', 'database/mongo/001_initial.json',
  'database/seeds/catalogs.json', 'database/seeds/postgres.json', 'database/seeds/mongo.json',
];
const MOJIBAKE = /[ÂÃâ][\u0080-¿€™œšŽ‘-„†-•…‰‹›]|�/;
const SECRET_KEYS = /^(api[_-]?key|secret[_-]?key|secret|password|passwd|token|access[_-]?token|private[_-]?key|app[_-]?key|app[_-]?secret|uri|url|dsn|connection[_-]?string|contact|user[_-]?agent)$/i;
const SECRET_VALUES = /(postgres(?:ql)?|mongodb(?:\+srv)?):\/\/|-----BEGIN [A-Z ]*PRIVATE KEY|^[A-Za-z0-9]{32,}$/;
const PUBLIC_AUTH_TYPES = new Set(['PUBLIC_NO_AUTH', 'API_KEY']);
const fail = (reason) => { throw new InstallError('INVALID_PACKAGE', reason); };

const readRaw = (root, rel) => readFileSync(path.join(root, rel));

/** Calcula el manifiesto vigente a partir de los archivos. */
export function buildManifest(root = PACKAGE_ROOT) {
  const files = {};
  for (const rel of PAYLOADS) files[rel] = sha(readRaw(root, rel));
  return { version: '1.0.0', files };
}

export function writeManifest(root = PACKAGE_ROOT) {
  writeFileSync(path.join(root, 'database/manifest.json'), JSON.stringify(buildManifest(root), null, 2) + '\n', 'utf8');
}

function decodeUtf8(buf, rel) {
  if (buf[0] === 0xef && buf[1] === 0xbb && buf[2] === 0xbf) fail(`${rel}: no debe llevar BOM.`);
  let text;
  try { text = new TextDecoder('utf-8', { fatal: true }).decode(buf); } catch { fail(`${rel}: no es UTF-8 valido.`); }
  if (MOJIBAKE.test(text)) fail(`${rel}: contiene caracteres de un error de codificacion.`);
  if (text.includes('\r')) fail(`${rel}: debe usar saltos de linea LF.`);
  return text;
}

function scanSecrets(node, where) {
  if (Array.isArray(node)) return node.forEach((n, i) => scanSecrets(n, `${where}[${i}]`));
  if (node && typeof node === 'object') {
    for (const [k, v] of Object.entries(node)) {
      if (SECRET_KEYS.test(k)) fail(`${where}.${k}: clave de credencial o dato privado en una semilla.`);
      if (k === 'authType' && !PUBLIC_AUTH_TYPES.has(v)) fail(`${where}.authType: solo se admite un tipo de autenticacion publico.`);
      scanSecrets(v, `${where}.${k}`);
    }
    return;
  }
  if (typeof node === 'string' && SECRET_VALUES.test(node)) fail(`${where}: valor con aspecto de credencial o cadena de conexion.`);
}

const isUuid = (v) => typeof v === 'string' && /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(v);

/** Arbol del catalogo: ids/codigos unicos, padre existente del mismo catalogo, sin ciclos, secuencias hermanas unicas. */
export function validateCatalogs(catalogs) {
  const keys = new Set(); const ids = new Set();
  for (const c of catalogs) {
    if (typeof c.key !== 'string' || !c.key || keys.has(c.key) || !isUuid(c.id) || ids.has(c.id) || !Array.isArray(c.values) || !Number.isSafeInteger(c.sequence)) fail(`catalogo invalido o duplicado: ${c.key}`);
    keys.add(c.key); ids.add(c.id);
    const nodes = new Map(); const codes = new Set(); const slots = new Set();
    for (const v of c.values) {
      if (typeof v.code !== 'string' || !v.code || codes.has(v.code) || !isUuid(v.id) || nodes.has(v.id) || ids.has(v.id)) fail(`${c.key}: codigo o id duplicado (${v.code}).`);
      if (!Number.isSafeInteger(v.sequence) || v.sequence < 0) fail(`${c.key}/${v.code}: secuencia invalida.`);
      const slot = JSON.stringify([v.parentId ?? null, v.sequence]);
      if (slots.has(slot)) fail(`${c.key}/${v.code}: secuencia hermana duplicada.`);
      slots.add(slot); codes.add(v.code); nodes.set(v.id, v); ids.add(v.id);
    }
    for (const v of c.values) {
      const seen = new Set([v.id]); let parent = v.parentId;
      while (parent) { if (!nodes.has(parent)) fail(`${c.key}/${v.code}: padre ausente o de otro catalogo.`); if (seen.has(parent)) fail(`${c.key}/${v.code}: ciclo.`); seen.add(parent); parent = nodes.get(parent).parentId; }
    }
  }
}

function validateProviders(seed) {
  const codes = new Set();
  for (const p of seed.providers) {
    if (!p.code || codes.has(p.code)) fail(`${seed.store}: proveedor duplicado o sin codigo (${p.code}).`);
    codes.add(p.code);
    if (typeof p.displayName !== 'string' || !p.displayName || typeof p.enabled !== 'boolean' || typeof p.adapterKey !== 'string') fail(`${seed.store}/${p.code}: datos obligatorios incompletos.`);
    if (!Array.isArray(p.capabilities) || new Set(p.capabilities).size !== p.capabilities.length || !p.capabilities.every((c) => typeof c === 'string' && c)) fail(`${seed.store}/${p.code}: capacidades invalidas o repetidas.`);
    if (seed.store === 'postgres' && !isUuid(p.id)) fail(`${p.code}: id de proveedor invalido.`);
  }
  const caps = new Set();
  for (const d of seed.defaults) {
    const p = seed.providers.find((x) => x.code === d.provider);
    if (!p) fail(`${seed.store}: la preferencia ${d.capability} referencia un proveedor no registrado (${d.provider}).`);
    if (!p.capabilities.includes(d.capability)) fail(`${seed.store}: ${d.provider} no declara la capacidad ${d.capability}.`);
    if (caps.has(d.capability)) fail(`${seed.store}: preferencia duplicada para ${d.capability}.`);
    caps.add(d.capability);
  }
}

/**
 * Carga el paquete y lo valida COMPLETO antes de cualquier escritura. Rechaza archivo alterado, version desconocida,
 * secretos, errores de codificacion, duplicados y referencias invalidas.
 */
export function loadPackage(root = PACKAGE_ROOT) {
  let manifest;
  try { manifest = JSON.parse(decodeUtf8(readRaw(root, 'database/manifest.json'), 'database/manifest.json')); } catch (e) { if (e instanceof InstallError) throw e; fail('database/manifest.json ausente o ilegible.'); }
  if (manifest.version !== '1.0.0') fail(`version de paquete desconocida: ${String(manifest.version).slice(0, 20)}.`);
  const texts = {};
  for (const rel of PAYLOADS) {
    if (typeof manifest.files?.[rel] !== 'string') fail(`${rel}: no figura en el manifiesto.`);
    const buf = readRaw(root, rel);
    if (sha(buf) !== manifest.files[rel]) throw new InstallError('CHECKSUM_MISMATCH', `Archivo distribuido alterado: ${rel}. No se regenera la referencia automaticamente.`, { file: rel });
    texts[rel] = decodeUtf8(buf, rel);
  }
  const catalogs = JSON.parse(texts['database/seeds/catalogs.json']).catalogs;
  const seeds = { postgres: JSON.parse(texts['database/seeds/postgres.json']), mongo: JSON.parse(texts['database/seeds/mongo.json']) };
  validateCatalogs(catalogs);
  for (const s of Object.values(seeds)) { scanSecrets(s.providers, `${s.store}.providers`); scanSecrets(s.defaults, `${s.store}.defaults`); validateProviders(s); }
  scanSecrets(catalogs, 'catalogs');
  const hashes = (store) => ({
    manifestSha256: sha(Buffer.from(JSON.stringify(manifest))),
    schemaSha256: sha(Buffer.from(store === 'postgres' ? manifest.files['database/postgres/001_initial.sql'] + manifest.files['database/postgres/structure.json'] : manifest.files['database/mongo/001_initial.json'])),
    seedsSha256: sha(Buffer.from(manifest.files['database/seeds/catalogs.json'] + manifest.files[`database/seeds/${store}.json`])),
  });
  return {
    version: manifest.version, manifest, catalogs, seeds,
    structure: JSON.parse(texts['database/postgres/structure.json']),
    sql: texts['database/postgres/001_initial.sql'],
    mongo: JSON.parse(texts['database/mongo/001_initial.json']),
    hashes: { postgres: hashes('postgres'), mongo: hashes('mongo') },
  };
}

/**
 * Resultado de una verificacion. estructural: instalacion COMPLETE con estructura y semillas correctas.
 * integral: PASS solo si ademas TODOS los planos de seguridad se comprobaron y pasaron; FAIL si algo fallo;
 * PARCIAL si no hay fallos pero algun plano quedo NO_VERIFICADO (p. ej. por falta de credenciales).
 */
export function summarize(r) {
  const structural = r.state === 'COMPLETE' && r.structure.status === 'PASS' && r.seeds.status === 'PASS' ? 'PASS' : 'FAIL';
  const planes = Object.entries(r.planes ?? {});
  const pending = planes.filter(([, p]) => p.status === 'NO_VERIFICADO').map(([n]) => n);
  const failed = structural === 'FAIL' || planes.some(([, p]) => p.status === 'FAIL');
  return { structural, integral: failed ? 'FAIL' : pending.length ? 'PARCIAL' : 'PASS', pending };
}

/** Huella del plan: motor, destino sin secretos, version y hashes. La confirmacion debe coincidir. */
export function planFingerprint(target, pkg) {
  const h = pkg.hashes[target.store];
  return sha(Buffer.from(JSON.stringify([target.store, target.label, pkg.version, h.manifestSha256, h.schemaSha256, h.seedsSha256]))).slice(0, 16);
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url) && process.argv[2] === '--update') {
  writeManifest(); console.log('database/manifest.json actualizado.');
}
