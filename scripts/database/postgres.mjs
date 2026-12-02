// Instalador PostgreSQL (Supabase): plan, instalacion por fases con lock y transaccion, recuperacion y verificacion de solo lectura.
import pg from 'pg';
import { InstallError, SANDBOX_MARKER, assertDisposable, redact } from './target.mjs';
import { planFingerprint, summarize, validateCatalogs } from './manifest.mjs';

export const APP_TABLES = ['catalog_values', 'catalogs', 'f2a_broker_account_verifications', 'f2a_broker_accounts', 'f2a_broker_credentials', 'f2a_market_data_defaults', 'f2a_market_data_providers', 'f2a_order_intents', 'f2a_sync_operations', 'f2a_users'];
const HISTORIC_REGISTRY = 'sixseven_installation_registry';
const LOCK_KEY = "hashtext('sixseven-database-installer')";
const REG = 'sixseven_installation.schema_migrations';
const CRUD = ['SELECT', 'INSERT', 'UPDATE', 'DELETE'];
const ROLES_NO_ACCESS = ['anon', 'authenticated'];
// Esquemas que administra la plataforma (Supabase); no son objetos ajenos. Cualquier otro objeto de usuario hace la base incompatible.
const MANAGED_SCHEMAS = ['information_schema', 'auth', 'storage', 'realtime', 'extensions', 'graphql', 'graphql_public', 'vault', 'pgsodium', 'pgsodium_masks', 'supabase_functions', 'supabase_migrations', 'net', 'cron', 'pgbouncer', '_realtime', '_analytics', 'pgtle', 'supabase_vault'];

/** Objetos de usuario (no de la plataforma ni de extensiones) en cualquier esquema; solo nombres, nunca datos. */
async function foreignObjectsPg(client) {
  const rows = (await client.query(`
    SELECT n.nspname AS schema, c.relname AS name FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace
      WHERE n.nspname NOT LIKE 'pg\\_%' AND n.nspname <> ALL ($1) AND c.relkind IN ('r','p','v','m','S','f')
        AND NOT EXISTS (SELECT 1 FROM pg_depend d WHERE d.classid = 'pg_class'::regclass AND d.objid = c.oid AND d.deptype IN ('e','a'))
    UNION ALL SELECT n.nspname, p.proname FROM pg_proc p JOIN pg_namespace n ON n.oid = p.pronamespace
      WHERE n.nspname NOT LIKE 'pg\\_%' AND n.nspname <> ALL ($1) AND NOT EXISTS (SELECT 1 FROM pg_depend d WHERE d.classid = 'pg_proc'::regclass AND d.objid = p.oid AND d.deptype = 'e')
    UNION ALL SELECT n.nspname, t.typname FROM pg_type t JOIN pg_namespace n ON n.oid = t.typnamespace
      WHERE t.typtype IN ('e','d') AND n.nspname NOT LIKE 'pg\\_%' AND n.nspname <> ALL ($1) AND NOT EXISTS (SELECT 1 FROM pg_depend d WHERE d.classid = 'pg_type'::regclass AND d.objid = t.oid AND d.deptype = 'e')
    ORDER BY 1, 2 LIMIT 25`, [MANAGED_SCHEMAS])).rows;
  return rows.map((r) => r.schema + '.' + r.name);
}

export async function openPg(target, secrets = []) {
  const client = new pg.Client({ ...target.connection, connectionTimeoutMillis: 5000, application_name: 'sixseven-installer' });
  try { await client.connect(); } catch (e) { throw new InstallError('CONNECTION_FAILED', `No se pudo conectar a ${target.label}: ${redact(e.message, secrets)}`); }
  if (target.local && target.disposableName) {
    const r = await client.query('SELECT 1 FROM pg_database WHERE datname = $1', [SANDBOX_MARKER.postgresDatabase]);
    target.disposable = r.rowCount === 1;
  }
  return client;
}

