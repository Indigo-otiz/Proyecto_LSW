-- ============================================================================
-- SIXSEVEN @@VERSION@@ - preparacion directa de PostgreSQL (Supabase u otro PostgreSQL compatible)
-- Archivo GENERADO desde database/ (esquema, semillas y manifiesto del instalador). No se edita a mano:
-- se regenera con `node scripts/direct-scripts/generate.mjs --write` y se comprueba con `--check`.
--
-- SOLO para una base NUEVA y VACIA. Si el destino ya contiene objetos, una instalacion previa u objetos ajenos,
-- el script se detiene con un error y NO modifica nada. No borra, no sobrescribe y no repara.
-- No contiene credenciales ni datos operativos (usuarios, cuentas de broker, ordenes, posiciones, saldos).
-- No crea roles: el rol `service_role` debe existir (Supabase lo aporta).
--
-- ANTES DE EJECUTAR
--   0. Compruebe la suma SHA-256 del archivo ORIGINAL descargado (SHA256SUMS.txt) y luego trabaje sobre una COPIA: edite solo la copia.
--   1. IDENTIFIQUE EL PROYECTO en su panel (nombre y referencia del proyecto seleccionado). OJO: en Supabase current_database() devuelve
--      'postgres' en TODOS los proyectos; la confirmacion de abajo NO identifica el proyecto, solo la base. El proyecto es el que
--      tiene abierto el editor SQL o al que apunta la cadena de conexion de psql: compruebelo antes de ejecutar.
--   2. Ejecute  SELECT current_database();  y sustituya <BASE> en la linea de confirmacion (en la copia) por ese resultado.
--   3. Ejecute TODO el archivo de una vez (editor SQL de Supabase, o `psql -v ON_ERROR_STOP=1 -f sixseven-postgres.sql`).
--
-- Todo ocurre en UNA transaccion: si algo falla, no queda nada a medias.
-- Registro compatible con el instalador (esquema sixseven_installation); la fase COMPLETE se escribe solo despues de
-- comprobar estructura, permisos y semillas dentro de la propia transaccion.
-- Huellas: manifiesto @@MANIFEST_SHA@@
--          esquema    @@SCHEMA_SHA@@
--          semillas   @@SEEDS_SHA@@
-- ============================================================================

BEGIN;

-- Mismo bloqueo asesor que el instalador: impide que ambos escriban a la vez.
SELECT pg_advisory_xact_lock(hashtext('sixseven-database-installer'));

-- 1) Confirmacion del destino y comprobaciones previas (solo lectura).
DO $sixseven_pre$
DECLARE
  confirmacion constant text := 'CONFIRMO_INSTALAR_SIXSEVEN_@@VERSION@@_EN_<BASE>';   -- <== sustituya <BASE>
  esperado text := 'CONFIRMO_INSTALAR_SIXSEVEN_@@VERSION@@_EN_' || current_database();
  managed constant text[] := ARRAY['information_schema','auth','storage','realtime','extensions','graphql','graphql_public','vault','pgsodium','pgsodium_masks','supabase_functions','supabase_migrations','net','cron','pgbouncer','_realtime','_analytics','pgtle','supabase_vault'];
  app_tables constant text[] := ARRAY[@@APP_TABLES@@];
  reg regclass := to_regclass('sixseven_installation.schema_migrations');
  ajenos text;
  fase text;
