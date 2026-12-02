// Fixtures SOLO DE PRUEBAS de esquemas heredados (D-8b): reproducen únicamente las condiciones estructurales que ejercitan N1 y N2
// (tablas `f2a_users`, `f2a_broker_accounts` y `f2a_order_intents` tal como las definían las migraciones 001 y 002). No son migraciones, no
// forman parte de las estructuras de instalación del producto y no se aplican nunca sobre un destino no desechable.

/** Esquema de la migración 001: el diario sin `revision`, `request_hash` ni `sync_status`, con estados CREATED…CANCELLED. */
export const LEGACY_001_JOURNAL_SCHEMA = `
CREATE TABLE f2a_users (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    global_user_id UUID NOT NULL,
    email VARCHAR(255) NOT NULL UNIQUE,
    password_hash VARCHAR(255) NOT NULL,
    role VARCHAR(50) NOT NULL DEFAULT 'USER',
    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX idx_f2a_users_global_user_id ON f2a_users(global_user_id);

CREATE TABLE f2a_broker_accounts (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    user_id UUID NOT NULL REFERENCES f2a_users(id) ON DELETE CASCADE,
    broker VARCHAR(50) NOT NULL CHECK (broker IN ('ALPACA', 'WEBULL', 'IBKR')),
    account_number VARCHAR(100) NOT NULL,
    environment VARCHAR(20) NOT NULL DEFAULT 'PAPER' CHECK (environment IN ('PAPER')),
    total_cash_cents BIGINT NOT NULL DEFAULT 0 CHECK (total_cash_cents >= 0),
    reserved_collateral_cents BIGINT NOT NULL DEFAULT 0 CHECK (reserved_collateral_cents >= 0),
    credentials_encrypted TEXT,
    is_active BOOLEAN NOT NULL DEFAULT TRUE,
    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    CONSTRAINT uq_broker_account_number UNIQUE (broker, account_number)
);

CREATE INDEX idx_f2a_broker_accounts_user ON f2a_broker_accounts(user_id);

CREATE TABLE f2a_order_intents (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    client_order_id VARCHAR(64) NOT NULL UNIQUE,
    account_id UUID NOT NULL REFERENCES f2a_broker_accounts(id) ON DELETE CASCADE,
    owner_ref VARCHAR(255) NOT NULL,
    broker VARCHAR(50) NOT NULL CHECK (broker IN ('ALPACA', 'WEBULL', 'IBKR')),
    strategy_type VARCHAR(50) NOT NULL CHECK (strategy_type IN ('CASH_SECURED_PUT', 'COVERED_CALL')),
    symbol VARCHAR(20) NOT NULL,
    option_symbol VARCHAR(50) NOT NULL,
    order_action VARCHAR(50) NOT NULL CHECK (order_action IN ('SELL_TO_OPEN', 'BUY_TO_CLOSE')),
    contracts_count INTEGER NOT NULL CHECK (contracts_count > 0),
    strike_cents BIGINT NOT NULL CHECK (strike_cents > 0),
    limit_price_cents BIGINT,
    order_type VARCHAR(20) NOT NULL DEFAULT 'LIMIT' CHECK (order_type IN ('LIMIT', 'MARKET')),
    required_collateral_cents BIGINT NOT NULL DEFAULT 0 CHECK (required_collateral_cents >= 0),
    required_shares INTEGER NOT NULL DEFAULT 0 CHECK (required_shares >= 0),
    status VARCHAR(30) NOT NULL DEFAULT 'CREATED' CHECK (status IN ('CREATED', 'SUBMITTED', 'ACCEPTED', 'FILLED', 'UNKNOWN', 'REJECTED', 'CANCELLED')),
    broker_order_id VARCHAR(100),
    filled_quantity INTEGER NOT NULL DEFAULT 0 CHECK (filled_quantity >= 0),
    filled_avg_price_cents BIGINT,
    last_error_message TEXT,
    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX idx_f2a_order_intents_account ON f2a_order_intents(account_id);
CREATE INDEX idx_f2a_order_intents_status ON f2a_order_intents(status);
`;

