// Instalador MongoDB Atlas: colecciones, indices y semillas por pasos deterministas, con exclusion por unicidad de _id y recuperacion explicita.
import { randomUUID } from 'node:crypto';
import { MongoClient } from 'mongodb';
import { InstallError, SANDBOX_MARKER, assertDisposable, redact } from './target.mjs';
import { planFingerprint, summarize, validateCatalogs } from './manifest.mjs';

const HISTORIC_REGISTRY = 'sixseven_installation_registry';
const NAMESPACE_EXISTS = 48;
const DUPLICATE_KEY = 11000;
const REQUIRED_ACTIONS = ['find', 'insert', 'update', 'remove'];
const HEARTBEAT_MS = 5000; // el proceso en ejecucion renueva su bloqueo
const LOCK_STALE_MS = 60000; // sin actividad durante este tiempo el bloqueo puede liberarse EXPLICITAMENTE; no demuestra que la ejecucion termino
const ADMIN_ACTIONS = new Set(['createUser', 'dropUser', 'grantRole', 'revokeRole', 'createRole', 'dropRole', 'dropDatabase']);

export const stepsOf = (pkg) => ['registry', ...pkg.mongo.collections.flatMap((c) => [`collection:${c.name}`, ...c.indexes.map((i) => `index:${c.name}:${i.name}`)]), 'seed:providers', 'seed:defaults', 'seed:catalogs'];
const stable = (v) => JSON.stringify(v, (_k, x) => (x && typeof x === 'object' && !Array.isArray(x) ? Object.fromEntries(Object.entries(x).sort(([a], [b]) => (a < b ? -1 : 1))) : x));
const indexSpec = (i) => stable({ key: Object.entries(i.key), unique: i.unique === true, partial: i.partialFilterExpression ?? null });

export async function openMongo(target, secrets = []) {
  const client = new MongoClient(target.connection.uri, { serverSelectionTimeoutMS: 5000, connectTimeoutMS: 5000, appName: 'sixseven-installer' });
  try { await client.connect(); } catch (e) { await client.close().catch(() => {}); throw new InstallError('CONNECTION_FAILED', `No se pudo conectar a ${target.label}: ${redact(e.message, secrets)}`); }
  if (target.local && target.disposableName) {
    const m = await client.db(SANDBOX_MARKER.mongoDatabase).listCollections({ name: SANDBOX_MARKER.mongoCollection }).toArray();
    target.disposable = m.length === 1;
  }
  return { client, db: client.db(target.database) };
}

export async function detectMongo(db, pkg) {
  const reg = pkg.mongo.registry; const names = (await db.listCollections({}, { nameOnly: true }).toArray()).map((c) => c.name);
  const appCols = names.filter((n) => pkg.mongo.collections.some((c) => c.name === n));
  const historic = names.includes(HISTORIC_REGISTRY);
  // Solo las colecciones internas del servidor (system.*) son de la plataforma; cualquier otra coleccion hace al destino ajeno.
  const foreign = names.filter((n) => !n.startsWith('system.') && n !== reg.collection && !appCols.includes(n));
  const describe = (list) => list.slice(0, 8).join(', ') + (list.length > 8 ? ', ...' : '');
  if (!names.includes(reg.collection)) {
    if (appCols.length === 0 && !historic && foreign.length === 0) return { state: 'EMPTY', appCols };
    return { state: 'FOREIGN', appCols, historic, foreign, message: 'Destino incompatible o ajeno: contiene colecciones que no son de la plataforma ni de este instalador (' + describe([...appCols, ...foreign]) + '). No se adopta ni se escribe.' };
  }
  const docs = await db.collection(reg.collection).find({}).toArray();
  const lock = docs.find((d) => d._id === reg.lockId);
  const versions = docs.filter((d) => d._id !== reg.lockId);
  if (versions.length === 0) return appCols.length === 0 && foreign.length === 0 ? { state: 'EMPTY', appCols, lock } : { state: 'FOREIGN', appCols, foreign, lock, message: 'Hay colecciones sin version registrada (' + describe([...appCols, ...foreign]) + ').' };
  if (versions.length !== 1 || versions[0]._id !== pkg.version) return { state: 'UNKNOWN', lock, message: `Version registrada desconocida o futura (${String(versions[0]?._id).slice(0, 20)}).` };
  const v = versions[0]; const h = pkg.hashes.mongo;
  if (v.manifestSha256 !== h.manifestSha256 || v.schemaSha256 !== h.schemaSha256 || v.seedsSha256 !== h.seedsSha256) return { state: 'UNKNOWN', lock, message: 'Los checksums registrados no coinciden con el paquete (drift).' };
  if (v.phase !== 'COMPLETE' && foreign.length) return { state: 'FOREIGN', appCols, foreign, lock, message: 'Instalacion parcial con colecciones ajenas posteriores (' + describe(foreign) + '): destino incompatible, no se continua ni se escribe.' };
  return { state: v.phase === 'COMPLETE' ? 'COMPLETE' : 'PARTIAL', phase: v.phase, completedSteps: v.completedSteps ?? [], lock, appCols, registry: { version: v._id, phase: v.phase, manifestSha256: v.manifestSha256, schemaSha256: v.schemaSha256, seedsSha256: v.seedsSha256, completedSteps: (v.completedSteps ?? []).length } };
}

