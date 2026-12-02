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
