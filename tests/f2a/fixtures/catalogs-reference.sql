-- Test-only DDL copied verbatim from the supplied catalogs-supabase-postgres.md, DDL section.
-- Source SHA256: dddfcbeedbfe4656830db8bbf21dc37934d08a21b417ffa764fa5e675c2eecf1
-- Not a migration, installer contribution, or claim about the remote schema.
CREATE TABLE catalogs (
  id          UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  key         TEXT NOT NULL UNIQUE,
  label       TEXT NOT NULL,
  description TEXT,
  collection  TEXT NOT NULL,
  section     TEXT,
  sequence    INTEGER NOT NULL DEFAULT 0,
  image_url   TEXT,
  route       TEXT,
  active      BOOLEAN NOT NULL DEFAULT TRUE,
  deleted_at  TIMESTAMPTZ,
  created_at  TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at  TIMESTAMPTZ NOT NULL DEFAULT now(),
  created_by  TEXT,
  updated_by  TEXT
);

CREATE TABLE catalog_values (
  id          UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  catalog_id  UUID NOT NULL REFERENCES catalogs(id) ON DELETE CASCADE,
  parent_id   UUID REFERENCES catalog_values(id) ON DELETE CASCADE,
  code        TEXT NOT NULL,
  value       TEXT NOT NULL,
  alias       TEXT,
  sequence    INTEGER NOT NULL DEFAULT 0,
  image_url   TEXT,
  description TEXT,
  active      BOOLEAN NOT NULL DEFAULT TRUE,
  deleted_at  TIMESTAMPTZ,
  created_at  TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at  TIMESTAMPTZ NOT NULL DEFAULT now(),
  created_by  TEXT,
  updated_by  TEXT,
  CONSTRAINT catalog_values_code_scope UNIQUE (catalog_id, parent_id, code),
  CONSTRAINT catalog_values_seq_scope UNIQUE (catalog_id, parent_id, sequence)
);

CREATE INDEX idx_catalog_values_catalog ON catalog_values (catalog_id);
CREATE INDEX idx_catalog_values_parent  ON catalog_values (parent_id);