export async function planMongo(target, pkg, db) {
  const det = await detectMongo(db, pkg);
  const actions = det.state === 'EMPTY' ? ['crear registro y lock', 'crear 8 colecciones de aplicacion con sus indices', 'sembrar proveedores, preferencias y catalogos (solo insercion)']
    : det.state === 'PARTIAL' ? [`completar ${stepsOf(pkg).filter((s) => !det.completedSteps.includes(s)).length} paso(s) pendiente(s) (resume)`] : [];
  return { ...det, actions, fingerprint: planFingerprint(target, pkg), writable: ['EMPTY', 'PARTIAL'].includes(det.state) };
}

async function acquireLock(db, pkg, runId) {
  const reg = pkg.mongo.registry;
  try { await db.createCollection(reg.collection, { validator: reg.validator }); } catch (e) { if (e.code !== NAMESPACE_EXISTS) throw e; }
  try { await db.collection(reg.collection).insertOne({ _id: reg.lockId, runId, startedAt: new Date(), heartbeatAt: new Date() }); } catch (e) {
    if (e.code === DUPLICATE_KEY) {
      const held = await db.collection(reg.collection).findOne({ _id: reg.lockId });
      throw new InstallError('LOCKED', `Otra ejecucion posee el bloqueo de instalacion (runId ${held?.runId ?? 'desconocido'}). No se roba automaticamente; si esa ejecucion ya no existe, use resume --release-stale-lock <runId>.`);
    }
    throw e;
  }
}
const releaseLock = (db, pkg, runId) => db.collection(pkg.mongo.registry.collection).deleteOne({ _id: pkg.mongo.registry.lockId, runId }).catch(() => {});

async function ensureCollection(db, name) {
  try { await db.createCollection(name); } catch (e) { if (e.code !== NAMESPACE_EXISTS) throw e; }
  if ((await db.listCollections({ name }, { nameOnly: true }).toArray()).length !== 1) throw new InstallError('AMBIGUOUS_WRITE', `No se pudo confirmar la coleccion ${name} tras crearla; se detiene sin declarar exito.`);
}

async function ensureIndex(db, coll, spec) {
  const find = async () => (await db.collection(coll).indexes().catch(() => [])).find((i) => i.name === spec.name);
  const existing = await find();
  if (existing) {
    if (indexSpec(existing) !== indexSpec(spec)) throw new InstallError('INCOMPATIBLE_OBJECT', `${coll}.${spec.name}: el indice existente difiere del paquete; no se repara.`);
    return;
  }
  const { key, name, ...opts } = spec;
  await db.collection(coll).createIndex(key, { name, ...opts });
  const after = await find();
  if (!after || indexSpec(after) !== indexSpec(spec)) throw new InstallError('AMBIGUOUS_WRITE', `${coll}.${name}: no se pudo confirmar el indice tras crearlo; se detiene sin declarar exito.`);
}

