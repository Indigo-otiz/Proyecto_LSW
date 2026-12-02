#!/usr/bin/env node
/**
 * SIXSEVEN v2 — Fase 6C.2 (tarea 3.2): establece BARS = ALPACA en el catálogo de UN almacén.
 *
 * Usa el mecanismo de la propia aplicación (`getMarketCapabilities` y `setActiveMarketProvider` de
 * `DualDatabaseManager`): no hay SQL ni escritura directa propios. Solo toca la preferencia de BARS.
 *
 * Por defecto es de SOLO LECTURA (dry-run): lee el estado previo, decide y emite evidencia sin credenciales.
 * La escritura exige a la vez `--apply` y `BARS_PROVIDER_WRITE_AUTHORIZED=SIXSEVEN-6C2-BARS-AUTORIZADO` en el entorno.
 * Incluso el dry-run lee el almacén configurado en el `.env` del API: ejecutarlo contra un almacén remoto
 * requiere autorización de coordinación.
 *
 * Con MONGODB exige MONGODB_DATABASE explícito: no asume el nombre de base por defecto de la aplicación.
 * Requiere `npm run build:api`. Uso:
 *   node scripts/configure-bars-provider.mjs --datastore POSTGRES_SUPABASE [--evidence salida.json]
 *   node scripts/configure-bars-provider.mjs --datastore MONGODB [--evidence salida.json]
 *   ... --apply            (solo con autorización)
 *
 * Decisiones y código de salida:
 *   ALREADY_CONFIGURED    0  BARS ya es ALPACA; no se escribe.
 *   SET                   0  BARS sin proveedor; en dry-run se informa, con --apply se escribe y se comprueba.
 *   CONFLICT              3  BARS tiene otro proveedor activo; no se escribe. Lo resuelve coordinación.
 *   PRECONDITION_MISSING  3  ALPACA no está habilitado o no declara BARS (migración 004 / migrate-mongo-v2 sin aplicar).
 *   Uso o autorización 2. Fallo ANTES de escribir (configuración o lectura previa) 4: no se intentó ninguna escritura.
 *   Fallo DURANTE la escritura o en la comprobación POSTERIOR 5: el estado puede haber cambiado; repetir en solo lectura.
 */
import fs from 'node:fs';
import { pathToFileURL } from 'node:url';

export const CAPABILITY = 'BARS';
export const PROVIDER = 'ALPACA';
export const WRITE_AUTH_TOKEN = 'SIXSEVEN-6C2-BARS-AUTORIZADO';
const DATASTORES = ['POSTGRES_SUPABASE', 'MONGODB'];

/** Estado público del catálogo: capacidad → proveedor activo. Nunca incluye credenciales ni configuración de conexión. */
const snapshot = (capabilities) =>
  capabilities.map((c) => ({ capability: c.capability, activeProviderCode: c.activeProviderCode })).sort((a, b) => a.capability.localeCompare(b.capability));

/** Decisión pura a partir de la matriz de capacidades del almacén. */
export function planBarsProvider(capabilities) {
  const bars = capabilities.find((c) => c.capability === CAPABILITY);
  const active = bars?.activeProviderCode ?? '';
  if (active === PROVIDER) return { decision: 'ALREADY_CONFIGURED', active };
  if (active) return { decision: 'CONFLICT', active };
  if (!bars?.supportedProviders?.some((p) => p.code === PROVIDER)) return { decision: 'PRECONDITION_MISSING', active };
  return { decision: 'SET', active };
}

/**
 * Lee, decide y, solo con `apply`, escribe la preferencia de BARS y comprueba el resultado.
 * `store` expone `getMarketCapabilities(datastore)` y `setActiveMarketProvider(capability, provider, datastore)`.
 */
/** Ejecuta un paso y, si lanza, lo relanza marcado con su fase y SIN el mensaje original (puede contener secretos). */
async function phase(name, step) {
  try { return await step(); } catch { throw Object.assign(new Error(`BARS_CONFIG_${name}_FAILED`), { phase: name }); }
}

export async function configureBars(store, datastore, { apply = false, now = () => new Date() } = {}) {
  const before = await phase('READ_BEFORE', () => store.getMarketCapabilities(datastore));
  const plan = planBarsProvider(before);
  const report = {
    capability: CAPABILITY, provider: PROVIDER, datastore,
    mode: apply ? 'APPLY' : 'DRY_RUN_READ_ONLY',
    capturedAt: now().toISOString(),
    includesCredentials: false,
    decision: plan.decision,
    before: snapshot(before),
    alpacaDeclaresBars: before.find((c) => c.capability === CAPABILITY)?.supportedProviders?.some((p) => p.code === PROVIDER) ?? false,
    written: false,
  };
  if (plan.decision !== 'SET' || !apply) return report;

  const result = await phase('WRITE', () => store.setActiveMarketProvider(CAPABILITY, PROVIDER, datastore));
  report.written = result?.success === true;
  const after = snapshot(await phase('VERIFY_AFTER', () => store.getMarketCapabilities(datastore)));
  const others = (rows) => JSON.stringify(rows.filter((r) => r.capability !== CAPABILITY));
  report.after = after;
  report.barsIsAlpaca = after.find((r) => r.capability === CAPABILITY)?.activeProviderCode === PROVIDER;
  report.otherCapabilitiesUnchanged = others(after) === others(report.before);
  report.verified = report.written && report.barsIsAlpaca && report.otherCapabilitiesUnchanged;
  if (!report.verified) report.failure = !report.written ? 'WRITE_REJECTED' : 'VERIFICATION_FAILED';
  return report;
}

