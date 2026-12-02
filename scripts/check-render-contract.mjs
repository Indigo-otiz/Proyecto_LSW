// CFG-13/CFG-16: valida render.yaml contra el esquema de la API con valores
// SINTÉTICOS. Nunca lee process.env ni secretos productivos.
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const SYNTHETIC = Object.freeze({
  SUPABASE_URL: 'https://synthetic-project.supabase.co',
  SUPABASE_DB_URL: 'postgresql://synthetic.invalid:5432/postgres',
  SUPABASE_SERVICE_ROLE_KEY: 'SYNTHETIC_SERVICE_ROLE',
  MONGODB_URI: 'mongodb+srv://synthetic.invalid/synthetic',
  MONGODB_DATABASE: 'synthetic',
});
const MALFORMED = Object.freeze({
  SUPABASE_URL: 'not-a-url', SUPABASE_DB_URL: 'not-a-url', SUPABASE_SERVICE_ROLE_KEY: 'has space',
  MONGODB_URI: 'not-a-url', MONGODB_DATABASE: '   ',
});
const API_COMMAND = 'options_api/dist/index.js';
// Variables privadas que nunca deben llevar un valor literal en el Blueprint (usar sync: false).
// SUPABASE_URL se incluye porque su forma legada puede contener credenciales de PostgreSQL.
const SECRET_KEY_PATTERN = /(SECRET|PASSWORD|TOKEN|API_KEY|SERVICE_ROLE|_KEY_ID$|_URI$|_DB_URL$)/;
const SECRET_KEYS = new Set(['SUPABASE_URL', 'SUPABASE_DB_URL', 'SUPABASE_SERVICE_ROLE_KEY', 'MONGODB_URI']);
const isSecretKey = (key) => SECRET_KEYS.has(key) || SECRET_KEY_PATTERN.test(key);