async function seedStep(db, pkg, step) {
  const s = pkg.seeds.mongo;
  if (step === 'seed:providers') {
    for (const p of s.providers) await db.collection('marketDataProviders').updateOne({ code: p.code }, { $setOnInsert: { code: p.code, displayName: p.displayName, enabled: p.enabled, adapterKey: p.adapterKey, capabilities: p.capabilities, revision: 1, ...(p.connectionConfig ? { connectionConfig: p.connectionConfig } : {}) } }, { upsert: true });
  } else if (step === 'seed:defaults') {
    for (const d of s.defaults) await db.collection('marketDataDefaults').updateOne({ capability: d.capability }, { $setOnInsert: { capability: d.capability, activeProviderCode: d.provider } }, { upsert: true });
  } else {
    for (const c of pkg.catalogs) await db.collection('catalogs').updateOne({ key: c.key }, { $setOnInsert: c }, { upsert: true });
  }
}

/** install / resume. Sin `write` solo planifica. */
export async function installMongo(target, pkg, db, { write = false, confirm, resume = false, releaseStaleLock, hooks } = {}) {
  if (!write) return { executed: false, plan: await planMongo(target, pkg, db) };
  if (confirm !== planFingerprint(target, pkg)) throw new InstallError('CONFIRMATION_MISMATCH', 'La confirmacion no corresponde al destino y paquete del plan (--confirm-target).');
  if (target.local) assertDisposable(target, 'La escritura');
  const reg = pkg.mongo.registry; const regCol = () => db.collection(reg.collection);
  if (releaseStaleLock && !resume) throw new InstallError('RESUME_REQUIRED', '--release-stale-lock solo se admite con resume.');
  // Comprobacion previa de SOLO LECTURA: un destino incompatible, desconocido o ya completo no recibe ninguna escritura (ni siquiera el bloqueo).
  const pre = await detectMongo(db, pkg);
  if (pre.state === 'FOREIGN' || pre.state === 'UNKNOWN') throw new InstallError('INCOMPATIBLE_TARGET', pre.message);
  if (pre.state === 'COMPLETE') return { executed: false, noop: true, state: 'COMPLETE' };
  if (pre.state === 'EMPTY' && resume) throw new InstallError('NOTHING_TO_RESUME', 'No hay instalacion previa que reanudar.');
  if (pre.state === 'PARTIAL' && !resume) throw new InstallError('RESUME_REQUIRED', 'Instalacion parcial reconocida: use resume para completar solo lo pendiente.');
  if (releaseStaleLock) {
    // Solo con el destino reconocido y parcial, y solo el bloqueo cuyo runId indica el operador; nunca automaticamente ni por tiempo.
    const held = await regCol().findOne({ _id: reg.lockId });
    if (!held || held.runId !== releaseStaleLock) throw new InstallError('LOCK_MISMATCH', 'El runId indicado no corresponde al bloqueo existente; no se libera.');
    // El runId solo IDENTIFICA el bloqueo: coincidir no prueba que la ejecucion termino. Un bloqueo con actividad reciente puede ser de una ejecucion viva.
    const last = new Date(held.heartbeatAt ?? held.startedAt ?? 0).getTime(); const idle = Date.now() - last;
    if (idle < LOCK_STALE_MS) throw new InstallError('LOCK_ACTIVE', 'El bloqueo registra actividad hace ' + Math.max(0, Math.round(idle / 1000)) + ' s y puede pertenecer a una ejecucion en curso; no se libera. Coincidir el runId no demuestra que la ejecucion termino: compruebe que el proceso ya no existe y reintente tras ' + LOCK_STALE_MS / 1000 + ' s sin actividad.');
    await regCol().deleteOne({ _id: reg.lockId, runId: releaseStaleLock });
  }
  const runId = randomUUID();
  await acquireLock(db, pkg, runId);
  const beat = setInterval(() => { regCol().updateOne({ _id: reg.lockId, runId }, { $set: { heartbeatAt: new Date() } }).catch(() => {}); }, HEARTBEAT_MS); beat.unref?.();
  try {
    const det = await detectMongo(db, pkg);
    if (det.state === 'COMPLETE') return { executed: false, noop: true, state: 'COMPLETE' };
    if (det.state === 'EMPTY' && resume) throw new InstallError('NOTHING_TO_RESUME', 'No hay instalacion previa que reanudar.');
    if (det.state === 'PARTIAL' && !resume) throw new InstallError('RESUME_REQUIRED', 'Instalacion parcial reconocida: use resume para completar solo lo pendiente.');
    if (det.state === 'FOREIGN' || det.state === 'UNKNOWN') throw new InstallError('INCOMPATIBLE_TARGET', det.message);
    const h = pkg.hashes.mongo;
    if (det.state === 'EMPTY') {
      await regCol().insertOne({ _id: pkg.version, manifestSha256: h.manifestSha256, schemaSha256: h.schemaSha256, seedsSha256: h.seedsSha256, phase: 'IN_PROGRESS', completedSteps: ['registry'], updatedAt: new Date() });
      await hooks?.('mongo:registry');
    }
    if (det.state === 'PARTIAL') await assertCompletedMongo(db, pkg, det.completedSteps); // lo ya registrado se vuelve a comprobar; sin reparar
    const completed = new Set(det.state === 'PARTIAL' ? det.completedSteps : ['registry']);
    const ran = [];
    for (const step of stepsOf(pkg)) {
      if (completed.has(step)) continue;
      await hooks?.(`mongo:before:${step}`);
      if (step.startsWith('collection:')) await ensureCollection(db, step.slice(11));
      else if (step.startsWith('index:')) { const [, c, n] = step.split(':'); await ensureIndex(db, c, pkg.mongo.collections.find((x) => x.name === c).indexes.find((i) => i.name === n)); }
      else await seedStep(db, pkg, step);
      await hooks?.(`mongo:after:${step}`);
      await regCol().updateOne({ _id: pkg.version }, { $addToSet: { completedSteps: step }, $set: { updatedAt: new Date() } });
      ran.push(step);
    }
    const final = await structureReport(db, pkg);
    if (final.findings.length) throw new InstallError('INCOMPATIBLE_OBJECT', 'Antes de declarar COMPLETE: la estructura no coincide con el paquete; se detiene sin reparar (' + final.findings.slice(0, 4).join('; ') + ').', { findings: final.findings });
    // Las semillas requeridas deben estar presentes; lo que falte NO se restaura (podria ser una decision del operador): se detiene sin declarar COMPLETE.
    const sd = await seedsReport(db, pkg);
    if (sd.findings.length) throw new InstallError('SEEDS_MISSING', 'Antes de declarar COMPLETE faltan semillas requeridas (' + sd.findings.slice(0, 4).join('; ') + '); no se restauran automaticamente ni se declara COMPLETE.', { findings: sd.findings });
    await regCol().updateOne({ _id: pkg.version }, { $set: { phase: 'COMPLETE', updatedAt: new Date() } });
    return { executed: true, steps: ran };
  } finally { clearInterval(beat); await releaseLock(db, pkg, runId); }
}