/** Estado del destino SIN modificarlo. */
export async function detectPg(client, pkg) {
  const reg = (await client.query("SELECT to_regclass('sixseven_installation.schema_migrations') AS r")).rows[0].r;
  const tables = (await client.query("SELECT relname FROM pg_class WHERE relnamespace = 'public'::regnamespace AND relkind IN ('r','p')")).rows.map((r) => r.relname);
  const appObjects = tables.filter((t) => APP_TABLES.includes(t));
  const historic = tables.includes(HISTORIC_REGISTRY);
  if (!reg) {
    const foreign = await foreignObjectsPg(client);
    const orphanSchema = (await client.query("SELECT 1 FROM pg_namespace WHERE nspname = 'sixseven_installation'")).rowCount === 1;
    if (appObjects.length === 0 && !historic && foreign.length === 0 && !orphanSchema) return { state: 'EMPTY', appObjects };
    const names = [...foreign, ...(orphanSchema ? ['sixseven_installation (esquema sin registro)'] : [])];
    return { state: 'FOREIGN', appObjects, historic, foreign: names, message: 'Destino incompatible o ajeno: contiene objetos que no son de la plataforma ni de este instalador (' + names.slice(0, 8).join(', ') + (names.length > 8 ? ', ...' : '') + '). No se adopta ni se escribe.' };
  }
  const rows = (await client.query(`SELECT version, manifest_sha256, schema_sha256, seeds_sha256, phase FROM ${REG}`)).rows;
  if (rows.length !== 1) return { state: 'UNKNOWN', message: 'El registro del instalador no contiene exactamente una version.' };
  const row = rows[0]; const h = pkg.hashes.postgres;
  if (row.version !== pkg.version) return { state: 'UNKNOWN', message: `Version registrada desconocida o futura (${String(row.version).slice(0, 20)}).` };
  if (row.manifest_sha256 !== h.manifestSha256 || row.schema_sha256 !== h.schemaSha256 || row.seeds_sha256 !== h.seedsSha256) return { state: 'UNKNOWN', message: 'Los checksums registrados no coinciden con el paquete (drift).' };
  return { state: row.phase === 'COMPLETE' ? 'COMPLETE' : 'PARTIAL', phase: row.phase, appObjects, registry: { version: row.version, phase: row.phase, manifestSha256: row.manifest_sha256, schemaSha256: row.schema_sha256, seedsSha256: row.seeds_sha256 } };
}

export async function planPg(target, pkg, client) {
  const det = await detectPg(client, pkg);
  const actions = det.state === 'EMPTY' ? ['crear esquema sixseven_installation y registro', 'aplicar database/postgres/001_initial.sql', 'sembrar proveedores, preferencias y catalogos (solo insercion)']
    : det.state === 'PARTIAL' ? ['sembrar lo pendiente (resume)'] : [];
  return { ...det, actions, fingerprint: planFingerprint(target, pkg), writable: ['EMPTY', 'PARTIAL'].includes(det.state) };
}

async function seed(client, pkg, hooks) {
  const s = pkg.seeds.postgres;
  for (const p of s.providers) {
    await client.query('INSERT INTO public.f2a_market_data_providers (id, code, display_name, enabled, adapter_key, capabilities, revision, connection_config) VALUES ($1,$2,$3,$4,$5,$6::jsonb,1,$7::jsonb) ON CONFLICT (code) DO NOTHING',
      [p.id, p.code, p.displayName, p.enabled, p.adapterKey, JSON.stringify(p.capabilities), JSON.stringify(p.connectionConfig ?? {})]);
  }
  await hooks?.('pg:seeds:providers');
  for (const d of s.defaults) {
    await client.query('INSERT INTO public.f2a_market_data_defaults (capability, provider_id, revision) SELECT $1, id, 1 FROM public.f2a_market_data_providers WHERE code = $2 ON CONFLICT (capability) DO NOTHING', [d.capability, d.provider]);
  }
  await hooks?.('pg:seeds:defaults');
  for (const c of pkg.catalogs) {
    await client.query('INSERT INTO public.catalogs (id, sequence, active, description, image_url, key, label, collection, section, route, created_at, updated_at) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12) ON CONFLICT (key) DO NOTHING',
      [c.id, c.sequence, c.active, c.description, c.imageUrl, c.key, c.label, c.collection, c.section, c.route, c.createdAt, c.updatedAt]);
    for (const v of c.values) {
      await client.query('INSERT INTO public.catalog_values (id, sequence, active, description, image_url, catalog_id, parent_id, code, value, alias) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10) ON CONFLICT (catalog_id, code) DO NOTHING',
        [v.id, v.sequence, v.active, v.description, v.imageUrl, c.id, v.parentId, v.code, v.value, v.alias]);
    }
  }
  await hooks?.('pg:seeds:catalogs');
}