/** Esquema de la migración 002: el diario con columnas de revisión y hash, pero con un CHECK de estados distinto del contrato vigente. */
export const LEGACY_002_JOURNAL_SCHEMA = `
CREATE TABLE public.f2a_users (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  global_user_id UUID NOT NULL,
  email VARCHAR(255) NOT NULL UNIQUE,
  password_hash VARCHAR(255) NOT NULL,
  role VARCHAR(50) NOT NULL DEFAULT 'USER',
  v2_admission_state TEXT NULL DEFAULT 'ADMITTED',
  identity_version BIGINT NULL DEFAULT 1,
  global_security_grant BOOLEAN DEFAULT false,
  global_security_state TEXT NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE UNIQUE INDEX idx_f2a_users_global_user_id 
  ON public.f2a_users (global_user_id);


CREATE TABLE public.f2a_broker_accounts (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id UUID NOT NULL REFERENCES public.f2a_users(id) ON DELETE CASCADE,
  global_user_id UUID,
  broker VARCHAR(50) NOT NULL CHECK (broker IN ('ALPACA', 'WEBULL', 'IBKR')),
  account_number VARCHAR(100) NOT NULL,
  environment VARCHAR(20) NOT NULL DEFAULT 'PAPER' CHECK (environment IN ('PAPER')),
  alias VARCHAR(100) DEFAULT 'Cuenta Paper Principal',
  total_cash_cents BIGINT NOT NULL DEFAULT 0 CHECK (total_cash_cents >= 0),
  reserved_collateral_cents BIGINT NOT NULL DEFAULT 0 CHECK (reserved_collateral_cents >= 0),
  credentials_encrypted TEXT,
  execution_gate VARCHAR(50) NOT NULL DEFAULT 'UNLOCKED', -- 'BLOCKED_UNKNOWN' si circuit-breaker
  is_active BOOLEAN NOT NULL DEFAULT TRUE,
  revision BIGINT NOT NULL DEFAULT 1,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  CONSTRAINT uq_f2a_broker_account_number UNIQUE (broker, account_number)
);

CREATE INDEX idx_f2a_broker_accounts_user ON public.f2a_broker_accounts(user_id);

CREATE TABLE public.f2a_order_intents (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  client_order_id VARCHAR(64) NOT NULL UNIQUE,
  account_id UUID NOT NULL REFERENCES public.f2a_broker_accounts(id) ON DELETE CASCADE,
  owner_ref VARCHAR(255) NOT NULL,
  broker VARCHAR(50) NOT NULL CHECK (broker IN ('ALPACA', 'WEBULL', 'IBKR')),
  strategy_type VARCHAR(50) NOT NULL CHECK (strategy_type IN ('CASH_SECURED_PUT', 'COVERED_CALL')),
  symbol VARCHAR(20) NOT NULL,
  option_symbol VARCHAR(50) NOT NULL,
  order_action VARCHAR(50) NOT NULL CHECK (order_action IN ('SELL_TO_OPEN', 'BUY_TO_CLOSE')),
  contracts_count INTEGER NOT NULL CHECK (contracts_count > 0),
  strike_cents BIGINT NOT NULL CHECK (strike_cents > 0),
  limit_price_cents BIGINT,
  order_type VARCHAR(20) NOT NULL DEFAULT 'LIMIT' CHECK (order_type IN ('LIMIT', 'MARKET')),
  required_collateral_cents BIGINT NOT NULL DEFAULT 0 CHECK (required_collateral_cents >= 0),
  required_shares INTEGER NOT NULL DEFAULT 0 CHECK (required_shares >= 0),
  status VARCHAR(50) NOT NULL DEFAULT 'DRAFT' CHECK (status IN (
    'DRAFT', 'PREFLIGHT_PASS', 'PENDING_BROKER', 'FILLED', 'REJECTED', 'UNKNOWN_CIRCUIT_BROKEN'
  )),
  sync_status VARCHAR(50) NOT NULL DEFAULT 'PENDING',
  broker_order_id VARCHAR(100),
  filled_quantity NUMERIC(28,8) DEFAULT 0,
  filled_avg_price_cents BIGINT,
  last_error_message TEXT,
  request_snapshot JSONB,
  request_hash TEXT,
  revision BIGINT NOT NULL DEFAULT 1,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX idx_f2a_order_intents_account ON public.f2a_order_intents(account_id);
CREATE INDEX idx_f2a_order_intents_status ON public.f2a_order_intents(status);
`;