/** Vuelve a comprobar los objetos de los pasos registrados como completados: existen y coinciden con el paquete. No repara. */
async function assertCompletedMongo(db, pkg, completedSteps) {
  const problems = [];
  const names = (await db.listCollections({}, { nameOnly: true }).toArray()).map((c) => c.name);
  for (const step of completedSteps) {
    if (step.startsWith('collection:')) { const c = step.slice(11); if (!names.includes(c)) problems.push(c + ': coleccion registrada como completada ausente'); }
    else if (step.startsWith('index:')) {
      const [, c, n] = step.split(':'); const spec = pkg.mongo.collections.find((x) => x.name === c)?.indexes.find((i) => i.name === n);
      if (!names.includes(c)) { problems.push(c + '.' + n + ': coleccion ausente'); continue; }
      const live = (await db.collection(c).indexes()).find((i) => i.name === n);
      if (!live) problems.push(c + '.' + n + ': indice registrado como completado ausente');
      else if (indexSpec(live) !== indexSpec(spec)) problems.push(c + '.' + n + ': indice distinto del paquete');
    }
  }
  const done = new Set(completedSteps.filter((s) => s.startsWith('collection:')).map((s) => s.slice(11)));
  for (const f of (await structureReport(db, pkg)).findings) if ([...done].some((c) => f.startsWith(c + ':') || f.startsWith(c + '.')) && !f.includes('ausente') && !problems.includes(f)) problems.push(f);
  const reg = (await db.listCollections({ name: pkg.mongo.registry.collection }).toArray())[0];
  if (!reg || stable(reg.options?.validator) !== stable(pkg.mongo.registry.validator)) problems.push(pkg.mongo.registry.collection + ': el validador del registro difiere');
  if (problems.length) throw new InstallError('INCOMPATIBLE_OBJECT', 'Objetos ya registrados como completados no coinciden con el paquete; se detiene sin reparar ni declarar COMPLETE (' + [...new Set(problems)].slice(0, 4).join('; ') + ').', { findings: problems });
}