/**
 * install / resume. Sin `write` solo planifica. Con `write` exige confirmacion de la huella y, en destinos locales, sandbox marcado.
 * El lock asesor se toma ANTES de crear esquema o registro y el estado se evalua dentro del lock.
 */
export async function installPg(target, pkg, client, { write = false, confirm, resume = false, hooks } = {}) {
  if (!write) return { executed: false, plan: await planPg(target, pkg, client) };
  const fingerprint = planFingerprint(target, pkg);
  if (confirm !== fingerprint) throw new InstallError('CONFIRMATION_MISMATCH', 'La confirmacion no corresponde al destino y paquete del plan (--confirm-target).');
  if (target.local) assertDisposable(target, 'La escritura');
  await client.query(`SELECT pg_advisory_lock(${LOCK_KEY})`);
  try {
    const det = await detectPg(client, pkg);
    if (det.state === 'COMPLETE') return { executed: false, noop: true, state: 'COMPLETE' };
    if (det.state === 'EMPTY' && resume) throw new InstallError('NOTHING_TO_RESUME', 'No hay instalacion previa que reanudar.');
    if (det.state === 'PARTIAL' && !resume) throw new InstallError('RESUME_REQUIRED', 'Instalacion parcial reconocida: use resume para completar solo lo pendiente.');
    if (det.state === 'FOREIGN' || det.state === 'UNKNOWN') throw new InstallError('INCOMPATIBLE_TARGET', det.message);
    const h = pkg.hashes.postgres;
    const done = [];
    if (det.state === 'EMPTY') {
      await client.query('BEGIN');
      try {
        await client.query('CREATE SCHEMA sixseven_installation');
        await client.query(`CREATE TABLE ${REG} (version text PRIMARY KEY, manifest_sha256 char(64) NOT NULL, schema_sha256 char(64) NOT NULL, seeds_sha256 char(64) NOT NULL, phase text NOT NULL CHECK (phase IN ('SCHEMA','COMPLETE')), applied_at timestamptz NOT NULL DEFAULT now())`);
        await client.query('REVOKE ALL ON SCHEMA sixseven_installation FROM PUBLIC');
        await hooks?.('pg:schema:before-ddl');
        await client.query(pkg.sql);
        await hooks?.('pg:schema:after-ddl');
        await client.query(`INSERT INTO ${REG} (version, manifest_sha256, schema_sha256, seeds_sha256, phase) VALUES ($1,$2,$3,$4,'SCHEMA')`, [pkg.version, h.manifestSha256, h.schemaSha256, h.seedsSha256]);
        await client.query('COMMIT');
      } catch (e) { await client.query('ROLLBACK').catch(() => {}); throw e; }
      done.push('schema');
    }
    await client.query('BEGIN');
    try {
      // La estructura y los permisos ya instalados se comprueban de nuevo antes de continuar y antes de declarar COMPLETE; sin reparar.
      await assertInstalledPg(client, pkg, 'Antes de sembrar');
      await seed(client, pkg, hooks);
      await assertInstalledPg(client, pkg, 'Antes de declarar COMPLETE');
      await client.query(`UPDATE ${REG} SET phase = 'COMPLETE' WHERE version = $1`, [pkg.version]);
      await client.query('COMMIT');
    } catch (e) { await client.query('ROLLBACK').catch(() => {}); throw e; }
    done.push('seeds');
    return { executed: true, phases: done };
  } finally {
    await client.query(`SELECT pg_advisory_unlock(${LOCK_KEY})`).catch(() => {});
  }
}

async function assertInstalledPg(client, pkg, when) {
  const findings = [...compareStructure(await introspectPg(client), pkg.structure.tables), ...(await adminSecurity(client))];
  if (findings.length) throw new InstallError('INCOMPATIBLE_OBJECT', when + ': la estructura o los permisos instalados no coinciden con el paquete; se detiene sin reparar ni declarar COMPLETE (' + findings.slice(0, 4).join('; ') + (findings.length > 4 ? '; ...' : '') + ').', { findings });
}

