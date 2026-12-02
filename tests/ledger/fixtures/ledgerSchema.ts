// ESQUEMA DEL LIBRO COMO FIXTURE DE PRUEBA (decisión del responsable, opción X). No es una migración: solo se aplica desde las pruebas a
// almacenes locales desechables. El manifiesto `operativo-caja` llegará con M1 en un ciclo de acreditación posterior, y entonces se
// verificará fixture = manifiesto. Las dependencias (usuarios, cuentas, journal) salen de los manifiestos existentes, en solo lectura.
import { manifestStatements } from '../../journal/localStores.js';

export const LEDGER_TABLE = 'f2a_cash_ledger';

export const LEDGER_DDL = `CREATE TABLE public.f2a_cash_ledger (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  account_id uuid NOT NULL REFERENCES public.f2a_broker_accounts(id) ON DELETE CASCADE,
  owner_ref varchar(255) NOT NULL,
  seq bigint NOT NULL CHECK (seq >= 1),
  movement_type varchar(50) NOT NULL,
  amount_cents bigint NOT NULL,
  balance_after_cents bigint NOT NULL CHECK (balance_after_cents >= 0),
  reserved_after_cents bigint NOT NULL CHECK (reserved_after_cents >= 0),
  reference_type varchar(50) NOT NULL,
  reference_id varchar(100) NOT NULL,
  related_reference varchar(100),
  actor varchar(255),
  payload_hash text NOT NULL,
  description varchar(255) NOT NULL DEFAULT '',
  created_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT f2a_cash_ledger_seq_key UNIQUE (account_id, seq),
  CONSTRAINT f2a_cash_ledger_natural_key UNIQUE (account_id, movement_type, reference_type, reference_id)
)`;

/** Dependencias de los manifiestos existentes (identidad, cuentas, journal) más el libro de la fixture. */
export const ledgerStatements = (): string[] => [...manifestStatements(), LEDGER_DDL];

export const LEDGER_MONGO_COLLECTION = 'cashLedger';
export const LEDGER_MONGO_INDEXES: Array<{ name: string; key: Record<string, 1>; unique: true }> = [
  { name: 'ux_ledger_account_seq', key: { accountId: 1, seq: 1 }, unique: true },
  { name: 'ux_ledger_natural_key', key: { accountId: 1, movementType: 1, referenceType: 1, referenceId: 1 }, unique: true },
];