async function seedsReport(db, pkg) {
  const findings = []; const operator = [];
  const cats = await db.collection('catalogs').find({}).toArray();
  try { validateCatalogs(cats.map((c) => ({ id: c.id, key: c.key, sequence: c.sequence, values: c.values ?? [] }))); } catch (e) { findings.push(`catalogos: ${e.message}`); }
  for (const c of pkg.catalogs) {
    const live = cats.find((x) => x.key === c.key);
    if (!live) { findings.push(`catalogo ausente: ${c.key}`); continue; }
    const codes = new Set((live.values ?? []).map((v) => v.code));
    for (const v of c.values) if (!codes.has(v.code)) findings.push(`${c.key}/${v.code}: nodo ausente (no se resiembra)`);
  }
  const provs = await db.collection('marketDataProviders').find({}).toArray();
  for (const p of pkg.seeds.mongo.providers) {
    const l = provs.find((x) => x.code === p.code);
    if (!l) { findings.push(`proveedor ausente: ${p.code} (no se resiembra)`); continue; }
    if (l.enabled !== p.enabled || l.displayName !== p.displayName || stable(l.capabilities) !== stable(p.capabilities)) operator.push(`proveedor ${p.code} difiere de la semilla inicial (cambio legitimo del operador)`);
  }
  const defs = await db.collection('marketDataDefaults').find({}).toArray();
  for (const d of pkg.seeds.mongo.defaults) {
    const l = defs.find((x) => x.capability === d.capability);
    if (!l) findings.push(`preferencia ausente: ${d.capability} (no se resiembra)`);
    else if (l.activeProviderCode !== d.provider) operator.push(`preferencia ${d.capability} difiere de la semilla inicial (cambio legitimo del operador)`);
  }
  for (const d of defs) if (!provs.some((p) => p.code === d.activeProviderCode)) findings.push(`preferencia ${d.capability} referencia un proveedor inexistente (${d.activeProviderCode})`);
  return { findings, operator };
}