// Analizador de subconjunto: solo `services:` -> `- type/name/startCommand` y
// `envVars:` -> `- key/value|sync`. Cualquier otra forma en envVars falla.
export function parseRenderServices(text) {
  const services = [];
  let service; let inEnv = false; let env;
  for (const [i, raw] of text.split(/\r?\n/).entries()) {
    const line = raw.replace(/\s+#.*$/, '');
    if (!line.trim() || line.trim().startsWith('#')) continue;
    const at = `render.yaml:${i + 1}`;
    let m;
    if ((m = line.match(/^  - (\w+): (.*)$/))) { service = { env: [], [m[1]]: unquote(m[2]) }; services.push(service); inEnv = false; continue; }
    if (!service) continue;
    if ((m = line.match(/^    (\w+): ?(.*)$/))) { inEnv = m[1] === 'envVars'; if (!inEnv) service[m[1]] = unquote(m[2]); continue; }
    if (!inEnv) continue;
    if ((m = line.match(/^      - key: (\S+)$/))) { env = { key: m[1] }; service.env.push(env); continue; }
    if (env && (m = line.match(/^        (value|sync): (.*)$/))) { if (m[1] in env) throw new Error(`Campo ${m[1]} duplicado en la variable ${env.key} (${at})`); env[m[1]] = unquote(m[2]); continue; }
    if (/^      /.test(line)) throw new Error(`Construcción de envVars no soportada (${at})`);
  }
  return services;
}
function unquote(v) { const t = v.trim(); return /^(["']).*\1$/.test(t) ? t.slice(1, -1) : t; }

export function renderEnvironment(service) {
  const env = {}; const privateKeys = [];
  for (const v of service.env) {
    if (v.sync === 'false') { privateKeys.push(v.key); env[v.key] = SYNTHETIC[v.key] ?? 'SYNTHETIC_VALUE'; }
    else if (v.value !== undefined) env[v.key] = v.value;
    else throw new Error(`Variable ${v.key} sin value ni sync:false (no verificable)`);
  }
  return { env, privateKeys };
}

function failure(parse, env) { try { parse(env); return null; } catch (e) { return e; } }

// Devuelve { errors, warnings, static, effectiveOnly }. Sin I/O salvo el que reciba.
export function checkRenderContract(yamlText, configuration) {
  const { parseConfiguration, ConfigurationError, supabaseUrlKind } = configuration;
  const errors = []; const warnings = [];
  let services;
  try { services = parseRenderServices(yamlText); } catch (e) { return { errors: [e.message], warnings, static: [], effectiveOnly: [] }; }
  for (const service of services) {
    const seen = new Set();
    for (const v of service.env) {
      if (seen.has(v.key)) errors.push(`Clave duplicada en ${service.name ?? 'servicio'}: ${v.key}`);
      seen.add(v.key);
      if (v.value !== undefined && v.sync !== undefined) errors.push(`${v.key}: value y sync a la vez son ambiguos`);
      // Nunca se imprime el valor rechazado.
      if (isSecretKey(v.key) && v.sync !== 'false' && v.value !== undefined && v.value !== '') errors.push(`Valor literal en variable privada ${v.key}: usar sync: false`);
    }
  }
  const api = services.find((s) => s.startCommand?.includes(API_COMMAND));
  if (!api) return { errors: ['Servicio de la API no encontrado en render.yaml'], warnings, static: [], effectiveOnly: [] };
  let envData;
  try { envData = renderEnvironment(api); } catch (e) { return { errors: [e.message], warnings, static: [], effectiveOnly: [] }; }
  const { env, privateKeys } = envData;
  const bad = failure(parseConfiguration, env);
  if (bad) errors.push(`Configuración declarada inválida: ${bad instanceof ConfigurationError ? bad.variables.join(', ') : 'error no controlado'}`);
  const profile = env.INTEGRATION_PROFILE ?? 'CONTRACT_ONLY';
  if (!bad && profile === 'F2A_PERSISTENCE') {
    for (const key of Object.keys(SYNTHETIC)) {
      const without = { ...env }; delete without[key];
      const missing = failure(parseConfiguration, without);
      // SUPABASE_DB_URL es opcional con SUPABASE_URL legada; con la sintética canónica es requerida.
      if (!missing || !missing.variables?.includes(key)) errors.push(`Sonda negativa (ausente) no detectó ${key}`);
      const wrong = failure(parseConfiguration, { ...env, [key]: MALFORMED[key] });
      if (!wrong || !wrong.variables?.includes(key)) errors.push(`Sonda negativa (mal formada) no detectó ${key}`);
    }
    if (supabaseUrlKind && privateKeys.includes('SUPABASE_URL')) warnings.push('SUPABASE_URL: la forma legada postgresql:// está deprecada; migrar a HTTPS del proyecto + SUPABASE_DB_URL (no verificable estáticamente)');
  }
  return {
    errors, warnings,
    static: [`perfil ${profile}`, 'flags del perfil', 'nombres de variables propias conocidas', 'formatos con valores sintéticos', 'sondas negativas'],
    effectiveOnly: privateKeys.map((k) => `${k}: existencia y formato reales solo en la configuración efectiva de Render`),
  };
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const configuration = await import(pathToFileURL(path.join(root, 'projects/rest-api/options_api/dist/config/configuration.js')).href);
  const persistence = await import(pathToFileURL(path.join(root, 'projects/rest-api/options_api/dist/config/persistenceProfile.js')).href);
  const appConfig = await import(pathToFileURL(path.join(root, 'projects/rest-api/options_api/dist/config/appConfig.js')).href);
  const file = process.argv[2] ?? path.join(root, 'render.yaml');
  const result = checkRenderContract(fs.readFileSync(file, 'utf8'), { ...configuration, ...persistence, ConfigurationError: appConfig.ConfigurationError });
  console.log('Validado estáticamente:\n  - ' + result.static.join('\n  - '));
  console.log('Solo verificable con la configuración efectiva de Render:\n  - ' + (result.effectiveOnly.join('\n  - ') || 'ninguna'));
  for (const w of result.warnings) console.warn(`AVISO: ${w}`);
  for (const e of result.errors) console.error(`ERROR: ${e}`);
  if (result.errors.length) process.exit(1);
  console.log('check:render-contract OK');
}