/** Firma estructural del esquema public, en el mismo formato que database/postgres/structure.json. */
export async function introspectPg(client) {
  const out = {};
  const q = async (sql, params) => (await client.query(sql, params)).rows;
  for (const t of APP_TABLES) {
    const cols = await q(`SELECT a.attname, format_type(a.atttypid, a.atttypmod) AS type, a.attnotnull, pg_get_expr(d.adbin, d.adrelid) AS def FROM pg_attribute a LEFT JOIN pg_attrdef d ON d.adrelid = a.attrelid AND d.adnum = a.attnum WHERE a.attrelid = to_regclass($1) AND a.attnum > 0 AND NOT a.attisdropped ORDER BY a.attnum`, [`public.${t}`]);
    if (cols.length === 0) continue;
    const cons = await q('SELECT conname, pg_get_constraintdef(oid) AS def FROM pg_constraint WHERE conrelid = to_regclass($1) ORDER BY conname', [`public.${t}`]);
    const idx = await q("SELECT indexname, indexdef FROM pg_indexes WHERE schemaname = 'public' AND tablename = $1 ORDER BY indexname", [t]);
    out[t] = {
      columns: cols.map((c) => `${c.attname} ${c.type} ${c.attnotnull ? 'NOT NULL' : 'NULL'}${c.def ? ` DEFAULT ${c.def}` : ''}`),
      constraints: cons.map((c) => `${c.conname} ${c.def}`),
      indexes: idx.map((i) => `${i.indexname} ${i.indexdef}`),
    };
  }
  return out;
}

function compareStructure(actual, expected) {
  const findings = [];
  for (const [t, exp] of Object.entries(expected)) {
    const act = actual[t];
    if (!act) { findings.push(`${t}: tabla ausente`); continue; }
    exp.columns.forEach((c, i) => { if (act.columns[i] !== c) findings.push(`${t}: columna ${i + 1} difiere (esperada «${c}», actual «${act.columns[i] ?? 'ausente'}»)`); });
    if (act.columns.length > exp.columns.length) findings.push(`${t}: columnas adicionales (${act.columns.length - exp.columns.length})`);
    for (const k of ['constraints', 'indexes']) {
      for (const e of exp[k]) if (!act[k].includes(e)) findings.push(`${t}: ${k === 'constraints' ? 'restriccion ausente o distinta' : 'indice ausente o distinto'} «${e.split(' ')[0]}»`);
      for (const a of act[k]) if (!exp[k].includes(a)) findings.push(`${t}: ${k === 'constraints' ? 'restriccion' : 'indice'} adicional «${a.split(' ')[0]}»`);
    }
  }
  for (const t of Object.keys(actual)) if (!expected[t]) findings.push(`${t}: tabla no prevista`);
  return findings;
}

async function seedsReport(client, pkg) {
  const findings = []; const operator = [];
  const rows = (await client.query('SELECT c.id AS cid, c.key, c.sequence AS cseq, v.id, v.code, v.sequence, v.parent_id FROM public.catalogs c LEFT JOIN public.catalog_values v ON v.catalog_id = c.id ORDER BY c.sequence, v.sequence')).rows;
  const byCat = new Map();
  for (const r of rows) { if (!byCat.has(r.key)) byCat.set(r.key, { id: r.cid, key: r.key, sequence: r.cseq, values: [] }); if (r.id) byCat.get(r.key).values.push({ id: r.id, code: r.code, sequence: r.sequence, parentId: r.parent_id }); }
  try { validateCatalogs([...byCat.values()]); } catch (e) { findings.push(`catalogos: ${e.message}`); }
  for (const c of pkg.catalogs) {
    const live = byCat.get(c.key);
    if (!live) { findings.push(`catalogo ausente: ${c.key}`); continue; }
    const codes = new Set(live.values.map((v) => v.code));
    for (const v of c.values) if (!codes.has(v.code)) findings.push(`${c.key}/${v.code}: nodo ausente (no se resiembra)`);
  }
  const provs = (await client.query('SELECT code, enabled, capabilities, display_name FROM public.f2a_market_data_providers')).rows;
  for (const p of pkg.seeds.postgres.providers) {
    const l = provs.find((x) => x.code === p.code);
    if (!l) { findings.push(`proveedor ausente: ${p.code} (no se resiembra)`); continue; }
    if (l.enabled !== p.enabled || l.display_name !== p.displayName || JSON.stringify(l.capabilities) !== JSON.stringify(p.capabilities)) operator.push(`proveedor ${p.code} difiere de la semilla inicial (cambio legitimo del operador)`);
  }
  const defs = (await client.query('SELECT d.capability, p.code FROM public.f2a_market_data_defaults d JOIN public.f2a_market_data_providers p ON p.id = d.provider_id')).rows;
  for (const d of pkg.seeds.postgres.defaults) {
    const l = defs.find((x) => x.capability === d.capability);
    if (!l) findings.push(`preferencia ausente: ${d.capability} (no se resiembra)`);
    else if (l.code !== d.provider) operator.push(`preferencia ${d.capability} difiere de la semilla inicial (cambio legitimo del operador)`);
  }
  return { findings, operator };
}