async function structureReport(db, pkg) {
  const f = []; const info = [];
  const cols = await db.listCollections({}).toArray();
  for (const c of pkg.mongo.collections) {
    if (!cols.some((x) => x.name === c.name)) { f.push(`${c.name}: coleccion ausente`); continue; }
    const live = await db.collection(c.name).indexes();
    const want = [{ name: '_id_', key: { _id: 1 } }, ...c.indexes];
    for (const w of want) {
      const l = live.find((i) => i.name === w.name);
      if (!l) f.push(`${c.name}.${w.name}: indice ausente`);
      else if (indexSpec(l) !== indexSpec(w)) f.push(`${c.name}.${w.name}: indice distinto (clave, orden, unique o filtro parcial)`);
    }
    for (const l of live) if (!want.some((w) => w.name === l.name)) f.push(`${c.name}.${l.name}: indice adicional`);
    const validator = c.name && cols.find((x) => x.name === c.name)?.options?.validator;
    if (validator) f.push(`${c.name}: tiene un validador; las colecciones de aplicacion no lo tienen`);
  }
  const reg = cols.find((x) => x.name === pkg.mongo.registry.collection);
  if (!reg) f.push(`${pkg.mongo.registry.collection}: registro ausente`);
  else if (stable(reg.options?.validator) !== stable(pkg.mongo.registry.validator)) f.push(`${pkg.mongo.registry.collection}: el validador del registro difiere`);
  for (const c of cols) if (![...pkg.mongo.collections.map((x) => x.name), pkg.mongo.registry.collection].includes(c.name) && !c.name.startsWith('system.')) info.push(`${c.name}: coleccion no prevista por el paquete (no se modifica)`);
  return { findings: f, info };
}

async function appPlane(target, appTarget, pkg, secrets) {
  const client = new MongoClient(appTarget.connection.uri, { serverSelectionTimeoutMS: 5000, connectTimeoutMS: 5000, appName: 'sixseven-installer-verify' });
  try {
    await client.connect();
    const st = await client.db('admin').command({ connectionStatus: 1, showPrivileges: true });
    const f = []; const privs = st.authInfo?.authenticatedUserPrivileges ?? [];
    if ((st.authInfo?.authenticatedUsers ?? []).length === 0) f.push('la conexion de la aplicacion no esta autenticada');
    const has = (coll, action) => privs.some((p) => p.resource?.db === target.database && (p.resource.collection === '' || p.resource.collection === coll) && p.actions.includes(action));
    for (const c of pkg.mongo.collections) for (const a of REQUIRED_ACTIONS) if (!has(c.name, a)) f.push(`${c.name}: falta ${a}`);
    for (const p of privs) {
      const r = p.resource ?? {};
      if (r.cluster === true || r.anyResource === true) f.push('la cuenta tiene privilegios de cluster o sobre cualquier recurso (no limitada a la base)');
      else if (r.db !== target.database) f.push(`la cuenta tiene privilegios fuera de la base de la aplicacion (${r.db === '' ? 'cualquier base' : 'otra base'})`);
      else for (const a of p.actions) if (ADMIN_ACTIONS.has(a)) f.push(`la cuenta puede ejecutar ${a} (administracion de usuarios o base)`);
    }
    return { status: f.length ? 'FAIL' : 'PASS', findings: [...new Set(f)] };
  } catch (e) { return { status: 'FAIL', findings: [`comprobacion fallida: ${redact(e.message, secrets)}`] }; } finally { await client.close().catch(() => {}); }
}

export async function verifyMongo(target, pkg, db, { appTarget, secrets = [] } = {}) {
  const det = await detectMongo(db, pkg);
  const report = { store: 'mongo', target: target.label, state: det.state, message: det.message, registry: det.registry };
  if (!['COMPLETE', 'PARTIAL'].includes(det.state)) { const r = { ...report, structure: { status: 'NO_VERIFICADO', findings: [] }, seeds: { status: 'NO_VERIFICADO', findings: [], operatorChanges: [] }, planes: {} }; return { ...r, ...summarize(r) }; }
  const structure = await structureReport(db, pkg);
  const seeds = await seedsReport(db, pkg);
  const planes = { cuenta_aplicacion: appTarget ? await appPlane(target, appTarget, pkg, secrets) : { status: 'NO_VERIFICADO', findings: ['falta --app-uri-env: no se infiere de la cuenta administrativa'] } };
  const r = { ...report, structure: { status: structure.findings.length ? 'FAIL' : 'PASS', findings: structure.findings, info: structure.info }, seeds: { status: seeds.findings.length ? 'FAIL' : 'PASS', findings: seeds.findings, operatorChanges: seeds.operator }, planes };
  return { ...r, ...summarize(r) };
}