BEGIN
  IF confirmacion <> esperado THEN
    RAISE EXCEPTION 'Confirmacion de destino incorrecta. La base actual es "%". Escriba exactamente: %. No se modifico nada.', current_database(), esperado;
  END IF;

  IF reg IS NOT NULL THEN
    EXECUTE 'SELECT string_agg(version || '' (fase '' || phase || '')'', '', '') FROM sixseven_installation.schema_migrations' INTO fase;
    RAISE EXCEPTION 'El destino ya tiene un registro de instalacion (%). Este script es solo para bases nuevas y no repara ni reinstala; use npm run db:verify o db:status. No se modifico nada.', coalesce(fase, 'vacio');
  END IF;
  IF EXISTS (SELECT 1 FROM pg_namespace WHERE nspname = 'sixseven_installation') THEN
    RAISE EXCEPTION 'Existe el esquema sixseven_installation sin registro: destino incompatible. No se modifico nada.';
  END IF;
  IF EXISTS (SELECT 1 FROM pg_class WHERE relnamespace = 'public'::regnamespace AND relkind IN ('r','p') AND (relname = ANY (app_tables) OR relname = 'sixseven_installation_registry')) THEN
    RAISE EXCEPTION 'Existen tablas de SIXSEVEN o un registro historico en public: destino incompatible (no se adopta ni se repara). No se modifico nada.';
  END IF;
  SELECT string_agg(o, ', ') INTO ajenos FROM (
    SELECT n.nspname || '.' || c.relname AS o FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace
      WHERE n.nspname NOT LIKE 'pg\_%' AND n.nspname <> ALL (managed) AND c.relkind IN ('r','p','v','m','S','f')
        AND NOT EXISTS (SELECT 1 FROM pg_depend d WHERE d.classid = 'pg_class'::regclass AND d.objid = c.oid AND d.deptype IN ('e','a'))
    UNION ALL SELECT n.nspname || '.' || p.proname FROM pg_proc p JOIN pg_namespace n ON n.oid = p.pronamespace
      WHERE n.nspname NOT LIKE 'pg\_%' AND n.nspname <> ALL (managed) AND NOT EXISTS (SELECT 1 FROM pg_depend d WHERE d.classid = 'pg_proc'::regclass AND d.objid = p.oid AND d.deptype = 'e')
    UNION ALL SELECT n.nspname || '.' || t.typname FROM pg_type t JOIN pg_namespace n ON n.oid = t.typnamespace
      WHERE t.typtype IN ('e','d') AND n.nspname NOT LIKE 'pg\_%' AND n.nspname <> ALL (managed) AND NOT EXISTS (SELECT 1 FROM pg_depend d WHERE d.classid = 'pg_type'::regclass AND d.objid = t.oid AND d.deptype = 'e')
    ORDER BY 1 LIMIT 25) x;
  IF ajenos IS NOT NULL THEN
    RAISE EXCEPTION 'Destino incompatible: contiene objetos ajenos a la plataforma (%). No se modifico nada.', left(ajenos, 300);
  END IF;
END
$sixseven_pre$;

-- 2) Registro del instalador (mismo formato que el instalador automatizado).
CREATE SCHEMA sixseven_installation;
CREATE TABLE sixseven_installation.schema_migrations (version text PRIMARY KEY, manifest_sha256 char(64) NOT NULL, schema_sha256 char(64) NOT NULL, seeds_sha256 char(64) NOT NULL, phase text NOT NULL CHECK (phase IN ('SCHEMA','COMPLETE')), applied_at timestamptz NOT NULL DEFAULT now());
REVOKE ALL ON SCHEMA sixseven_installation FROM PUBLIC;

-- 3) Esquema, restricciones, indices y permisos (database/postgres/001_initial.sql, sin cambios).
@@SQL_001@@
INSERT INTO sixseven_installation.schema_migrations (version, manifest_sha256, schema_sha256, seeds_sha256, phase)
VALUES ('@@VERSION@@', '@@MANIFEST_SHA@@', '@@SCHEMA_SHA@@', '@@SEEDS_SHA@@', 'SCHEMA');

-- 4) Semillas publicas: proveedores, preferencias iniciales y catalogos (database/seeds/).
@@SEEDS@@

-- 5) Comprobacion integral ANTES de declarar COMPLETE: estructura, permisos y semillas. Si algo no coincide, se revierte todo.
DO $sixseven_check$
DECLARE
  esperado constant jsonb := @@EXPECTED_STRUCTURE@@;
  semillas constant jsonb := @@EXPECTED_SEEDS@@;
  app_tables constant text[] := ARRAY[@@APP_TABLES@@];
  t text; r text; p text; exp jsonb; n int; pub int;
  hallazgos text[] := ARRAY[]::text[];
  a text[]; b text[];
