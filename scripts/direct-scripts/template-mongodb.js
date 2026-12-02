// ============================================================================
// SIXSEVEN @@VERSION@@ - preparacion directa de MongoDB (Atlas u otro MongoDB compatible), para mongosh
// Archivo GENERADO desde database/ (colecciones, indices, semillas y manifiesto del instalador). No se edita a mano:
// se regenera con `node scripts/direct-scripts/generate.mjs --write` y se comprueba con `--check`.
//
// SOLO para una base NUEVA y VACIA. Si la base ya contiene colecciones, una instalacion previa u objetos ajenos,
// el script se detiene con un error ANTES de escribir. No borra, no sobrescribe y no repara.
// No contiene credenciales ni datos operativos. No crea usuarios ni roles.
//
// ANTES DE EJECUTAR
//   0. Compruebe la suma SHA-256 del archivo ORIGINAL descargado (SHA256SUMS.txt) y luego trabaje sobre una COPIA: edite solo la copia.
//   1. Elija el nombre de su base nueva (ejemplo: mi_base_sixseven) y escribalo en DATABASE_NAME (en la copia).
//   2. Escriba en CONFIRMACION exactamente:  CONFIRMO_INSTALAR_SIXSEVEN_@@VERSION@@_EN_<nombre de la base>
//   3. Conectese al cluster con una cuenta con permisos de dbAdmin y readWrite SOLO sobre esa base y ejecute:
//        mongosh "<cadena de conexion de su cluster>" --file sixseven-mongodb.js
//      (la cadena la define usted; no la escriba en este archivo ni la comparta).
//
// El registro es compatible con el instalador (coleccion @@REGISTRY@@): la fase COMPLETE se escribe solo despues de
// comprobar estructura y semillas. Si el script se interrumpe, queda una instalacion PARCIAL que el instalador reconoce
// (npm run db:resume); nunca se declara COMPLETE antes de tiempo. Si el proceso muere sin poder liberar el bloqueo, el instalador lo rechaza
// (LOCK_ACTIVE) mientras haya actividad en los ultimos 60 s; el script la renueva en cada paso. Despues puede liberarse con resume --release-stale-lock.
// Huellas: manifiesto @@MANIFEST_SHA@@
//          esquema    @@SCHEMA_SHA@@
//          semillas   @@SEEDS_SHA@@
// ============================================================================

const DATABASE_NAME = 'CAMBIE_POR_EL_NOMBRE_DE_SU_BASE';
const CONFIRMACION = 'CAMBIE_ESTE_TEXTO';

