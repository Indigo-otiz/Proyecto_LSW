import { ledgerStatements } from '../../ledger/fixtures/ledgerSchema.js';
// Fixtures exclusivamente locales desechables. No forman parte del instalador ni alteran su codeHash.
export const FILL_TABLE = 'f2a_broker_fills';
export const FILL_DDL = `CREATE TABLE public.f2a_broker_fills (
 id uuid PRIMARY KEY, account_id uuid NOT NULL REFERENCES f2a_broker_accounts(id), intent_id uuid NOT NULL REFERENCES f2a_order_intents(id),
 owner_ref varchar(255) NOT NULL, instrument varchar(10) NOT NULL CHECK(instrument='OPTION'),
 broker varchar(100) NOT NULL, broker_order_id varchar(100) NOT NULL, exec_id varchar(100),
 cumulative_qty bigint NOT NULL CHECK(cumulative_qty>0), cumulative_notional_cents bigint NOT NULL CHECK(cumulative_notional_cents>0),
 increment_qty bigint NOT NULL CHECK(increment_qty>0), increment_notional_cents bigint NOT NULL CHECK(increment_notional_cents>0),
 fill_seq bigint NOT NULL CHECK(fill_seq>0), natural_key text NOT NULL, payload_hash text NOT NULL,
 revision bigint NOT NULL DEFAULT 1 CHECK(revision IN (1,2)), applied boolean NOT NULL DEFAULT false,
 created_at timestamptz NOT NULL, applied_at timestamptz,
 UNIQUE(account_id,broker,broker_order_id,fill_seq), UNIQUE(account_id,broker,broker_order_id,cumulative_qty)
)`;
export const fillStatements = () => [...ledgerStatements(), FILL_DDL,
 `CREATE UNIQUE INDEX ux_fills_exec ON f2a_broker_fills(account_id,broker,exec_id) WHERE exec_id IS NOT NULL`,
 `CREATE INDEX ix_fills_pending ON f2a_broker_fills(account_id,owner_ref,applied,id)`,
 `CREATE INDEX ix_ledger_related ON f2a_cash_ledger(account_id,owner_ref,related_reference,seq)`];
export const FILL_MONGO_INDEXES = [
 {name:'ux_fill_seq',key:{accountId:1,broker:1,brokerOrderId:1,fillSeq:1},unique:true},
 {name:'ux_fill_cumulative',key:{accountId:1,broker:1,brokerOrderId:1,cumulativeQty:1},unique:true},
 {name:'ux_fill_exec',key:{accountId:1,broker:1,execId:1},unique:true,partialFilterExpression:{execId:{$type:'string'}}},
 {name:'ix_fill_pending',key:{accountId:1,ownerRef:1,applied:1,_id:1}},
] as const;