BEGIN
  -- Estructura: columnas (en orden), restricciones e indices (como conjuntos), en el mismo formato que structure.json.
  FOR t, exp IN SELECT key, value FROM jsonb_each(esperado) LOOP
    SELECT array_agg(at.attname || ' ' || format_type(at.atttypid, at.atttypmod) || ' ' || CASE WHEN at.attnotnull THEN 'NOT NULL' ELSE 'NULL' END || coalesce(' DEFAULT ' || pg_get_expr(d.adbin, d.adrelid), '') ORDER BY at.attnum)
      INTO a FROM pg_attribute at LEFT JOIN pg_attrdef d ON d.adrelid = at.attrelid AND d.adnum = at.attnum
      WHERE at.attrelid = to_regclass('public.' || quote_ident(t)) AND at.attnum > 0 AND NOT at.attisdropped;
    SELECT array_agg(e.v ORDER BY e.ord) INTO b FROM jsonb_array_elements_text(exp->'columns') WITH ORDINALITY AS e(v, ord);
    IF a IS DISTINCT FROM b THEN hallazgos := hallazgos || (t || ': columnas distintas'); END IF;
    SELECT coalesce(array_agg(c.conname || ' ' || pg_get_constraintdef(c.oid) ORDER BY c.conname || ' ' || pg_get_constraintdef(c.oid)), ARRAY[]::text[]) INTO a FROM pg_constraint c WHERE c.conrelid = to_regclass('public.' || quote_ident(t));
    SELECT coalesce(array_agg(e.v ORDER BY e.v), ARRAY[]::text[]) INTO b FROM jsonb_array_elements_text(exp->'constraints') AS e(v);
    IF a IS DISTINCT FROM b THEN hallazgos := hallazgos || (t || ': restricciones distintas'); END IF;
    SELECT coalesce(array_agg(i.indexname || ' ' || i.indexdef ORDER BY i.indexname || ' ' || i.indexdef), ARRAY[]::text[]) INTO a FROM pg_indexes i WHERE i.schemaname = 'public' AND i.tablename = t;
    SELECT coalesce(array_agg(e.v ORDER BY e.v), ARRAY[]::text[]) INTO b FROM jsonb_array_elements_text(exp->'indexes') AS e(v);
    IF a IS DISTINCT FROM b THEN hallazgos := hallazgos || (t || ': indices distintos'); END IF;
  END LOOP;

  -- Permisos: RLS activo, sin politicas, sin acceso para PUBLIC/anon/authenticated; service_role exactamente CRUD.
  IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'service_role') THEN hallazgos := hallazgos || 'service_role no existe'::text; END IF;
  FOREACH t IN ARRAY app_tables LOOP
    IF NOT (SELECT relrowsecurity FROM pg_class WHERE oid = to_regclass('public.' || quote_ident(t))) THEN hallazgos := hallazgos || (t || ': RLS desactivado'); END IF;
    SELECT count(*) INTO n FROM pg_policies WHERE schemaname = 'public' AND tablename = t;
    IF n <> 0 THEN hallazgos := hallazgos || (t || ': tiene politicas'); END IF;
    SELECT count(*) INTO pub FROM pg_class c, aclexplode(coalesce(c.relacl, acldefault('r', c.relowner))) x WHERE c.oid = to_regclass('public.' || quote_ident(t)) AND x.grantee = 0;
    IF pub <> 0 THEN hallazgos := hallazgos || (t || ': acceso concedido a PUBLIC'); END IF;
    FOREACH r IN ARRAY ARRAY['anon','authenticated'] LOOP
      IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = r) THEN
        FOREACH p IN ARRAY ARRAY['SELECT','INSERT','UPDATE','DELETE','TRUNCATE','REFERENCES','TRIGGER'] LOOP
          IF has_table_privilege(r, to_regclass('public.' || quote_ident(t)), p) THEN hallazgos := hallazgos || (t || ': ' || r || ' tiene ' || p); END IF;
        END LOOP;
      END IF;
    END LOOP;
    IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'service_role') THEN
      FOREACH p IN ARRAY ARRAY['SELECT','INSERT','UPDATE','DELETE'] LOOP
        IF NOT has_table_privilege('service_role', to_regclass('public.' || quote_ident(t)), p) THEN hallazgos := hallazgos || (t || ': service_role sin ' || p); END IF;
      END LOOP;
      FOREACH p IN ARRAY ARRAY['TRUNCATE','TRIGGER','REFERENCES'] LOOP
        IF has_table_privilege('service_role', to_regclass('public.' || quote_ident(t)), p) THEN hallazgos := hallazgos || (t || ': service_role tiene ' || p); END IF;
      END LOOP;
    END IF;
  END LOOP;
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'service_role') AND NOT has_schema_privilege('service_role', 'public', 'USAGE') THEN hallazgos := hallazgos || 'service_role sin USAGE en public'::text; END IF;
  FOREACH r IN ARRAY ARRAY['anon','authenticated','service_role'] LOOP
    IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = r) AND has_schema_privilege(r, 'sixseven_installation', 'USAGE') THEN hallazgos := hallazgos || ('registro del instalador accesible a ' || r); END IF;
  END LOOP;

  -- Semillas presentes y sin datos operativos.
  SELECT array_agg(code ORDER BY code) INTO a FROM public.f2a_market_data_providers;
  SELECT array_agg(e.v ORDER BY e.v) INTO b FROM jsonb_array_elements_text(semillas->'providers') AS e(v);
  IF a IS DISTINCT FROM b THEN hallazgos := hallazgos || 'proveedores distintos de la semilla'::text; END IF;
  SELECT array_agg(d.capability || '=' || p2.code ORDER BY d.capability) INTO a FROM public.f2a_market_data_defaults d JOIN public.f2a_market_data_providers p2 ON p2.id = d.provider_id;
  SELECT array_agg(e.v ORDER BY e.v) INTO b FROM jsonb_array_elements_text(semillas->'defaults') AS e(v);
  IF a IS DISTINCT FROM b THEN hallazgos := hallazgos || 'preferencias distintas de la semilla'::text; END IF;
  SELECT array_agg(c.key ORDER BY c.key) INTO a FROM public.catalogs c;
  SELECT array_agg(e.v ORDER BY e.v) INTO b FROM jsonb_object_keys(semillas->'catalogs') AS e(v);
  IF a IS DISTINCT FROM b THEN hallazgos := hallazgos || 'catalogos distintos de la semilla'::text; END IF;
  FOR t, exp IN SELECT key, value FROM jsonb_each(semillas->'catalogs') LOOP
    SELECT array_agg(v.code ORDER BY v.code) INTO a FROM public.catalog_values v JOIN public.catalogs c ON c.id = v.catalog_id WHERE c.key = t;
    SELECT array_agg(e.v ORDER BY e.v) INTO b FROM jsonb_array_elements_text(exp) AS e(v);
    IF a IS DISTINCT FROM b THEN hallazgos := hallazgos || ('catalogo ' || t || ': valores distintos de la semilla'); END IF;
  END LOOP;
  FOREACH t IN ARRAY ARRAY['f2a_users','f2a_sync_operations','f2a_broker_accounts','f2a_broker_credentials','f2a_broker_account_verifications','f2a_order_intents'] LOOP
    EXECUTE format('SELECT count(*) FROM public.%I', t) INTO n;
    IF n <> 0 THEN hallazgos := hallazgos || (t || ': contiene datos operativos'); END IF;
  END LOOP;

  IF array_length(hallazgos, 1) IS NOT NULL THEN
    RAISE EXCEPTION 'La comprobacion previa a COMPLETE fallo; se revierte toda la instalacion: %', array_to_string(hallazgos[1:8], '; ');
  END IF;
END
$sixseven_check$;

UPDATE sixseven_installation.schema_migrations SET phase = 'COMPLETE' WHERE version = '@@VERSION@@';

COMMIT;

-- Resultado: debe listar una fila con la fase COMPLETE.
SELECT version, phase FROM sixseven_installation.schema_migrations;