(function sixsevenInstall() {
  const P = @@PACKAGE@@;

  // ---- Destino y confirmacion explicita (antes de cualquier lectura o escritura) ----
  if (typeof DATABASE_NAME !== 'string' || DATABASE_NAME.startsWith('CAMBIE_POR_') || !/^[A-Za-z0-9_-]{1,38}$/.test(DATABASE_NAME)) {
    throw new Error('Defina DATABASE_NAME con el nombre explicito de la base nueva (letras, numeros, guion y guion bajo). No se modifico nada.');
  }
  if (['admin', 'local', 'config'].includes(DATABASE_NAME)) throw new Error('DATABASE_NAME no puede ser una base interna del servidor. No se modifico nada.');
  const esperado = 'CONFIRMO_INSTALAR_SIXSEVEN_' + P.version + '_EN_' + DATABASE_NAME;
  if (CONFIRMACION !== esperado) throw new Error('Confirmacion incorrecta. Escriba exactamente: ' + esperado + '. No se modifico nada.');

  const d = db.getSiblingDB(DATABASE_NAME);
  const reg = P.registry;
  const stable = (v) => JSON.stringify(v, (_k, x) => (x && typeof x === 'object' && !Array.isArray(x) ? Object.fromEntries(Object.entries(x).sort(([a], [b]) => (a < b ? -1 : 1))) : x));
  const indexSpec = (i) => stable({ key: Object.entries(i.key), unique: i.unique === true, partial: i.partialFilterExpression ?? null });
  const describe = (list) => list.slice(0, 8).join(', ') + (list.length > 8 ? ', ...' : '');

  // ---- Deteccion de solo lectura: solo se escribe en una base vacia ----
  const names = d.getCollectionNames();
  const appNames = P.collections.map((c) => c.name);
  const present = names.filter((n) => n !== reg.collection && !n.startsWith('system.'));
  if (names.includes(reg.collection)) {
    const versions = d.getCollection(reg.collection).find({ _id: { $ne: reg.lockId } }).toArray().map((v) => v._id + ' (fase ' + v.phase + ')');
    throw new Error('El destino ya tiene un registro de instalacion (' + (versions.length ? describe(versions) : 'sin version registrada: una ejecucion anterior se interrumpio al inicio') + '). Este script es solo para bases nuevas y no repara ni reinstala; use npm run db:verify, db:status o db:resume. No se modifico nada.');
  }
  if (present.length > 0) {
    throw new Error('Destino incompatible: la base ' + DATABASE_NAME + ' contiene colecciones (' + describe(present) + '). Use una base nueva y vacia. No se modifico nada.');
  }

  // ---- Instalacion por pasos, con el mismo registro y bloqueo que el instalador ----
  const runId = 'directo-' + new Date().toISOString();
  const regCol = () => d.getCollection(reg.collection);
  d.createCollection(reg.collection, { validator: reg.validator });
  regCol().insertOne({ _id: reg.lockId, runId, startedAt: new Date(), heartbeatAt: new Date() });
  try {
    regCol().insertOne({ _id: P.version, manifestSha256: P.hashes.manifestSha256, schemaSha256: P.hashes.schemaSha256, seedsSha256: P.hashes.seedsSha256, phase: 'IN_PROGRESS', completedSteps: ['registry'], updatedAt: new Date() });
    // El bloqueo renueva heartbeatAt en cada paso (igual criterio que el instalador): una ejecucion en curso no parece abandonada.
    const beat = () => regCol().updateOne({ _id: reg.lockId, runId }, { $set: { heartbeatAt: new Date() } });
    const done = (step) => { regCol().updateOne({ _id: P.version }, { $addToSet: { completedSteps: step }, $set: { updatedAt: new Date() } }); beat(); };
    for (const c of P.collections) {
      d.createCollection(c.name);
      done('collection:' + c.name);
      for (const i of c.indexes) {
        const { key, name, ...opts } = i;
        d.getCollection(c.name).createIndex(key, { name, ...opts });
        done('index:' + c.name + ':' + name);
      }
    }
    for (const p of P.seeds.providers) {
      beat();
      d.marketDataProviders.updateOne({ code: p.code }, { $setOnInsert: { code: p.code, displayName: p.displayName, enabled: p.enabled, adapterKey: p.adapterKey, capabilities: p.capabilities, revision: 1, ...(p.connectionConfig ? { connectionConfig: p.connectionConfig } : {}) } }, { upsert: true });
    }
    done('seed:providers');
    for (const x of P.seeds.defaults) {
      d.marketDataDefaults.updateOne({ capability: x.capability }, { $setOnInsert: { capability: x.capability, activeProviderCode: x.provider } }, { upsert: true });
    }
    done('seed:defaults');
    for (const c of P.catalogs) { beat(); d.catalogs.updateOne({ key: c.key }, { $setOnInsert: c }, { upsert: true }); }
    done('seed:catalogs');

    // ---- Comprobacion ANTES de declarar COMPLETE: estructura y semillas ----
    const f = [];
    const cols = d.getCollectionInfos();
    for (const c of P.collections) {
      const info = cols.find((x) => x.name === c.name);
      if (!info) { f.push(c.name + ': coleccion ausente'); continue; }
      if (info.options && info.options.validator) f.push(c.name + ': tiene un validador; las colecciones de aplicacion no lo tienen');
      const live = d.getCollection(c.name).getIndexes();
      for (const w of [{ name: '_id_', key: { _id: 1 } }, ...c.indexes]) {
        const l = live.find((i) => i.name === w.name);
        if (!l) f.push(c.name + '.' + w.name + ': indice ausente');
        else if (indexSpec(l) !== indexSpec(w)) f.push(c.name + '.' + w.name + ': indice distinto');
      }
      for (const l of live) if (![{ name: '_id_' }, ...c.indexes].some((w) => w.name === l.name)) f.push(c.name + '.' + l.name + ': indice adicional');
    }
    const rInfo = cols.find((x) => x.name === reg.collection);
    if (!rInfo || stable(rInfo.options && rInfo.options.validator) !== stable(reg.validator)) f.push(reg.collection + ': el validador del registro difiere');
    for (const c of cols) if (!appNames.includes(c.name) && c.name !== reg.collection && !c.name.startsWith('system.')) f.push(c.name + ': coleccion no prevista');
    const provs = d.marketDataProviders.find({}).toArray();
    for (const p of P.seeds.providers) if (!provs.some((x) => x.code === p.code)) f.push('proveedor ausente: ' + p.code);
    if (provs.length !== P.seeds.providers.length) f.push('proveedores: cantidad distinta de la semilla');
    const defs = d.marketDataDefaults.find({}).toArray();
    for (const x of P.seeds.defaults) { const l = defs.find((y) => y.capability === x.capability); if (!l || l.activeProviderCode !== x.provider) f.push('preferencia ausente o distinta: ' + x.capability); }
    if (defs.length !== P.seeds.defaults.length) f.push('preferencias: cantidad distinta de la semilla');
    const cats = d.catalogs.find({}).toArray();
    for (const c of P.catalogs) {
      const l = cats.find((x) => x.key === c.key);
      if (!l) { f.push('catalogo ausente: ' + c.key); continue; }
      const codes = new Set((l.values || []).map((v) => v.code));
      for (const v of c.values) if (!codes.has(v.code)) f.push(c.key + '/' + v.code + ': nodo ausente');
      if ((l.values || []).length !== c.values.length) f.push(c.key + ': cantidad de valores distinta de la semilla');
    }
    if (cats.length !== P.catalogs.length) f.push('catalogos: cantidad distinta de la semilla');
    for (const n of ['users', 'syncOperations', 'brokerCredentials', 'brokerVerifications', 'orderIntents']) if (d.getCollection(n).countDocuments({}) !== 0) f.push(n + ': contiene datos operativos');
    if (f.length) throw new Error('La comprobacion previa a COMPLETE fallo; la instalacion queda PARCIAL y no se declara COMPLETE: ' + describe(f));

    regCol().updateOne({ _id: P.version }, { $set: { phase: 'COMPLETE', updatedAt: new Date() } });
    print('SIXSEVEN ' + P.version + ': instalacion COMPLETE en la base ' + DATABASE_NAME + ' (' + P.collections.length + ' colecciones de aplicacion).');
  } finally {
    regCol().deleteOne({ _id: reg.lockId, runId });
  }
})();
