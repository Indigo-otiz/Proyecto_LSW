import type {
  BrokerOrderIntent,
  CashLedgerEntry,
  OrderIntentStatus,
  SupportedBroker,
  SimulationSnapshot,
} from '@sixseven/contracts';
import type {
  BrokerAccountRecord,
  F2AOrderIntentRepositoryPort,
  F2ACashRepositoryPort,
  F2AAccountRepositoryPort,
  F2ASimulationRepositoryPort,
  F2ABilateralSessionRepositoryPort,
  F2ALifecycleRepositoryPort,
  LifecycleEventRecord,
} from './ports.js';
import type { BilateralSession } from '@sixseven/contracts';

export class InMemoryF2ARepository
  implements
    F2AOrderIntentRepositoryPort,
    F2ACashRepositoryPort,
    F2AAccountRepositoryPort,
    F2ASimulationRepositoryPort,
    F2ABilateralSessionRepositoryPort,
    F2ALifecycleRepositoryPort
{
  private readonly accounts = new Map<string, BrokerAccountRecord>();
  private readonly orderIntents = new Map<string, BrokerOrderIntent>();
  private readonly clientOrderIndex = new Map<string, string>();
  private readonly ledger = new Map<string, CashLedgerEntry[]>();
  private readonly simulations = new Map<string, SimulationSnapshot>();
  private readonly bilateralSessions = new Map<string, BilateralSession>();
  private readonly tokenSessionIndex = new Map<string, string>();
  private readonly lifecycleEvents: LifecycleEventRecord[] = [];

  // Accounts
  async findAccountById(id: string): Promise<BrokerAccountRecord | null> {
    const acc = this.accounts.get(id);
    if (acc) return { ...acc };
    for (const a of this.accounts.values()) {
      if (a.accountNumber === id) {
        return { ...a };
      }
    }
    return null;
  }

  async findByAccountNumber(
    broker: SupportedBroker,
    accountNumber: string
  ): Promise<BrokerAccountRecord | null> {
    for (const acc of this.accounts.values()) {
      if (acc.broker === broker && acc.accountNumber === accountNumber) {
        return { ...acc };
      }
    }
    return null;
  }

  async save(account: BrokerAccountRecord): Promise<BrokerAccountRecord> {
    const copy = { ...account };
    copy.availableFreeCashCents = Math.max(0, copy.totalCashCents - copy.reservedCollateralCents);
    this.accounts.set(copy.id, copy);
    return { ...copy };
  }

  // Order Intents
  async create(intent: BrokerOrderIntent): Promise<BrokerOrderIntent> {
    if (this.clientOrderIndex.has(intent.clientOrderId)) {
      throw new Error(`Duplicate clientOrderId: ${intent.clientOrderId}`);
    }
    const copy = { ...intent };
    this.orderIntents.set(copy.id, copy);
    this.clientOrderIndex.set(copy.clientOrderId, copy.id);
    return { ...copy };
  }

  async findByClientOrderId(clientOrderId: string): Promise<BrokerOrderIntent | null> {
    const id = this.clientOrderIndex.get(clientOrderId);
    if (!id) return null;
    const intent = this.orderIntents.get(id);
    return intent ? { ...intent } : null;
  }

  async findIntentById(id: string): Promise<BrokerOrderIntent | null> {
    const intent = this.orderIntents.get(id);
    return intent ? { ...intent } : null;
  }

  async updateStatus(
    id: string,
    status: OrderIntentStatus,
    updates?: Partial<BrokerOrderIntent>
  ): Promise<BrokerOrderIntent> {
    const existing = this.orderIntents.get(id);
    if (!existing) {
      throw new Error(`Order intent with id ${id} not found`);
    }
    const updated: BrokerOrderIntent = {
      ...existing,
      ...updates,
      status,
      updatedAt: new Date().toISOString(),
    };
    this.orderIntents.set(id, updated);
    return { ...updated };
  }

  async listByAccount(accountId: string): Promise<BrokerOrderIntent[]> {
    const list: BrokerOrderIntent[] = [];
    for (const intent of this.orderIntents.values()) {
      if (intent.accountId === accountId) {
        list.push({ ...intent });
      }
    }
    return list;
  }

  // Cash & Ledger
  async getAccountCash(
    accountId: string
  ): Promise<{ totalCashCents: number; reservedCollateralCents: number; availableFreeCashCents: number } | null> {
    const acc = this.accounts.get(accountId);
    if (!acc) return null;
    return {
      totalCashCents: acc.totalCashCents,
      reservedCollateralCents: acc.reservedCollateralCents,
      availableFreeCashCents: acc.availableFreeCashCents,
    };
  }

  async reserveCash(accountId: string, amountCents: number): Promise<boolean> {
    const acc = this.accounts.get(accountId);
    if (!acc) return false;
    if (acc.availableFreeCashCents < amountCents) return false;

    acc.reservedCollateralCents += amountCents;
    acc.availableFreeCashCents = Math.max(0, acc.totalCashCents - acc.reservedCollateralCents);
    return true;
  }

  async releaseCash(accountId: string, amountCents: number): Promise<boolean> {
    const acc = this.accounts.get(accountId);
    if (!acc) return false;

    acc.reservedCollateralCents = Math.max(0, acc.reservedCollateralCents - amountCents);
    acc.availableFreeCashCents = Math.max(0, acc.totalCashCents - acc.reservedCollateralCents);
    return true;
  }

  async creditCash(accountId: string, amountCents: number): Promise<boolean> {
    const acc = this.accounts.get(accountId);
    if (!acc) return false;
    acc.totalCashCents += amountCents;
    acc.availableFreeCashCents = Math.max(0, acc.totalCashCents - acc.reservedCollateralCents);
    return true;
  }

  async debitCash(accountId: string, amountCents: number): Promise<boolean> {
    const acc = this.accounts.get(accountId);
    if (!acc) return false;
    if (acc.availableFreeCashCents < amountCents) return false;
    acc.totalCashCents -= amountCents;
    acc.availableFreeCashCents = Math.max(0, acc.totalCashCents - acc.reservedCollateralCents);
    return true;
  }

  async recordLedgerEntry(entry: CashLedgerEntry): Promise<CashLedgerEntry> {
    const list = this.ledger.get(entry.accountId) ?? [];
    const copy = { ...entry };
    list.push(copy);
    this.ledger.set(entry.accountId, list);
    return { ...copy };
  }

  async listLedgerEntries(accountId: string): Promise<CashLedgerEntry[]> {
    const list = this.ledger.get(accountId) ?? [];
    return list.map(e => ({ ...e }));
  }

  // Simulations
  async saveSnapshot(snapshot: SimulationSnapshot): Promise<SimulationSnapshot> {
    const copy = { ...snapshot };
    this.simulations.set(copy.id, copy);
    return { ...copy };
  }

  async findById(id: string): Promise<SimulationSnapshot | null> {
    const snap = this.simulations.get(id);
    return snap ? { ...snap } : null;
  }

  async listByOwner(ownerRef: string): Promise<SimulationSnapshot[]> {
    const list: SimulationSnapshot[] = [];
    for (const snap of this.simulations.values()) {
      if (snap.ownerRef === ownerRef) {
        list.push({ ...snap });
      }
    }
    return list;
  }

  // Bilateral Sessions (MongoDB paired store)
  async createSession(session: BilateralSession): Promise<BilateralSession> {
    const copy = { ...session };
    this.bilateralSessions.set(copy.sessionId, copy);
    this.tokenSessionIndex.set(copy.bilateralToken, copy.sessionId);
    return { ...copy };
  }

  async findSessionById(sessionId: string): Promise<BilateralSession | null> {
    const s = this.bilateralSessions.get(sessionId);
    return s ? { ...s } : null;
  }

  async findByToken(token: string): Promise<BilateralSession | null> {
    const id = this.tokenSessionIndex.get(token);
    if (!id) return null;
    return this.findSessionById(id);
  }

  async invalidateSession(sessionId: string): Promise<boolean> {
    const s = this.bilateralSessions.get(sessionId);
    if (!s) return false;
    s.isActive = false;
    this.bilateralSessions.set(sessionId, s);
    return true;
  }

  // Lifecycle Events
  async recordEvent(event: LifecycleEventRecord): Promise<LifecycleEventRecord> {
    const copy = { ...event };
    this.lifecycleEvents.push(copy);
    return { ...copy };
  }

  async listEvents(orderIntentId?: string): Promise<LifecycleEventRecord[]> {
    if (!orderIntentId) {
      return this.lifecycleEvents.map(e => ({ ...e }));
    }
    return this.lifecycleEvents.filter(e => e.orderIntentId === orderIntentId).map(e => ({ ...e }));
  }
}