export const exitCodeOf = (report) =>
  report.decision === 'CONFLICT' || report.decision === 'PRECONDITION_MISSING' ? 3 : report.mode === 'APPLY' && report.decision === 'SET' && !report.verified ? 5 : 0;

export async function runCli(argv, env, { loadStore = loadApplicationStore, out = console.log, err = console.error } = {}) {
  const known = ['--datastore', '--evidence', '--apply'];
  const value = (flag) => (argv.includes(flag) ? argv[argv.indexOf(flag) + 1] : undefined);
  const datastore = value('--datastore');
  const stray = argv.filter((a, i) => a.startsWith('--') ? !known.includes(a) : !['--datastore', '--evidence'].includes(argv[i - 1]));
  if (stray.length || !DATASTORES.includes(datastore)) { err(`Uso: --datastore ${DATASTORES.join('|')} [--evidence archivo.json] [--apply]`); return 2; }
  const apply = argv.includes('--apply');
  if (apply && env.BARS_PROVIDER_WRITE_AUTHORIZED !== WRITE_AUTH_TOKEN) {
    err('Escritura no autorizada: falta BARS_PROVIDER_WRITE_AUTHORIZED. No se leyó ni se escribió nada.');
    return 2;
  }
  let store, report;
  try {
    store = await loadStore(datastore);
  } catch (e) {
    if (e?.reason === 'MONGODB_DATABASE_MISSING') { err('Falta MONGODB_DATABASE en la configuración: no se asume un nombre de base. No se abrió ninguna conexión ni se intentó ninguna escritura.'); return 4; }
    err('No se pudo cargar la configuración del API (¿falta `npm run build:api` o el .env?). No se abrió ninguna conexión ni se intentó ninguna escritura.');
    return 4;
  }
  try {
    report = await configureBars(store, datastore, { apply });
  } catch (e) {
    if (e?.phase === 'WRITE') { err(`Error DURANTE la escritura en ${datastore}: su resultado es desconocido. Repita en solo lectura para comprobar el estado antes de reintentar.`); return 5; }
    if (e?.phase === 'VERIFY_AFTER') { err(`La escritura en ${datastore} se emitió, pero no se pudo releer el catálogo para verificarla. Repita en solo lectura para comprobar el estado.`); return 5; }
    err(`No se pudo leer el catálogo de ${datastore} ANTES de escribir. No se intentó ninguna escritura.`);
    return 4;
  }
  if (report.failure === 'WRITE_REJECTED') err(`El almacén ${datastore} rechazó la escritura. La relectura posterior figura en la evidencia.`);
  if (report.failure === 'VERIFICATION_FAILED') err(`La escritura en ${datastore} se aceptó, pero la comprobación posterior no coincide con lo esperado. Revise la evidencia.`);
  const text = JSON.stringify(report, null, 2);
  if (value('--evidence')) fs.writeFileSync(value('--evidence'), text + '\n');
  out(text);
  return exitCodeOf(report);
}

/** Almacén real de la aplicación, con la misma carga de configuración que el API (compilado en dist). */
async function loadApplicationStore(datastore) {
  const dist = (p) => import(new URL(`../projects/rest-api/options_api/dist/${p}`, import.meta.url).href);
  const [{ loadEnvironment }, { parseConfiguration, getRuntimeSettings }, { DualDatabaseManager }] =
    await Promise.all([dist('config/envLoader.js'), dist('config/configuration.js'), dist('persistence/dualDatabaseManager.js')]);
  const environment = loadEnvironment();
  // La aplicación usa una base por defecto si falta MONGODB_DATABASE; este procedimiento exige el nombre explícito.
  if (datastore === 'MONGODB' && !environment.MONGODB_DATABASE) throw Object.assign(new Error('MONGODB_DATABASE_MISSING'), { reason: 'MONGODB_DATABASE_MISSING' });
  DualDatabaseManager.configure(getRuntimeSettings(parseConfiguration(environment)));
  return DualDatabaseManager.getInstance();
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  process.exit(await runCli(process.argv.slice(2), process.env));
}
