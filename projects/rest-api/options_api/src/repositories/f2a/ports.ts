import type {
  BrokerOrderIntent,
  CashLedgerEntry,
  OrderIntentStatus,
  SupportedBroker,
  SimulationSnapshot,
} from '@sixseven/contracts';


/** Procedencia del efectivo: solo BROKER es efectivo verificado del broker; ausente se interpreta DEFAULT. */
export type CashSource = 'BROKER' | 'PLATFORM_LEDGER' | 'DEFAULT';

export interface BrokerAccountRecord {
  id: string;
  userId: string;
  broker: SupportedBroker;
  accountNumber: string;
  environment: 'PAPER';
  totalCashCents: number;
  reservedCollateralCents: number;
  availableFreeCashCents: number;
  isActive: boolean;
  cashSource?: CashSource | undefined;
  datastore?: 'POSTGRES_SUPABASE' | 'MONGODB' | undefined;
  ownerEmail?: string | undefined;
}

export interface F2AOrderIntentRepositoryPort {
  create(intent: BrokerOrderIntent): Promise<BrokerOrderIntent>;
  findByClientOrderId(clientOrderId: string): Promise<BrokerOrderIntent | null>;
  findIntentById(id: string): Promise<BrokerOrderIntent | null>;
  updateStatus(
    id: string,
    status: OrderIntentStatus,
    updates?: Partial<BrokerOrderIntent>
  ): Promise<BrokerOrderIntent>;
  listByAccount(accountId: string): Promise<BrokerOrderIntent[]>;
}

export interface F2ACashRepositoryPort {
  getAccountCash(
    accountId: string
  ): Promise<{ totalCashCents: number; reservedCollateralCents: number; availableFreeCashCents: number } | null>;
  reserveCash(accountId: string, amountCents: number): Promise<boolean>;
  releaseCash(accountId: string, amountCents: number): Promise<boolean>;
  creditCash(accountId: string, amountCents: number): Promise<boolean>;
  debitCash(accountId: string, amountCents: number): Promise<boolean>;
  recordLedgerEntry(entry: CashLedgerEntry): Promise<CashLedgerEntry>;
  listLedgerEntries(accountId: string): Promise<CashLedgerEntry[]>;
}

export interface F2AAccountRepositoryPort {
  findAccountById(id: string): Promise<BrokerAccountRecord | null>;
  findByAccountNumber(broker: SupportedBroker, accountNumber: string): Promise<BrokerAccountRecord | null>;
  save(account: BrokerAccountRecord): Promise<BrokerAccountRecord>;
}

export interface F2ASimulationRepositoryPort {
  saveSnapshot(snapshot: SimulationSnapshot): Promise<SimulationSnapshot>;
  findById(id: string): Promise<SimulationSnapshot | null>;
  listByOwner(ownerRef: string): Promise<SimulationSnapshot[]>;
}

export interface F2ABilateralSessionRepositoryPort {
  createSession(session: import('@sixseven/contracts').BilateralSession): Promise<import('@sixseven/contracts').BilateralSession>;
  findSessionById(sessionId: string): Promise<import('@sixseven/contracts').BilateralSession | null>;
  findByToken(token: string): Promise<import('@sixseven/contracts').BilateralSession | null>;
  invalidateSession(sessionId: string): Promise<boolean>;
}

export interface LifecycleEventRecord {
  id: string;
  orderIntentId?: string | undefined;
  occSymbol: string;
  strategyType: 'CASH_SECURED_PUT' | 'COVERED_CALL';
  eventType: 'EXPIRED_WORTHLESS' | 'ASSIGNED_STOCK' | 'EXERCISED';
  strikePriceCents: number;
  spotPriceCents: number;
  sharesTransferred: number;
  totalCashExchangedCents: number;
  effectiveCostBasisPerShareCents: number;
  realizedPnlCents: number;
  createdAt: string;
}

export interface F2ALifecycleRepositoryPort {
  recordEvent(event: LifecycleEventRecord): Promise<LifecycleEventRecord>;
  listEvents(orderIntentId?: string): Promise<LifecycleEventRecord[]>;
}


