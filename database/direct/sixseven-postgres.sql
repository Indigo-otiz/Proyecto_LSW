-- ============================================================================
-- SIXSEVEN 1.0.0 - preparacion directa de PostgreSQL (Supabase u otro PostgreSQL compatible)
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
-- Huellas: manifiesto 0faa567ec3daddf82ecb90d345e60397a9d0a68454b8f321aee397b47c09452f
--          esquema    91e8831bacdfe4d25156eed7942ed1b6c3cc034148929e23652dcda800f2aaae
--          semillas   37f8e605376d0572df5ff9be517c46d67b8252a1390b6fd2094ba5367f343abf
-- ============================================================================

BEGIN;

-- Mismo bloqueo asesor que el instalador: impide que ambos escriban a la vez.
SELECT pg_advisory_xact_lock(hashtext('sixseven-database-installer'));

-- 1) Confirmacion del destino y comprobaciones previas (solo lectura).
DO $sixseven_pre$
DECLARE
  confirmacion constant text := 'CONFIRMO_INSTALAR_SIXSEVEN_1.0.0_EN_<BASE>';   -- <== sustituya <BASE>
  esperado text := 'CONFIRMO_INSTALAR_SIXSEVEN_1.0.0_EN_' || current_database();
  managed constant text[] := ARRAY['information_schema','auth','storage','realtime','extensions','graphql','graphql_public','vault','pgsodium','pgsodium_masks','supabase_functions','supabase_migrations','net','cron','pgbouncer','_realtime','_analytics','pgtle','supabase_vault'];
  app_tables constant text[] := ARRAY['catalog_values','catalogs','f2a_broker_account_verifications','f2a_broker_accounts','f2a_broker_credentials','f2a_market_data_defaults','f2a_market_data_providers','f2a_order_intents','f2a_sync_operations','f2a_users'];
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
-- SIXSEVEN v2: esquema inicial 1.0.0 de PostgreSQL (Supabase). Reproduce la estructura observada en la base actual
-- (solo lectura); no contiene datos, credenciales ni modulos opcionales (ledger, fills, posiciones, preferencias por usuario,
-- simulaciones). El registro del instalador (esquema sixseven_installation) lo crea el propio instalador.
-- Requisito del entorno: el rol administrado service_role ya existe (Supabase). El instalador no crea ni altera roles.

DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'service_role') THEN
    RAISE EXCEPTION 'Falta el rol administrado service_role; el instalador no crea roles';
  END IF;
END $$;

CREATE TABLE public.f2a_users (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  global_user_id uuid NOT NULL,
  email varchar(255) NOT NULL UNIQUE,
  password_hash varchar(255) NOT NULL,
  role varchar(50) NOT NULL DEFAULT 'USER',
  v2_admission_state text DEFAULT 'ADMITTED',
  identity_version bigint DEFAULT 1,
  global_security_grant boolean DEFAULT false,
  global_security_state text,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);
CREATE UNIQUE INDEX idx_f2a_users_global_user_id ON public.f2a_users (global_user_id);