async function adminSecurity(client) {
  const f = [];
  const roleExists = async (r) => (await client.query('SELECT 1 FROM pg_roles WHERE rolname = $1', [r])).rowCount === 1;
  const svc = await roleExists('service_role');
  if (!svc) f.push('service_role no existe en el servidor');
  if (svc && !(await client.query("SELECT has_schema_privilege('service_role','public','USAGE') AS ok")).rows[0].ok) f.push('service_role sin USAGE en public (esquema administrado por el servicio)');
  for (const t of APP_TABLES) {
    const rel = (await client.query('SELECT relrowsecurity FROM pg_class WHERE oid = to_regclass($1)', [`public.${t}`])).rows[0];
    if (!rel) { f.push(`${t}: tabla ausente`); continue; }
    if (!rel.relrowsecurity) f.push(`${t}: RLS desactivado`);
    const pol = (await client.query("SELECT count(*)::int AS n FROM pg_policies WHERE schemaname = 'public' AND tablename = $1", [t])).rows[0].n;
    if (pol !== 0) f.push(`${t}: tiene ${pol} politica(s); el perfil observado no tiene ninguna`);
    const pub = (await client.query("SELECT count(*)::int AS n FROM pg_class c, aclexplode(coalesce(c.relacl, acldefault('r', c.relowner))) a WHERE c.oid = to_regclass($1) AND a.grantee = 0", [`public.${t}`])).rows[0].n;
    if (pub) f.push(`${t}: acceso concedido a PUBLIC`);
    for (const r of ROLES_NO_ACCESS) {
      if (!(await roleExists(r))) continue;
      for (const p of [...CRUD, 'TRUNCATE', 'REFERENCES', 'TRIGGER']) {
        if ((await client.query('SELECT has_table_privilege($1, to_regclass($2), $3) AS ok', [r, `public.${t}`, p])).rows[0].ok) { f.push(`${t}: ${r} tiene ${p}`); break; }
      }
    }
    if (svc) for (const p of CRUD) if (!(await client.query('SELECT has_table_privilege($1, to_regclass($2), $3) AS ok', ['service_role', `public.${t}`, p])).rows[0].ok) f.push(`${t}: service_role sin ${p}`);
    if (svc) for (const p of ['TRUNCATE', 'TRIGGER', 'REFERENCES']) if ((await client.query('SELECT has_table_privilege($1, to_regclass($2), $3) AS ok', ['service_role', `public.${t}`, p])).rows[0].ok) f.push(`${t}: service_role tiene ${p} (no requerido por los consumidores)`);
  }
  if ((await client.query("SELECT 1 FROM pg_namespace WHERE nspname = 'sixseven_installation'")).rowCount) {
    for (const r of ['anon', 'authenticated', 'service_role']) {
      if (!(await roleExists(r))) continue;
      if ((await client.query("SELECT has_schema_privilege($1, 'sixseven_installation', 'USAGE') AS ok", [r])).rows[0].ok) f.push(`registro del instalador accesible a ${r}`);
    }
  }
  return f;
}

