-- Test-only excerpt, verbatim from 002_v2_f2a_evolution.sql, tables in section 5.
-- Source SHA256: 8e7b3b44bc694d07b4cce2f60b035bac29b1bc11efc37242eacf736c037095a5
-- Versioned V2 reference; not evidence of any remote Supabase schema. No production seeds.
CREATE TABLE IF NOT EXISTS public.f2a_market_data_providers (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  code VARCHAR(50) NOT NULL UNIQUE, -- 'WEBULL', 'ALPACA', 'YAHOO_FINANCE'
  display_name VARCHAR(100) NOT NULL,
  enabled BOOLEAN NOT NULL DEFAULT TRUE,
  adapter_key VARCHAR(50) NOT NULL,
  capabilities JSONB NOT NULL, -- ["OPTION_CHAIN", "QUOTE", ...]
  revision BIGINT NOT NULL DEFAULT 1
);

CREATE TABLE IF NOT EXISTS public.f2a_market_data_defaults (
  capability VARCHAR(50) PRIMARY KEY, -- 'OPTION_CHAIN', 'QUOTE'
  provider_id UUID NOT NULL REFERENCES public.f2a_market_data_providers(id),
  revision BIGINT NOT NULL DEFAULT 1
);


CREATE ROLE market_test_writer NOLOGIN;
CREATE ROLE market_test_denied NOLOGIN;
GRANT USAGE ON SCHEMA public TO market_test_writer, market_test_denied;
GRANT SELECT, INSERT, UPDATE, DELETE ON public.f2a_market_data_providers, public.f2a_market_data_defaults TO market_test_writer;