CREATE TABLE public.f2a_sync_operations (
  operation_id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  operation_type text NOT NULL,
  global_user_id uuid,
  idempotency_key text NOT NULL,
  entity_version bigint DEFAULT 1,
  revision bigint DEFAULT 1,
  local_state text NOT NULL DEFAULT 'COMPLETED',
  peer_evidence jsonb,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE public.f2a_broker_accounts (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id uuid NOT NULL REFERENCES public.f2a_users(id) ON DELETE CASCADE,
  global_user_id uuid,
  broker varchar(50) NOT NULL CHECK (broker IN ('ALPACA', 'WEBULL', 'IBKR')),
  account_number varchar(100) NOT NULL,
  environment varchar(20) NOT NULL DEFAULT 'PAPER' CHECK (environment IN ('PAPER')),
  alias varchar(100) DEFAULT 'Cuenta Paper Principal',
  total_cash_cents bigint NOT NULL DEFAULT 0 CHECK (total_cash_cents >= 0),
  reserved_collateral_cents bigint NOT NULL DEFAULT 0 CHECK (reserved_collateral_cents >= 0),
  credentials_encrypted text,
  execution_gate varchar(50) NOT NULL DEFAULT 'UNLOCKED',
  is_active boolean NOT NULL DEFAULT true,
  options_level integer,
  revision bigint NOT NULL DEFAULT 1,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT uq_f2a_broker_account_number UNIQUE (broker, account_number)
);
CREATE INDEX idx_f2a_broker_accounts_user ON public.f2a_broker_accounts (user_id);

CREATE TABLE public.f2a_broker_credentials (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  broker_account_id uuid NOT NULL REFERENCES public.f2a_broker_accounts(id) ON DELETE CASCADE,
  credential_version bigint NOT NULL DEFAULT 1,
  encrypted_payload text NOT NULL,
  key_id text NOT NULL,
  status text NOT NULL DEFAULT 'ACTIVE',
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE public.f2a_broker_account_verifications (
  broker_account_id uuid PRIMARY KEY REFERENCES public.f2a_broker_accounts(id) ON DELETE CASCADE,
  record jsonb NOT NULL,
  verified_at timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE public.f2a_order_intents (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  client_order_id varchar(64) NOT NULL UNIQUE,
  account_id uuid NOT NULL REFERENCES public.f2a_broker_accounts(id) ON DELETE CASCADE,
  owner_ref varchar(255) NOT NULL,
  broker varchar(50) NOT NULL CHECK (broker IN ('ALPACA', 'WEBULL', 'IBKR')),
  strategy_type varchar(50) NOT NULL CHECK (strategy_type IN ('CASH_SECURED_PUT', 'COVERED_CALL', 'SPOT_STOCK')),
  symbol varchar(20) NOT NULL,
  option_symbol varchar(50) NOT NULL DEFAULT '',
  order_action varchar(50) NOT NULL CHECK (order_action IN ('SELL_TO_OPEN', 'BUY_TO_CLOSE', 'BUY', 'SELL')),
  contracts_count integer NOT NULL CHECK (contracts_count > 0),
  strike_cents bigint NOT NULL CHECK (strike_cents >= 0),
  limit_price_cents bigint,
  order_type varchar(20) NOT NULL DEFAULT 'LIMIT' CHECK (order_type IN ('LIMIT', 'MARKET')),
  required_collateral_cents bigint NOT NULL DEFAULT 0 CHECK (required_collateral_cents >= 0),
  required_shares integer NOT NULL DEFAULT 0 CHECK (required_shares >= 0),
  status varchar(50) NOT NULL DEFAULT 'CREATED' CHECK (status IN ('CREATED', 'SUBMITTED', 'ACCEPTED', 'FILLED', 'UNKNOWN', 'REJECTED', 'CANCELLED')),
  sync_status varchar(50) NOT NULL DEFAULT 'PENDING',
  broker_order_id varchar(100),
  filled_quantity numeric(28,8) DEFAULT 0,
  filled_avg_price_cents bigint,
  last_error_message text,
  request_snapshot jsonb,
  request_hash text,
  revision bigint NOT NULL DEFAULT 1,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX idx_f2a_order_intents_account ON public.f2a_order_intents (account_id);
CREATE INDEX idx_f2a_order_intents_status ON public.f2a_order_intents (status);

CREATE TABLE public.f2a_market_data_providers (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  code varchar(50) NOT NULL UNIQUE,
  display_name varchar(100) NOT NULL,
  enabled boolean NOT NULL DEFAULT true,
  adapter_key varchar(50) NOT NULL,
  capabilities jsonb NOT NULL,
  revision bigint NOT NULL DEFAULT 1,
  connection_config jsonb DEFAULT '{}'::jsonb
);

CREATE TABLE public.f2a_market_data_defaults (
  capability varchar(50) PRIMARY KEY,
  provider_id uuid NOT NULL REFERENCES public.f2a_market_data_providers(id),
  revision bigint NOT NULL DEFAULT 1
);

CREATE TABLE public.catalogs (
  id uuid PRIMARY KEY,
  sequence integer NOT NULL,
  active boolean NOT NULL DEFAULT true,
  description text,
  image_url text,
  key varchar(100) NOT NULL UNIQUE,
  label text NOT NULL,
  collection text,
  section text,
  route text,
  created_at timestamptz NOT NULL,
  updated_at timestamptz NOT NULL,
  deleted_at timestamptz
);

CREATE TABLE public.catalog_values (
  id uuid PRIMARY KEY,
  sequence integer NOT NULL,
  active boolean NOT NULL DEFAULT true,
  description text,
  image_url text,
  catalog_id uuid NOT NULL REFERENCES public.catalogs(id),
  parent_id uuid REFERENCES public.catalog_values(id),
  code varchar(100) NOT NULL,
  value text NOT NULL,
  alias text,
  deleted_at timestamptz,
  CONSTRAINT catalog_values_catalog_code_key UNIQUE (catalog_id, code)
);
CREATE INDEX idx_catalog_values_catalog ON public.catalog_values (catalog_id);

-- Perfil de seguridad observado: RLS activado, sin politicas, sin acceso para PUBLIC/anon/authenticated y CRUD para service_role.
DO $$
DECLARE
  t text;
  r text;
BEGIN
  FOREACH t IN ARRAY ARRAY['f2a_users','f2a_sync_operations','f2a_broker_accounts','f2a_broker_credentials','f2a_broker_account_verifications','f2a_order_intents','f2a_market_data_providers','f2a_market_data_defaults','catalogs','catalog_values'] LOOP
    EXECUTE format('ALTER TABLE public.%I ENABLE ROW LEVEL SECURITY', t);
    EXECUTE format('REVOKE ALL ON TABLE public.%I FROM PUBLIC', t);
    FOREACH r IN ARRAY ARRAY['anon','authenticated'] LOOP
      IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = r) THEN
        EXECUTE format('REVOKE ALL ON TABLE public.%I FROM %I', t, r);
      END IF;
    END LOOP;
    -- service_role: exactamente SELECT/INSERT/UPDATE/DELETE (los usa PostgREST); sin TRUNCATE, TRIGGER ni REFERENCES aunque los privilegios por defecto del servicio los concedan.
    EXECUTE format('REVOKE ALL ON TABLE public.%I FROM service_role', t);
    EXECUTE format('GRANT SELECT, INSERT, UPDATE, DELETE ON TABLE public.%I TO service_role', t);
  END LOOP;
END $$;
INSERT INTO sixseven_installation.schema_migrations (version, manifest_sha256, schema_sha256, seeds_sha256, phase)
VALUES ('1.0.0', '0faa567ec3daddf82ecb90d345e60397a9d0a68454b8f321aee397b47c09452f', '91e8831bacdfe4d25156eed7942ed1b6c3cc034148929e23652dcda800f2aaae', '37f8e605376d0572df5ff9be517c46d67b8252a1390b6fd2094ba5367f343abf', 'SCHEMA');

-- 4) Semillas publicas: proveedores, preferencias iniciales y catalogos (database/seeds/).
INSERT INTO public.f2a_market_data_providers (id, code, display_name, enabled, adapter_key, capabilities, revision, connection_config) VALUES ('11111111-1111-4111-8111-000000000001', 'WEBULL', 'Webull OpenAPI', false, 'webull-adapter', '["QUOTE","OPTION_CHAIN","GREEKS"]'::jsonb, 1, '{}'::jsonb) ON CONFLICT (code) DO NOTHING;
INSERT INTO public.f2a_market_data_providers (id, code, display_name, enabled, adapter_key, capabilities, revision, connection_config) VALUES ('11111111-1111-4111-8111-000000000002', 'ALPACA', 'Alpaca Market Data', true, 'alpaca-adapter', '["QUOTE","OPTION_CHAIN","BARS","NEWS","OPTION_VOLUME_HISTORY","CONTRACT"]'::jsonb, 1, '{}'::jsonb) ON CONFLICT (code) DO NOTHING;
INSERT INTO public.f2a_market_data_providers (id, code, display_name, enabled, adapter_key, capabilities, revision, connection_config) VALUES ('11111111-1111-4111-8111-000000000003', 'YAHOO_FINANCE', 'Yahoo Finance', true, 'yahoo-adapter', '["QUOTE","OPTION_CHAIN"]'::jsonb, 1, '{}'::jsonb) ON CONFLICT (code) DO NOTHING;
INSERT INTO public.f2a_market_data_providers (id, code, display_name, enabled, adapter_key, capabilities, revision, connection_config) VALUES ('11111111-1111-4111-8111-000000000004', 'FINNHUB', 'Finnhub', true, 'finnhub-adapter', '["FUNDAMENTALS","CORPORATE_ACTIONS","QUOTE","NEWS"]'::jsonb, 1, '{}'::jsonb) ON CONFLICT (code) DO NOTHING;
INSERT INTO public.f2a_market_data_providers (id, code, display_name, enabled, adapter_key, capabilities, revision, connection_config) VALUES ('11111111-1111-4111-8111-000000000005', 'TRADIER', 'Tradier', true, 'tradier-adapter', '["OPTION_VOLUME_HISTORY"]'::jsonb, 1, '{}'::jsonb) ON CONFLICT (code) DO NOTHING;
INSERT INTO public.f2a_market_data_providers (id, code, display_name, enabled, adapter_key, capabilities, revision, connection_config) VALUES ('11111111-1111-4111-8111-000000000006', 'SEC_EDGAR', 'SEC EDGAR (Métricas Fundamentales)', true, 'sec-edgar-adapter', '["FUNDAMENTALS"]'::jsonb, 1, '{"authType":"PUBLIC_NO_AUTH"}'::jsonb) ON CONFLICT (code) DO NOTHING;
INSERT INTO public.f2a_market_data_providers (id, code, display_name, enabled, adapter_key, capabilities, revision, connection_config) VALUES ('11111111-1111-4111-8111-000000000007', 'FRED', 'FRED (Federal Reserve Economic Data)', true, 'fred-adapter', '["MACRO_SERIES"]'::jsonb, 1, '{"authType":"API_KEY"}'::jsonb) ON CONFLICT (code) DO NOTHING;
INSERT INTO public.f2a_market_data_defaults (capability, provider_id, revision) SELECT 'BARS', id, 1 FROM public.f2a_market_data_providers WHERE code = 'ALPACA' ON CONFLICT (capability) DO NOTHING;
INSERT INTO public.f2a_market_data_defaults (capability, provider_id, revision) SELECT 'CONTRACT', id, 1 FROM public.f2a_market_data_providers WHERE code = 'ALPACA' ON CONFLICT (capability) DO NOTHING;
INSERT INTO public.f2a_market_data_defaults (capability, provider_id, revision) SELECT 'CORPORATE_ACTIONS', id, 1 FROM public.f2a_market_data_providers WHERE code = 'FINNHUB' ON CONFLICT (capability) DO NOTHING;
INSERT INTO public.f2a_market_data_defaults (capability, provider_id, revision) SELECT 'FUNDAMENTALS', id, 1 FROM public.f2a_market_data_providers WHERE code = 'FINNHUB' ON CONFLICT (capability) DO NOTHING;
INSERT INTO public.f2a_market_data_defaults (capability, provider_id, revision) SELECT 'MACRO_SERIES', id, 1 FROM public.f2a_market_data_providers WHERE code = 'FRED' ON CONFLICT (capability) DO NOTHING;
INSERT INTO public.f2a_market_data_defaults (capability, provider_id, revision) SELECT 'NEWS', id, 1 FROM public.f2a_market_data_providers WHERE code = 'ALPACA' ON CONFLICT (capability) DO NOTHING;
INSERT INTO public.f2a_market_data_defaults (capability, provider_id, revision) SELECT 'OPTION_CHAIN', id, 1 FROM public.f2a_market_data_providers WHERE code = 'ALPACA' ON CONFLICT (capability) DO NOTHING;
INSERT INTO public.f2a_market_data_defaults (capability, provider_id, revision) SELECT 'OPTION_VOLUME_HISTORY', id, 1 FROM public.f2a_market_data_providers WHERE code = 'ALPACA' ON CONFLICT (capability) DO NOTHING;
INSERT INTO public.f2a_market_data_defaults (capability, provider_id, revision) SELECT 'QUOTE', id, 1 FROM public.f2a_market_data_providers WHERE code = 'ALPACA' ON CONFLICT (capability) DO NOTHING;
INSERT INTO public.catalogs (id, sequence, active, description, image_url, key, label, collection, section, route, created_at, updated_at) VALUES ('76d7d29a-650d-5bce-a535-b6fbb0143c95', 1, true, 'Datos de mercado', NULL, 'DATOS_DE_MERCADO', 'Datos de mercado', 'catalogs', 'MARKET', NULL, '2026-11-18T00:00:00.000Z', '2026-11-18T00:00:00.000Z') ON CONFLICT (key) DO NOTHING;
INSERT INTO public.catalog_values (id, sequence, active, description, image_url, catalog_id, parent_id, code, value, alias) VALUES ('d85b1432-4e4f-5835-a3c3-15950de382b4', 1, true, 'QUOTE', NULL, '76d7d29a-650d-5bce-a535-b6fbb0143c95', NULL, 'QUOTE', 'QUOTE', NULL) ON CONFLICT (catalog_id, code) DO NOTHING;
INSERT INTO public.catalog_values (id, sequence, active, description, image_url, catalog_id, parent_id, code, value, alias) VALUES ('fac55b62-4cbb-53d2-a6ed-cba4e59ad701', 2, true, 'QUOTE:ALPACA', NULL, '76d7d29a-650d-5bce-a535-b6fbb0143c95', 'd85b1432-4e4f-5835-a3c3-15950de382b4', 'QUOTE:ALPACA', 'ALPACA', NULL) ON CONFLICT (catalog_id, code) DO NOTHING;
INSERT INTO public.catalog_values (id, sequence, active, description, image_url, catalog_id, parent_id, code, value, alias) VALUES ('58dd5909-084f-5c6c-a794-bf889854da3d', 3, true, 'QUOTE:WEBULL', NULL, '76d7d29a-650d-5bce-a535-b6fbb0143c95', 'd85b1432-4e4f-5835-a3c3-15950de382b4', 'QUOTE:WEBULL', 'WEBULL', NULL) ON CONFLICT (catalog_id, code) DO NOTHING;
INSERT INTO public.catalog_values (id, sequence, active, description, image_url, catalog_id, parent_id, code, value, alias) VALUES ('ea1ee83b-cb3b-56dc-aa9a-0b77e43b10c6', 4, true, 'QUOTE:YAHOO_FINANCE', NULL, '76d7d29a-650d-5bce-a535-b6fbb0143c95', 'd85b1432-4e4f-5835-a3c3-15950de382b4', 'QUOTE:YAHOO_FINANCE', 'YAHOO_FINANCE', NULL) ON CONFLICT (catalog_id, code) DO NOTHING;
INSERT INTO public.catalog_values (id, sequence, active, description, image_url, catalog_id, parent_id, code, value, alias) VALUES ('67faec9a-677d-5a09-aebf-5fa313df5bd7', 5, true, 'QUOTE:FINNHUB', NULL, '76d7d29a-650d-5bce-a535-b6fbb0143c95', 'd85b1432-4e4f-5835-a3c3-15950de382b4', 'QUOTE:FINNHUB', 'FINNHUB', NULL) ON CONFLICT (catalog_id, code) DO NOTHING;
INSERT INTO public.catalog_values (id, sequence, active, description, image_url, catalog_id, parent_id, code, value, alias) VALUES ('93911eaa-cef1-5bf1-aa4b-2fcbb01ff3f6', 6, true, 'BARS', NULL, '76d7d29a-650d-5bce-a535-b6fbb0143c95', NULL, 'BARS', 'BARS', NULL) ON CONFLICT (catalog_id, code) DO NOTHING;
INSERT INTO public.catalog_values (id, sequence, active, description, image_url, catalog_id, parent_id, code, value, alias) VALUES ('88eb7375-a8ad-53ad-ab74-69abfc2ff9f6', 7, true, 'BARS:ALPACA', NULL, '76d7d29a-650d-5bce-a535-b6fbb0143c95', '93911eaa-cef1-5bf1-aa4b-2fcbb01ff3f6', 'BARS:ALPACA', 'ALPACA', NULL) ON CONFLICT (catalog_id, code) DO NOTHING;
INSERT INTO public.catalog_values (id, sequence, active, description, image_url, catalog_id, parent_id, code, value, alias) VALUES ('70e89922-1b33-58b3-a8b8-48acebca3013', 8, true, 'OPTION_CHAIN', NULL, '76d7d29a-650d-5bce-a535-b6fbb0143c95', NULL, 'OPTION_CHAIN', 'OPTION_CHAIN', NULL) ON CONFLICT (catalog_id, code) DO NOTHING;
INSERT INTO public.catalog_values (id, sequence, active, description, image_url, catalog_id, parent_id, code, value, alias) VALUES ('06d27ec4-0e10-5029-a7f4-ea4ccc4f2195', 9, true, 'OPTION_CHAIN:ALPACA', NULL, '76d7d29a-650d-5bce-a535-b6fbb0143c95', '70e89922-1b33-58b3-a8b8-48acebca3013', 'OPTION_CHAIN:ALPACA', 'ALPACA', NULL) ON CONFLICT (catalog_id, code) DO NOTHING;
INSERT INTO public.catalog_values (id, sequence, active, description, image_url, catalog_id, parent_id, code, value, alias) VALUES ('d020d4fd-33e9-5cb4-a1e3-e6b4032d4f85', 10, true, 'OPTION_CHAIN:WEBULL', NULL, '76d7d29a-650d-5bce-a535-b6fbb0143c95', '70e89922-1b33-58b3-a8b8-48acebca3013', 'OPTION_CHAIN:WEBULL', 'WEBULL', NULL) ON CONFLICT (catalog_id, code) DO NOTHING;
INSERT INTO public.catalog_values (id, sequence, active, description, image_url, catalog_id, parent_id, code, value, alias) VALUES ('d5dc4695-1b12-5d95-a706-c83a49aade37', 11, true, 'OPTION_CHAIN:YAHOO_FINANCE', NULL, '76d7d29a-650d-5bce-a535-b6fbb0143c95', '70e89922-1b33-58b3-a8b8-48acebca3013', 'OPTION_CHAIN:YAHOO_FINANCE', 'YAHOO_FINANCE', NULL) ON CONFLICT (catalog_id, code) DO NOTHING;
INSERT INTO public.catalog_values (id, sequence, active, description, image_url, catalog_id, parent_id, code, value, alias) VALUES ('ac3fabfc-c371-5e0d-af29-06452e02d992', 12, true, 'FUNDAMENTALS', NULL, '76d7d29a-650d-5bce-a535-b6fbb0143c95', NULL, 'FUNDAMENTALS', 'FUNDAMENTALS', NULL) ON CONFLICT (catalog_id, code) DO NOTHING;
INSERT INTO public.catalog_values (id, sequence, active, description, image_url, catalog_id, parent_id, code, value, alias) VALUES ('d6419aa5-afb5-5595-aa4e-9e1ba9f3ef25', 13, true, 'FUNDAMENTALS:FINNHUB', NULL, '76d7d29a-650d-5bce-a535-b6fbb0143c95', 'ac3fabfc-c371-5e0d-af29-06452e02d992', 'FUNDAMENTALS:FINNHUB', 'FINNHUB', NULL) ON CONFLICT (catalog_id, code) DO NOTHING;
INSERT INTO public.catalog_values (id, sequence, active, description, image_url, catalog_id, parent_id, code, value, alias) VALUES ('7c31bdc7-d64c-5370-a17d-2d4822292214', 14, true, 'FUNDAMENTALS:SEC_EDGAR', NULL, '76d7d29a-650d-5bce-a535-b6fbb0143c95', 'ac3fabfc-c371-5e0d-af29-06452e02d992', 'FUNDAMENTALS:SEC_EDGAR', 'SEC_EDGAR', NULL) ON CONFLICT (catalog_id, code) DO NOTHING;
INSERT INTO public.catalog_values (id, sequence, active, description, image_url, catalog_id, parent_id, code, value, alias) VALUES ('b0429408-8b44-5d04-a27b-78a729ec5fdd', 15, true, 'NEWS', NULL, '76d7d29a-650d-5bce-a535-b6fbb0143c95', NULL, 'NEWS', 'NEWS', NULL) ON CONFLICT (catalog_id, code) DO NOTHING;
INSERT INTO public.catalog_values (id, sequence, active, description, image_url, catalog_id, parent_id, code, value, alias) VALUES ('e4cdd06c-9798-5b3e-af07-9ba2b827016f', 16, true, 'NEWS:ALPACA', NULL, '76d7d29a-650d-5bce-a535-b6fbb0143c95', 'b0429408-8b44-5d04-a27b-78a729ec5fdd', 'NEWS:ALPACA', 'ALPACA', NULL) ON CONFLICT (catalog_id, code) DO NOTHING;
INSERT INTO public.catalog_values (id, sequence, active, description, image_url, catalog_id, parent_id, code, value, alias) VALUES ('bd548790-7c3f-54b8-a1c1-7673a22adeb2', 17, true, 'NEWS:FINNHUB', NULL, '76d7d29a-650d-5bce-a535-b6fbb0143c95', 'b0429408-8b44-5d04-a27b-78a729ec5fdd', 'NEWS:FINNHUB', 'FINNHUB', NULL) ON CONFLICT (catalog_id, code) DO NOTHING;
INSERT INTO public.catalog_values (id, sequence, active, description, image_url, catalog_id, parent_id, code, value, alias) VALUES ('1191547f-bbc6-5775-a6ce-d69f0a90c4ad', 18, true, 'CORPORATE_ACTIONS', NULL, '76d7d29a-650d-5bce-a535-b6fbb0143c95', NULL, 'CORPORATE_ACTIONS', 'Eventos Corporativos (Dividendos / Earnings)', 'EARNINGS') ON CONFLICT (catalog_id, code) DO NOTHING;
INSERT INTO public.catalog_values (id, sequence, active, description, image_url, catalog_id, parent_id, code, value, alias) VALUES ('4c87a238-f663-594d-a4b6-9b704939f03c', 19, true, 'CORPORATE_ACTIONS:FINNHUB', NULL, '76d7d29a-650d-5bce-a535-b6fbb0143c95', '1191547f-bbc6-5775-a6ce-d69f0a90c4ad', 'CORPORATE_ACTIONS:FINNHUB', 'FINNHUB', NULL) ON CONFLICT (catalog_id, code) DO NOTHING;
INSERT INTO public.catalog_values (id, sequence, active, description, image_url, catalog_id, parent_id, code, value, alias) VALUES ('cdadf270-3a0e-54b9-a2df-e47ee17bc17e', 20, true, 'OPTION_VOLUME_HISTORY', NULL, '76d7d29a-650d-5bce-a535-b6fbb0143c95', NULL, 'OPTION_VOLUME_HISTORY', 'OPTION_VOLUME_HISTORY', NULL) ON CONFLICT (catalog_id, code) DO NOTHING;
INSERT INTO public.catalog_values (id, sequence, active, description, image_url, catalog_id, parent_id, code, value, alias) VALUES ('03833f8c-aefb-5909-ad83-c70cfbd65a06', 21, true, 'OPTION_VOLUME_HISTORY:ALPACA', NULL, '76d7d29a-650d-5bce-a535-b6fbb0143c95', 'cdadf270-3a0e-54b9-a2df-e47ee17bc17e', 'OPTION_VOLUME_HISTORY:ALPACA', 'ALPACA', NULL) ON CONFLICT (catalog_id, code) DO NOTHING;
INSERT INTO public.catalog_values (id, sequence, active, description, image_url, catalog_id, parent_id, code, value, alias) VALUES ('f2f9f018-f4c2-5d2b-a5f2-53e9de8b6374', 22, true, 'OPTION_VOLUME_HISTORY:TRADIER', NULL, '76d7d29a-650d-5bce-a535-b6fbb0143c95', 'cdadf270-3a0e-54b9-a2df-e47ee17bc17e', 'OPTION_VOLUME_HISTORY:TRADIER', 'TRADIER', NULL) ON CONFLICT (catalog_id, code) DO NOTHING;
INSERT INTO public.catalog_values (id, sequence, active, description, image_url, catalog_id, parent_id, code, value, alias) VALUES ('2cf40e32-82fd-5760-a423-3a33a9ae48b3', 23, true, 'MACRO_SERIES', NULL, '76d7d29a-650d-5bce-a535-b6fbb0143c95', NULL, 'MACRO_SERIES', 'MACRO_SERIES', NULL) ON CONFLICT (catalog_id, code) DO NOTHING;
INSERT INTO public.catalog_values (id, sequence, active, description, image_url, catalog_id, parent_id, code, value, alias) VALUES ('4d91c4d7-cbb1-57df-ad3a-92cc8f119e22', 24, true, 'MACRO_SERIES:FRED', NULL, '76d7d29a-650d-5bce-a535-b6fbb0143c95', '2cf40e32-82fd-5760-a423-3a33a9ae48b3', 'MACRO_SERIES:FRED', 'FRED', NULL) ON CONFLICT (catalog_id, code) DO NOTHING;
INSERT INTO public.catalog_values (id, sequence, active, description, image_url, catalog_id, parent_id, code, value, alias) VALUES ('ec49f071-7f27-5165-a97d-2a3791366761', 25, true, 'IV', NULL, '76d7d29a-650d-5bce-a535-b6fbb0143c95', NULL, 'IV', 'IV', NULL) ON CONFLICT (catalog_id, code) DO NOTHING;
INSERT INTO public.catalog_values (id, sequence, active, description, image_url, catalog_id, parent_id, code, value, alias) VALUES ('73cc2b08-6b2d-56f0-a3e2-3b5a19a43af5', 26, true, 'GREEKS', NULL, '76d7d29a-650d-5bce-a535-b6fbb0143c95', NULL, 'GREEKS', 'GREEKS', NULL) ON CONFLICT (catalog_id, code) DO NOTHING;
INSERT INTO public.catalogs (id, sequence, active, description, image_url, key, label, collection, section, route, created_at, updated_at) VALUES ('c00dc6fc-b59d-5349-afcc-d83a7d5bf2c1', 2, true, 'Instrumentos', NULL, 'INSTRUMENTOS', 'Instrumentos', 'catalogs', 'TRADING', NULL, '2026-11-18T00:00:00.000Z', '2026-11-18T00:00:00.000Z') ON CONFLICT (key) DO NOTHING;
INSERT INTO public.catalog_values (id, sequence, active, description, image_url, catalog_id, parent_id, code, value, alias) VALUES ('5eff02b1-8f43-5496-acfc-f6d4e6c6079b', 1, true, 'STOCK', NULL, 'c00dc6fc-b59d-5349-afcc-d83a7d5bf2c1', NULL, 'STOCK', 'STOCK', NULL) ON CONFLICT (catalog_id, code) DO NOTHING;
INSERT INTO public.catalog_values (id, sequence, active, description, image_url, catalog_id, parent_id, code, value, alias) VALUES ('f14f52ca-5c61-5257-ad5d-497622803844', 2, true, 'OPTION', NULL, 'c00dc6fc-b59d-5349-afcc-d83a7d5bf2c1', NULL, 'OPTION', 'OPTION', NULL) ON CONFLICT (catalog_id, code) DO NOTHING;
INSERT INTO public.catalog_values (id, sequence, active, description, image_url, catalog_id, parent_id, code, value, alias) VALUES ('29f7310c-a0eb-5a77-aba8-1b225eb06fda', 3, true, 'CASH_SECURED_PUT', NULL, 'c00dc6fc-b59d-5349-afcc-d83a7d5bf2c1', 'f14f52ca-5c61-5257-ad5d-497622803844', 'CASH_SECURED_PUT', 'CASH_SECURED_PUT', NULL) ON CONFLICT (catalog_id, code) DO NOTHING;
INSERT INTO public.catalog_values (id, sequence, active, description, image_url, catalog_id, parent_id, code, value, alias) VALUES ('5b811942-2bf5-59b5-a0e6-2f2d6000f344', 4, true, 'COVERED_CALL', NULL, 'c00dc6fc-b59d-5349-afcc-d83a7d5bf2c1', 'f14f52ca-5c61-5257-ad5d-497622803844', 'COVERED_CALL', 'COVERED_CALL', NULL) ON CONFLICT (catalog_id, code) DO NOTHING;
INSERT INTO public.catalogs (id, sequence, active, description, image_url, key, label, collection, section, route, created_at, updated_at) VALUES ('3aa5bde2-48f8-572e-a35a-09f70d96eed6', 3, true, 'Acciones de orden', NULL, 'ACCIONES_DE_ORDEN', 'Acciones de orden', 'catalogs', 'TRADING', NULL, '2026-11-18T00:00:00.000Z', '2026-11-18T00:00:00.000Z') ON CONFLICT (key) DO NOTHING;
INSERT INTO public.catalog_values (id, sequence, active, description, image_url, catalog_id, parent_id, code, value, alias) VALUES ('f3bfb015-8e30-52c7-add2-4bdd9bd62f75', 1, true, 'STOCK', NULL, '3aa5bde2-48f8-572e-a35a-09f70d96eed6', NULL, 'STOCK', 'STOCK', NULL) ON CONFLICT (catalog_id, code) DO NOTHING;
INSERT INTO public.catalog_values (id, sequence, active, description, image_url, catalog_id, parent_id, code, value, alias) VALUES ('4df74248-ca51-50b6-aa4d-e09741ff7744', 2, true, 'OPTION', NULL, '3aa5bde2-48f8-572e-a35a-09f70d96eed6', NULL, 'OPTION', 'OPTION', NULL) ON CONFLICT (catalog_id, code) DO NOTHING;
INSERT INTO public.catalog_values (id, sequence, active, description, image_url, catalog_id, parent_id, code, value, alias) VALUES ('cf61c1ec-482f-5661-a0c1-02b42a0539f4', 3, true, 'BUY', NULL, '3aa5bde2-48f8-572e-a35a-09f70d96eed6', 'f3bfb015-8e30-52c7-add2-4bdd9bd62f75', 'BUY', 'BUY', NULL) ON CONFLICT (catalog_id, code) DO NOTHING;
INSERT INTO public.catalog_values (id, sequence, active, description, image_url, catalog_id, parent_id, code, value, alias) VALUES ('b717cb9e-2cde-546b-a40c-1879ffa9be94', 4, true, 'SELL', NULL, '3aa5bde2-48f8-572e-a35a-09f70d96eed6', 'f3bfb015-8e30-52c7-add2-4bdd9bd62f75', 'SELL', 'SELL', NULL) ON CONFLICT (catalog_id, code) DO NOTHING;
INSERT INTO public.catalog_values (id, sequence, active, description, image_url, catalog_id, parent_id, code, value, alias) VALUES ('e3a0f2de-115b-5021-a00d-30037adec40a', 5, true, 'SELL_TO_OPEN', NULL, '3aa5bde2-48f8-572e-a35a-09f70d96eed6', '4df74248-ca51-50b6-aa4d-e09741ff7744', 'SELL_TO_OPEN', 'SELL_TO_OPEN', NULL) ON CONFLICT (catalog_id, code) DO NOTHING;
INSERT INTO public.catalog_values (id, sequence, active, description, image_url, catalog_id, parent_id, code, value, alias) VALUES ('962243c7-e6eb-58ed-a0f0-be8d7786bbdb', 6, true, 'BUY_TO_CLOSE', NULL, '3aa5bde2-48f8-572e-a35a-09f70d96eed6', '4df74248-ca51-50b6-aa4d-e09741ff7744', 'BUY_TO_CLOSE', 'BUY_TO_CLOSE', NULL) ON CONFLICT (catalog_id, code) DO NOTHING;
INSERT INTO public.catalogs (id, sequence, active, description, image_url, key, label, collection, section, route, created_at, updated_at) VALUES ('b2cdd60a-8935-5880-aedf-7dcd9c298dde', 4, true, 'Estados de orden', NULL, 'ESTADOS_DE_ORDEN', 'Estados de orden', 'catalogs', 'TRADING', NULL, '2026-11-18T00:00:00.000Z', '2026-11-18T00:00:00.000Z') ON CONFLICT (key) DO NOTHING;
INSERT INTO public.catalog_values (id, sequence, active, description, image_url, catalog_id, parent_id, code, value, alias) VALUES ('64099867-7328-515b-aa84-ef1ecbb54363', 1, true, 'NO_TERMINALES', NULL, 'b2cdd60a-8935-5880-aedf-7dcd9c298dde', NULL, 'NO_TERMINALES', 'NO_TERMINALES', NULL) ON CONFLICT (catalog_id, code) DO NOTHING;
INSERT INTO public.catalog_values (id, sequence, active, description, image_url, catalog_id, parent_id, code, value, alias) VALUES ('c14960b9-0285-51db-af15-164019f7c31c', 2, true, 'TERMINALES', NULL, 'b2cdd60a-8935-5880-aedf-7dcd9c298dde', NULL, 'TERMINALES', 'TERMINALES', NULL) ON CONFLICT (catalog_id, code) DO NOTHING;
INSERT INTO public.catalog_values (id, sequence, active, description, image_url, catalog_id, parent_id, code, value, alias) VALUES ('ca4f3c68-0a19-5504-a288-d6d4e11168b3', 3, true, 'CREATED', NULL, 'b2cdd60a-8935-5880-aedf-7dcd9c298dde', '64099867-7328-515b-aa84-ef1ecbb54363', 'CREATED', 'CREATED', NULL) ON CONFLICT (catalog_id, code) DO NOTHING;
INSERT INTO public.catalog_values (id, sequence, active, description, image_url, catalog_id, parent_id, code, value, alias) VALUES ('af6bb096-3fa6-5386-aeb3-314e66091d77', 4, true, 'SUBMITTED', NULL, 'b2cdd60a-8935-5880-aedf-7dcd9c298dde', '64099867-7328-515b-aa84-ef1ecbb54363', 'SUBMITTED', 'SUBMITTED', NULL) ON CONFLICT (catalog_id, code) DO NOTHING;
INSERT INTO public.catalog_values (id, sequence, active, description, image_url, catalog_id, parent_id, code, value, alias) VALUES ('50f55ccf-4bd2-590e-a004-120be606bb31', 5, true, 'ACCEPTED', NULL, 'b2cdd60a-8935-5880-aedf-7dcd9c298dde', '64099867-7328-515b-aa84-ef1ecbb54363', 'ACCEPTED', 'ACCEPTED', NULL) ON CONFLICT (catalog_id, code) DO NOTHING;
INSERT INTO public.catalog_values (id, sequence, active, description, image_url, catalog_id, parent_id, code, value, alias) VALUES ('d6e602f6-b746-5aeb-a227-444e01af19fe', 6, true, 'UNKNOWN', NULL, 'b2cdd60a-8935-5880-aedf-7dcd9c298dde', '64099867-7328-515b-aa84-ef1ecbb54363', 'UNKNOWN', 'UNKNOWN', NULL) ON CONFLICT (catalog_id, code) DO NOTHING;
INSERT INTO public.catalog_values (id, sequence, active, description, image_url, catalog_id, parent_id, code, value, alias) VALUES ('5683ec5e-d5ed-57ba-a32d-1732486ddaae', 7, true, 'FILLED', NULL, 'b2cdd60a-8935-5880-aedf-7dcd9c298dde', 'c14960b9-0285-51db-af15-164019f7c31c', 'FILLED', 'FILLED', NULL) ON CONFLICT (catalog_id, code) DO NOTHING;
INSERT INTO public.catalog_values (id, sequence, active, description, image_url, catalog_id, parent_id, code, value, alias) VALUES ('71fc8df9-fa33-5fbd-a232-500ebce5d0d3', 8, true, 'REJECTED', NULL, 'b2cdd60a-8935-5880-aedf-7dcd9c298dde', 'c14960b9-0285-51db-af15-164019f7c31c', 'REJECTED', 'REJECTED', NULL) ON CONFLICT (catalog_id, code) DO NOTHING;
INSERT INTO public.catalog_values (id, sequence, active, description, image_url, catalog_id, parent_id, code, value, alias) VALUES ('8387819f-865d-5760-a435-28cbbf88b528', 9, true, 'CANCELLED', NULL, 'b2cdd60a-8935-5880-aedf-7dcd9c298dde', 'c14960b9-0285-51db-af15-164019f7c31c', 'CANCELLED', 'CANCELLED', NULL) ON CONFLICT (catalog_id, code) DO NOTHING;
INSERT INTO public.catalogs (id, sequence, active, description, image_url, key, label, collection, section, route, created_at, updated_at) VALUES ('c85f1a1d-41cb-5854-a8b4-090c3c6c6c87', 5, true, 'Brokers', NULL, 'BROKERS', 'Brokers', 'catalogs', 'TRADING', NULL, '2026-11-18T00:00:00.000Z', '2026-11-18T00:00:00.000Z') ON CONFLICT (key) DO NOTHING;
INSERT INTO public.catalog_values (id, sequence, active, description, image_url, catalog_id, parent_id, code, value, alias) VALUES ('08eae1c5-b29c-5ccf-a230-db00f3c5aef1', 1, true, 'ALPACA', NULL, 'c85f1a1d-41cb-5854-a8b4-090c3c6c6c87', NULL, 'ALPACA', 'ALPACA', NULL) ON CONFLICT (catalog_id, code) DO NOTHING;
INSERT INTO public.catalog_values (id, sequence, active, description, image_url, catalog_id, parent_id, code, value, alias) VALUES ('23ff4930-111a-58cb-a980-c14a67e98aab', 2, true, 'WEBULL', NULL, 'c85f1a1d-41cb-5854-a8b4-090c3c6c6c87', NULL, 'WEBULL', 'WEBULL', NULL) ON CONFLICT (catalog_id, code) DO NOTHING;
INSERT INTO public.catalog_values (id, sequence, active, description, image_url, catalog_id, parent_id, code, value, alias) VALUES ('dca5b882-122b-58b6-a4da-3cc57b210967', 3, true, 'IBKR', NULL, 'c85f1a1d-41cb-5854-a8b4-090c3c6c6c87', NULL, 'IBKR', 'IBKR', NULL) ON CONFLICT (catalog_id, code) DO NOTHING;
INSERT INTO public.catalog_values (id, sequence, active, description, image_url, catalog_id, parent_id, code, value, alias) VALUES ('8d7ebc8a-b2e3-5df7-af5a-e72dfea93cd1', 4, true, 'GATEWAY', NULL, 'c85f1a1d-41cb-5854-a8b4-090c3c6c6c87', 'dca5b882-122b-58b6-a4da-3cc57b210967', 'GATEWAY', 'GATEWAY', NULL) ON CONFLICT (catalog_id, code) DO NOTHING;
INSERT INTO public.catalog_values (id, sequence, active, description, image_url, catalog_id, parent_id, code, value, alias) VALUES ('098b955b-5ff9-5551-a0c3-796a0b753473', 5, true, 'TWS', NULL, 'c85f1a1d-41cb-5854-a8b4-090c3c6c6c87', 'dca5b882-122b-58b6-a4da-3cc57b210967', 'TWS', 'TWS', NULL) ON CONFLICT (catalog_id, code) DO NOTHING;
INSERT INTO public.catalogs (id, sequence, active, description, image_url, key, label, collection, section, route, created_at, updated_at) VALUES ('1e1c09a4-8b23-5e73-a29a-51d9b8183047', 6, true, 'Modos', NULL, 'MODOS', 'Modos', 'catalogs', 'ANALYSIS', NULL, '2026-11-18T00:00:00.000Z', '2026-11-18T00:00:00.000Z') ON CONFLICT (key) DO NOTHING;
INSERT INTO public.catalog_values (id, sequence, active, description, image_url, catalog_id, parent_id, code, value, alias) VALUES ('5d26ad83-af36-5d29-a6c8-2b862db04e18', 1, true, 'mode1', NULL, '1e1c09a4-8b23-5e73-a29a-51d9b8183047', NULL, 'mode1', 'Modo 1 · Screener', NULL) ON CONFLICT (catalog_id, code) DO NOTHING;
INSERT INTO public.catalog_values (id, sequence, active, description, image_url, catalog_id, parent_id, code, value, alias) VALUES ('618586ec-23f5-54c2-ab13-b6d4ce2317e4', 2, true, 'mode2', NULL, '1e1c09a4-8b23-5e73-a29a-51d9b8183047', NULL, 'mode2', 'Modo 2 · Detalle de activo', NULL) ON CONFLICT (catalog_id, code) DO NOTHING;
INSERT INTO public.catalog_values (id, sequence, active, description, image_url, catalog_id, parent_id, code, value, alias) VALUES ('471c5a92-4d83-50d9-ab16-e372972768c2', 3, true, 'mode3', NULL, '1e1c09a4-8b23-5e73-a29a-51d9b8183047', NULL, 'mode3', 'Modo 3 · Recomendador de estrategia', NULL) ON CONFLICT (catalog_id, code) DO NOTHING;
INSERT INTO public.catalogs (id, sequence, active, description, image_url, key, label, collection, section, route, created_at, updated_at) VALUES ('d0e9ab22-a767-59d2-ad6b-88ec0bf0edc3', 7, true, 'Cores', NULL, 'CORES', 'Cores', 'catalogs', 'ANALYSIS', NULL, '2026-11-18T00:00:00.000Z', '2026-11-18T00:00:00.000Z') ON CONFLICT (key) DO NOTHING;
INSERT INTO public.catalog_values (id, sequence, active, description, image_url, catalog_id, parent_id, code, value, alias) VALUES ('f31c7f63-7d0e-539f-af3e-835d3e6593fd', 1, true, 'ESTRATEGIA_PROPIA', NULL, 'd0e9ab22-a767-59d2-ad6b-88ec0bf0edc3', NULL, 'ESTRATEGIA_PROPIA', 'ESTRATEGIA_PROPIA', NULL) ON CONFLICT (catalog_id, code) DO NOTHING;
INSERT INTO public.catalog_values (id, sequence, active, description, image_url, catalog_id, parent_id, code, value, alias) VALUES ('4ec6becd-fe47-5c55-a354-2def60fe6ac8', 2, true, 'TECNICO', NULL, 'd0e9ab22-a767-59d2-ad6b-88ec0bf0edc3', NULL, 'TECNICO', 'TECNICO', NULL) ON CONFLICT (catalog_id, code) DO NOTHING;
INSERT INTO public.catalog_values (id, sequence, active, description, image_url, catalog_id, parent_id, code, value, alias) VALUES ('9c3134ab-8bd6-598c-a56d-c0047bb83a07', 3, true, 'INDICADORES', NULL, 'd0e9ab22-a767-59d2-ad6b-88ec0bf0edc3', NULL, 'INDICADORES', 'INDICADORES', NULL) ON CONFLICT (catalog_id, code) DO NOTHING;
INSERT INTO public.catalog_values (id, sequence, active, description, image_url, catalog_id, parent_id, code, value, alias) VALUES ('d98ae902-7eae-56f0-abf9-9bf9456023eb', 4, true, 'FUNDAMENTAL', NULL, 'd0e9ab22-a767-59d2-ad6b-88ec0bf0edc3', NULL, 'FUNDAMENTAL', 'FUNDAMENTAL', NULL) ON CONFLICT (catalog_id, code) DO NOTHING;
INSERT INTO public.catalog_values (id, sequence, active, description, image_url, catalog_id, parent_id, code, value, alias) VALUES ('533ce5c0-5cda-565f-af64-61a116665d4a', 5, true, 'INSTITUCIONAL', NULL, 'd0e9ab22-a767-59d2-ad6b-88ec0bf0edc3', NULL, 'INSTITUCIONAL', 'INSTITUCIONAL', NULL) ON CONFLICT (catalog_id, code) DO NOTHING;
INSERT INTO public.catalog_values (id, sequence, active, description, image_url, catalog_id, parent_id, code, value, alias) VALUES ('304954aa-928d-5fee-a501-b1d89cc5a1be', 6, true, 'NOTICIAS', NULL, 'd0e9ab22-a767-59d2-ad6b-88ec0bf0edc3', NULL, 'NOTICIAS', 'NOTICIAS', NULL) ON CONFLICT (catalog_id, code) DO NOTHING;
INSERT INTO public.catalog_values (id, sequence, active, description, image_url, catalog_id, parent_id, code, value, alias) VALUES ('12f4a39b-a494-516a-a8d8-40b6345c6876', 7, true, 'MONTE_CARLO', NULL, 'd0e9ab22-a767-59d2-ad6b-88ec0bf0edc3', NULL, 'MONTE_CARLO', 'MONTE_CARLO', NULL) ON CONFLICT (catalog_id, code) DO NOTHING;

-- 5) Comprobacion integral ANTES de declarar COMPLETE: estructura, permisos y semillas. Si algo no coincide, se revierte todo.
DO $sixseven_check$
DECLARE
  esperado constant jsonb := '{"catalog_values":{"columns":["id uuid NOT NULL","sequence integer NOT NULL","active boolean NOT NULL DEFAULT true","description text NULL","image_url text NULL","catalog_id uuid NOT NULL","parent_id uuid NULL","code character varying(100) NOT NULL","value text NOT NULL","alias text NULL","deleted_at timestamp with time zone NULL"],"constraints":["catalog_values_catalog_code_key UNIQUE (catalog_id, code)","catalog_values_catalog_id_fkey FOREIGN KEY (catalog_id) REFERENCES catalogs(id)","catalog_values_parent_id_fkey FOREIGN KEY (parent_id) REFERENCES catalog_values(id)","catalog_values_pkey PRIMARY KEY (id)"],"indexes":["catalog_values_catalog_code_key CREATE UNIQUE INDEX catalog_values_catalog_code_key ON public.catalog_values USING btree (catalog_id, code)","catalog_values_pkey CREATE UNIQUE INDEX catalog_values_pkey ON public.catalog_values USING btree (id)","idx_catalog_values_catalog CREATE INDEX idx_catalog_values_catalog ON public.catalog_values USING btree (catalog_id)"]},"catalogs":{"columns":["id uuid NOT NULL","sequence integer NOT NULL","active boolean NOT NULL DEFAULT true","description text NULL","image_url text NULL","key character varying(100) NOT NULL","label text NOT NULL","collection text NULL","section text NULL","route text NULL","created_at timestamp with time zone NOT NULL","updated_at timestamp with time zone NOT NULL","deleted_at timestamp with time zone NULL"],"constraints":["catalogs_key_key UNIQUE (key)","catalogs_pkey PRIMARY KEY (id)"],"indexes":["catalogs_key_key CREATE UNIQUE INDEX catalogs_key_key ON public.catalogs USING btree (key)","catalogs_pkey CREATE UNIQUE INDEX catalogs_pkey ON public.catalogs USING btree (id)"]},"f2a_broker_account_verifications":{"columns":["broker_account_id uuid NOT NULL","record jsonb NOT NULL","verified_at timestamp with time zone NOT NULL DEFAULT now()"],"constraints":["f2a_broker_account_verifications_broker_account_id_fkey FOREIGN KEY (broker_account_id) REFERENCES f2a_broker_accounts(id) ON DELETE CASCADE","f2a_broker_account_verifications_pkey PRIMARY KEY (broker_account_id)"],"indexes":["f2a_broker_account_verifications_pkey CREATE UNIQUE INDEX f2a_broker_account_verifications_pkey ON public.f2a_broker_account_verifications USING btree (broker_account_id)"]},"f2a_broker_accounts":{"columns":["id uuid NOT NULL DEFAULT gen_random_uuid()","user_id uuid NOT NULL","global_user_id uuid NULL","broker character varying(50) NOT NULL","account_number character varying(100) NOT NULL","environment character varying(20) NOT NULL DEFAULT ''PAPER''::character varying","alias character varying(100) NULL DEFAULT ''Cuenta Paper Principal''::character varying","total_cash_cents bigint NOT NULL DEFAULT 0","reserved_collateral_cents bigint NOT NULL DEFAULT 0","credentials_encrypted text NULL","execution_gate character varying(50) NOT NULL DEFAULT ''UNLOCKED''::character varying","is_active boolean NOT NULL DEFAULT true","options_level integer NULL","revision bigint NOT NULL DEFAULT 1","created_at timestamp with time zone NOT NULL DEFAULT now()","updated_at timestamp with time zone NOT NULL DEFAULT now()"],"constraints":["f2a_broker_accounts_broker_check CHECK (((broker)::text = ANY ((ARRAY[''ALPACA''::character varying, ''WEBULL''::character varying, ''IBKR''::character varying])::text[])))","f2a_broker_accounts_environment_check CHECK (((environment)::text = ''PAPER''::text))","f2a_broker_accounts_pkey PRIMARY KEY (id)","f2a_broker_accounts_reserved_collateral_cents_check CHECK ((reserved_collateral_cents >= 0))","f2a_broker_accounts_total_cash_cents_check CHECK ((total_cash_cents >= 0))","f2a_broker_accounts_user_id_fkey FOREIGN KEY (user_id) REFERENCES f2a_users(id) ON DELETE CASCADE","uq_f2a_broker_account_number UNIQUE (broker, account_number)"],"indexes":["f2a_broker_accounts_pkey CREATE UNIQUE INDEX f2a_broker_accounts_pkey ON public.f2a_broker_accounts USING btree (id)","idx_f2a_broker_accounts_user CREATE INDEX idx_f2a_broker_accounts_user ON public.f2a_broker_accounts USING btree (user_id)","uq_f2a_broker_account_number CREATE UNIQUE INDEX uq_f2a_broker_account_number ON public.f2a_broker_accounts USING btree (broker, account_number)"]},"f2a_broker_credentials":{"columns":["id uuid NOT NULL DEFAULT gen_random_uuid()","broker_account_id uuid NOT NULL","credential_version bigint NOT NULL DEFAULT 1","encrypted_payload text NOT NULL","key_id text NOT NULL","status text NOT NULL DEFAULT ''ACTIVE''::text","created_at timestamp with time zone NOT NULL DEFAULT now()","updated_at timestamp with time zone NOT NULL DEFAULT now()"],"constraints":["f2a_broker_credentials_broker_account_id_fkey FOREIGN KEY (broker_account_id) REFERENCES f2a_broker_accounts(id) ON DELETE CASCADE","f2a_broker_credentials_pkey PRIMARY KEY (id)"],"indexes":["f2a_broker_credentials_pkey CREATE UNIQUE INDEX f2a_broker_credentials_pkey ON public.f2a_broker_credentials USING btree (id)"]},"f2a_market_data_defaults":{"columns":["capability character varying(50) NOT NULL","provider_id uuid NOT NULL","revision bigint NOT NULL DEFAULT 1"],"constraints":["f2a_market_data_defaults_pkey PRIMARY KEY (capability)","f2a_market_data_defaults_provider_id_fkey FOREIGN KEY (provider_id) REFERENCES f2a_market_data_providers(id)"],"indexes":["f2a_market_data_defaults_pkey CREATE UNIQUE INDEX f2a_market_data_defaults_pkey ON public.f2a_market_data_defaults USING btree (capability)"]},"f2a_market_data_providers":{"columns":["id uuid NOT NULL DEFAULT gen_random_uuid()","code character varying(50) NOT NULL","display_name character varying(100) NOT NULL","enabled boolean NOT NULL DEFAULT true","adapter_key character varying(50) NOT NULL","capabilities jsonb NOT NULL","revision bigint NOT NULL DEFAULT 1","connection_config jsonb NULL DEFAULT ''{}''::jsonb"],"constraints":["f2a_market_data_providers_code_key UNIQUE (code)","f2a_market_data_providers_pkey PRIMARY KEY (id)"],"indexes":["f2a_market_data_providers_code_key CREATE UNIQUE INDEX f2a_market_data_providers_code_key ON public.f2a_market_data_providers USING btree (code)","f2a_market_data_providers_pkey CREATE UNIQUE INDEX f2a_market_data_providers_pkey ON public.f2a_market_data_providers USING btree (id)"]},"f2a_order_intents":{"columns":["id uuid NOT NULL DEFAULT gen_random_uuid()","client_order_id character varying(64) NOT NULL","account_id uuid NOT NULL","owner_ref character varying(255) NOT NULL","broker character varying(50) NOT NULL","strategy_type character varying(50) NOT NULL","symbol character varying(20) NOT NULL","option_symbol character varying(50) NOT NULL DEFAULT ''''::character varying","order_action character varying(50) NOT NULL","contracts_count integer NOT NULL","strike_cents bigint NOT NULL","limit_price_cents bigint NULL","order_type character varying(20) NOT NULL DEFAULT ''LIMIT''::character varying","required_collateral_cents bigint NOT NULL DEFAULT 0","required_shares integer NOT NULL DEFAULT 0","status character varying(50) NOT NULL DEFAULT ''CREATED''::character varying","sync_status character varying(50) NOT NULL DEFAULT ''PENDING''::character varying","broker_order_id character varying(100) NULL","filled_quantity numeric(28,8) NULL DEFAULT 0","filled_avg_price_cents bigint NULL","last_error_message text NULL","request_snapshot jsonb NULL","request_hash text NULL","revision bigint NOT NULL DEFAULT 1","created_at timestamp with time zone NOT NULL DEFAULT now()","updated_at timestamp with time zone NOT NULL DEFAULT now()"],"constraints":["f2a_order_intents_account_id_fkey FOREIGN KEY (account_id) REFERENCES f2a_broker_accounts(id) ON DELETE CASCADE","f2a_order_intents_broker_check CHECK (((broker)::text = ANY ((ARRAY[''ALPACA''::character varying, ''WEBULL''::character varying, ''IBKR''::character varying])::text[])))","f2a_order_intents_client_order_id_key UNIQUE (client_order_id)","f2a_order_intents_contracts_count_check CHECK ((contracts_count > 0))","f2a_order_intents_order_action_check CHECK (((order_action)::text = ANY ((ARRAY[''SELL_TO_OPEN''::character varying, ''BUY_TO_CLOSE''::character varying, ''BUY''::character varying, ''SELL''::character varying])::text[])))","f2a_order_intents_order_type_check CHECK (((order_type)::text = ANY ((ARRAY[''LIMIT''::character varying, ''MARKET''::character varying])::text[])))","f2a_order_intents_pkey PRIMARY KEY (id)","f2a_order_intents_required_collateral_cents_check CHECK ((required_collateral_cents >= 0))","f2a_order_intents_required_shares_check CHECK ((required_shares >= 0))","f2a_order_intents_status_check CHECK (((status)::text = ANY ((ARRAY[''CREATED''::character varying, ''SUBMITTED''::character varying, ''ACCEPTED''::character varying, ''FILLED''::character varying, ''UNKNOWN''::character varying, ''REJECTED''::character varying, ''CANCELLED''::character varying])::text[])))","f2a_order_intents_strategy_type_check CHECK (((strategy_type)::text = ANY ((ARRAY[''CASH_SECURED_PUT''::character varying, ''COVERED_CALL''::character varying, ''SPOT_STOCK''::character varying])::text[])))","f2a_order_intents_strike_cents_check CHECK ((strike_cents >= 0))"],"indexes":["f2a_order_intents_client_order_id_key CREATE UNIQUE INDEX f2a_order_intents_client_order_id_key ON public.f2a_order_intents USING btree (client_order_id)","f2a_order_intents_pkey CREATE UNIQUE INDEX f2a_order_intents_pkey ON public.f2a_order_intents USING btree (id)","idx_f2a_order_intents_account CREATE INDEX idx_f2a_order_intents_account ON public.f2a_order_intents USING btree (account_id)","idx_f2a_order_intents_status CREATE INDEX idx_f2a_order_intents_status ON public.f2a_order_intents USING btree (status)"]},"f2a_sync_operations":{"columns":["operation_id uuid NOT NULL DEFAULT gen_random_uuid()","operation_type text NOT NULL","global_user_id uuid NULL","idempotency_key text NOT NULL","entity_version bigint NULL DEFAULT 1","revision bigint NULL DEFAULT 1","local_state text NOT NULL DEFAULT ''COMPLETED''::text","peer_evidence jsonb NULL","created_at timestamp with time zone NOT NULL DEFAULT now()","updated_at timestamp with time zone NOT NULL DEFAULT now()"],"constraints":["f2a_sync_operations_pkey PRIMARY KEY (operation_id)"],"indexes":["f2a_sync_operations_pkey CREATE UNIQUE INDEX f2a_sync_operations_pkey ON public.f2a_sync_operations USING btree (operation_id)"]},"f2a_users":{"columns":["id uuid NOT NULL DEFAULT gen_random_uuid()","global_user_id uuid NOT NULL","email character varying(255) NOT NULL","password_hash character varying(255) NOT NULL","role character varying(50) NOT NULL DEFAULT ''USER''::character varying","v2_admission_state text NULL DEFAULT ''ADMITTED''::text","identity_version bigint NULL DEFAULT 1","global_security_grant boolean NULL DEFAULT false","global_security_state text NULL","created_at timestamp with time zone NOT NULL DEFAULT now()","updated_at timestamp with time zone NOT NULL DEFAULT now()"],"constraints":["f2a_users_email_key UNIQUE (email)","f2a_users_pkey PRIMARY KEY (id)"],"indexes":["f2a_users_email_key CREATE UNIQUE INDEX f2a_users_email_key ON public.f2a_users USING btree (email)","f2a_users_pkey CREATE UNIQUE INDEX f2a_users_pkey ON public.f2a_users USING btree (id)","idx_f2a_users_global_user_id CREATE UNIQUE INDEX idx_f2a_users_global_user_id ON public.f2a_users USING btree (global_user_id)"]}}'::jsonb;
  semillas constant jsonb := '{"providers":["ALPACA","FINNHUB","FRED","SEC_EDGAR","TRADIER","WEBULL","YAHOO_FINANCE"],"defaults":["BARS=ALPACA","CONTRACT=ALPACA","CORPORATE_ACTIONS=FINNHUB","FUNDAMENTALS=FINNHUB","MACRO_SERIES=FRED","NEWS=ALPACA","OPTION_CHAIN=ALPACA","OPTION_VOLUME_HISTORY=ALPACA","QUOTE=ALPACA"],"catalogs":{"DATOS_DE_MERCADO":["BARS","BARS:ALPACA","CORPORATE_ACTIONS","CORPORATE_ACTIONS:FINNHUB","FUNDAMENTALS","FUNDAMENTALS:FINNHUB","FUNDAMENTALS:SEC_EDGAR","GREEKS","IV","MACRO_SERIES","MACRO_SERIES:FRED","NEWS","NEWS:ALPACA","NEWS:FINNHUB","OPTION_CHAIN","OPTION_CHAIN:ALPACA","OPTION_CHAIN:WEBULL","OPTION_CHAIN:YAHOO_FINANCE","OPTION_VOLUME_HISTORY","OPTION_VOLUME_HISTORY:ALPACA","OPTION_VOLUME_HISTORY:TRADIER","QUOTE","QUOTE:ALPACA","QUOTE:FINNHUB","QUOTE:WEBULL","QUOTE:YAHOO_FINANCE"],"INSTRUMENTOS":["CASH_SECURED_PUT","COVERED_CALL","OPTION","STOCK"],"ACCIONES_DE_ORDEN":["BUY","BUY_TO_CLOSE","OPTION","SELL","SELL_TO_OPEN","STOCK"],"ESTADOS_DE_ORDEN":["ACCEPTED","CANCELLED","CREATED","FILLED","NO_TERMINALES","REJECTED","SUBMITTED","TERMINALES","UNKNOWN"],"BROKERS":["ALPACA","GATEWAY","IBKR","TWS","WEBULL"],"MODOS":["mode1","mode2","mode3"],"CORES":["ESTRATEGIA_PROPIA","FUNDAMENTAL","INDICADORES","INSTITUCIONAL","MONTE_CARLO","NOTICIAS","TECNICO"]}}'::jsonb;
  app_tables constant text[] := ARRAY['catalog_values','catalogs','f2a_broker_account_verifications','f2a_broker_accounts','f2a_broker_credentials','f2a_market_data_defaults','f2a_market_data_providers','f2a_order_intents','f2a_sync_operations','f2a_users'];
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

UPDATE sixseven_installation.schema_migrations SET phase = 'COMPLETE' WHERE version = '1.0.0';

COMMIT;

-- Resultado: debe listar una fila con la fase COMPLETE.
SELECT version, phase FROM sixseven_installation.schema_migrations;