async function directPlane(adminClient, appTarget, secrets) {
  const client = new pg.Client({ ...appTarget.connection, connectionTimeoutMillis: 5000, application_name: 'sixseven-installer-verify' });
  try { await client.connect(); } catch (e) { return { status: 'FAIL', findings: [`no se pudo conectar con la cuenta de la aplicacion: ${redact(e.message, secrets)}`] }; }
  const f = [];
  try {
    await client.query('BEGIN READ ONLY');
    const me = (await client.query('SELECT current_user AS u, r.rolsuper, r.rolbypassrls FROM pg_roles r WHERE r.rolname = current_user')).rows[0];
    const owns = (await client.query("SELECT bool_and(pg_has_role(current_user, c.relowner, 'USAGE')) AS ok FROM pg_class c WHERE c.oid = ANY (ARRAY[to_regclass('public.f2a_market_data_providers'), to_regclass('public.f2a_market_data_defaults')])")).rows[0].ok;
    const rlsSafe = me.rolsuper || me.rolbypassrls || owns === true;
    if (!rlsSafe) f.push('el rol de la conexion directa no es propietario ni tiene BYPASSRLS: con RLS sin politicas no veria filas');
    const need = [['f2a_market_data_providers', ['SELECT', 'UPDATE']], ['f2a_market_data_defaults', ['SELECT', 'INSERT', 'UPDATE']]];
    for (const [t, ps] of need) for (const p of ps) if (!(await client.query('SELECT has_table_privilege(current_user, to_regclass($1), $2) AS ok', [`public.${t}`, p])).rows[0].ok) f.push(`${t}: sin ${p} para la conexion directa`);
    const adminCount = (await adminClient.query('SELECT count(*)::int AS n FROM public.f2a_market_data_providers')).rows[0].n;
    if (adminCount > 0 && f.length === 0) {
      const seen = (await client.query('SELECT count(*)::int AS n FROM public.f2a_market_data_providers')).rows[0].n;
      if (seen !== adminCount) f.push(`la conexion directa ve ${seen} de ${adminCount} proveedores (RLS la deja sin filas)`);
    }
    await client.query('ROLLBACK');
    return { status: f.length ? 'FAIL' : 'PASS', findings: f, role: { name: me.u, superuser: me.rolsuper, bypassrls: me.rolbypassrls, owner: owns === true } };
  } catch (e) { return { status: 'FAIL', findings: [`comprobacion directa fallida: ${redact(e.message, secrets)}`] }; } finally { await client.end().catch(() => {}); }
}

/** Verificacion de solo lectura. Nunca repara ni escribe. */
export async function verifyPg(target, pkg, client, { appTarget, secrets = [] } = {}) {
  const det = await detectPg(client, pkg);
  const report = { store: 'postgres', target: target.label, state: det.state, message: det.message, registry: det.registry };
  if (!['COMPLETE', 'PARTIAL'].includes(det.state)) { const r = { ...report, structure: { status: 'NO_VERIFICADO', findings: [] }, seeds: { status: 'NO_VERIFICADO', findings: [], operatorChanges: [] }, planes: {} }; return { ...r, ...summarize(r) }; }
  const structure = compareStructure(await introspectPg(client), pkg.structure.tables);
  const seeds = await seedsReport(client, pkg);
  const admin = await adminSecurity(client);
  const planes = {
    administracion: { status: admin.length ? 'FAIL' : 'PASS', findings: admin },
    postgrest_service_role: { status: admin.some((x) => x.includes('service_role')) ? 'FAIL' : 'PASS', findings: admin.filter((x) => x.includes('service_role')), note: 'privilegios efectivos por catalogo; la prueba HTTP real solo se hace en sandbox' },
    conexion_directa: appTarget ? await directPlane(client, appTarget, secrets) : { status: 'NO_VERIFICADO', findings: ['falta --app-url-env: no se infiere de la cuenta administrativa'] },
  };
  const r = { ...report, structure: { status: structure.length ? 'FAIL' : 'PASS', findings: structure }, seeds: { status: seeds.findings.length ? 'FAIL' : 'PASS', findings: seeds.findings, operatorChanges: seeds.operator }, planes };
  return { ...r, ...summarize(r) };
}
