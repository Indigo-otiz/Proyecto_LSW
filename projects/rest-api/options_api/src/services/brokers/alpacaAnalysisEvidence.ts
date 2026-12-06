import { AlpacaPaperBrokerAdapter } from '../../adapters/brokers/alpaca/alpacaPaperAdapter.js';
import { randomUUID } from 'node:crypto';
import { computeAlpacaCapacity, type AlpacaReads } from './alpacaCapacity.js';
import type { AccountVerificationPersistence } from './accountVerificationService.js';

type Resolve = AccountVerificationPersistence['resolveAccountCredentials'];
type Query = Parameters<Resolve>[0] & { symbol: string };
/** Lector de solo lectura de otro broker: devuelve la cuenta/posiciones/órdenes ya normalizadas, o null si no se pudo leer con certeza. */
export type NormalizedAnalysisReader = (credentials: any, accountNumber: string) => Promise<AlpacaReads | null>;
export class AnalysisEvidenceError extends Error {
  constructor(readonly status: number, readonly code: string) { super(code); }
}
/**
 * Analysis-only read snapshot. Deliberately supports complete long-equity portfolios and no open orders.
 * Unnormalized derivatives/shorts/orders block availability; this is never an order preflight.
 */
export class AlpacaAnalysisEvidenceService {
  constructor(
    private readonly resolve: Resolve,
    private readonly fetchFn: typeof fetch = fetch,
    private readonly now: () => string = () => new Date().toISOString(),
    private readonly otherReaders: Partial<Record<'IBKR' | 'WEBULL', NormalizedAnalysisReader>> = {},
  ) {}

  async read(p: Query) {
    const symbol = p.symbol.trim().toUpperCase();
    if (!/^[A-Z]{1,6}(?:\.[A-Z]{1,2})?$/.test(symbol)) throw new AnalysisEvidenceError(400, 'INVALID_SYMBOL');
    const owned = await this.resolve(p);
    if (!owned.ok) throw new AnalysisEvidenceError(owned.reason === 'ACCOUNT_NOT_OWNED' ? 404 : 503, owned.reason);
    const brokerName = owned.broker.toUpperCase();
    const other = brokerName.startsWith('IBKR') ? 'IBKR' as const : brokerName.startsWith('WEBULL') ? 'WEBULL' as const : null;
    if (other) return this.readOther(other, owned, symbol);
    if (!['ALPACA', 'ALPACA_PAPER'].includes(brokerName)) throw new AnalysisEvidenceError(422, 'ANALYSIS_BROKER_NOT_SUPPORTED');
    const adapter = new AlpacaPaperBrokerAdapter({ fetchFn: this.fetchFn });
    const get = async (path: 'account' | 'positions' | 'orders?status=open&limit=500&nested=true') => {
      const response = await adapter.readAnalysisResource({ ...owned.credentials, paper: true }, path);
      if (!response.ok) throw new AnalysisEvidenceError(503, 'BROKER_READ_UNAVAILABLE');
      return { data: await response.json() as any, observedAt: this.now() };
    };
    const [account, positions, orders] = await Promise.all([
      get('account'), get('positions'), get('orders?status=open&limit=500&nested=true'),
    ]);
    if (!account.data || String(account.data.account_number) !== owned.accountNumber || account.data.currency !== 'USD')
      throw new AnalysisEvidenceError(409, 'BROKER_IDENTITY_OR_CURRENCY_MISMATCH');
    if (!Array.isArray(positions.data) || !Array.isArray(orders.data))
      throw new AnalysisEvidenceError(503, 'INVALID_BROKER_RESPONSE');
    // [AAE-02/03/04] La lógica de capacidad vive en una función pura compartida con el preflight de órdenes (D1).
    return this.build(owned, symbol, { account: account.data, positions: positions.data, orders: orders.data }, 'ALPACA_PAPER', account.observedAt, positions.observedAt, orders.observedAt);
  }

  /** IBKR/Webull: mismas reglas conservadoras que Alpaca sobre la lectura normalizada del broker (solo lectura, solo análisis). */
  private async readOther(kind: 'IBKR' | 'WEBULL', owned: { accountId: string; accountNumber: string; credentials: any }, symbol: string) {
    const reader = this.otherReaders[kind];
    if (!reader) throw new AnalysisEvidenceError(422, 'ANALYSIS_BROKER_NOT_SUPPORTED');
    let reads: AlpacaReads | null;
    try { reads = await reader(owned.credentials, owned.accountNumber); } catch { reads = null; }
    if (!reads) throw new AnalysisEvidenceError(503, 'BROKER_READ_UNAVAILABLE');
    const at = this.now();
    if (!reads.account || reads.account.currency !== 'USD' || String(reads.account.account_number).trim().toUpperCase() !== String(owned.accountNumber).trim().toUpperCase()) throw new AnalysisEvidenceError(409, 'BROKER_IDENTITY_OR_CURRENCY_MISMATCH');
    return this.build(owned, symbol, reads, kind, at, at, at);
  }

  private build(owned: { accountId: string }, symbol: string, reads: AlpacaReads, label: string, accountAt: string, positionsAt: string, ordersAt: string) {
    const account = { observedAt: accountAt }, positions = { observedAt: positionsAt }, orders = { observedAt: ordersAt };
    const cap = computeAlpacaCapacity(reads, symbol, { normalizeOpenOptionOrders: true });
    const { limitations, obligationsKnown, freeShares, reserveCents, averageCost } = cap;
    const shares = cap.ownedShares;
    const cash = cap.cashCents !== null ? cap.cashCents / 100 : null;
    const field = <T>(value: T | null, observedAt: string, source: string) => ({ value, source, observedAt });
    const shareAt = positions.observedAt < orders.observedAt ? positions.observedAt : orders.observedAt;
    const cashAt = account.observedAt < shareAt ? account.observedAt : shareAt;
    const evidence = {
      snapshotId: randomUUID(), accountId: owned.accountId, symbol, currency: 'USD' as const,
      origin: 'CONNECTED_ACCOUNT' as const, cashBasis: 'BROKER' as const,
      availableShares: field(obligationsKnown ? freeShares : null, shareAt, `${label}_QTY_AVAILABLE`),
      averageCostPerShare: field(averageCost,
        positions.observedAt, `${label}_AVG_ENTRY_PRICE`),
      availableCash: field(obligationsKnown ? cash : null, cashAt, `MIN_${label}_CASH_AND_OPTIONS_BUYING_POWER`),
      willingToOwn: null,
    };
    return {
      evidence,
      portfolio: {
        ownedShares: shares,
        committedShares: obligationsKnown && shares !== null && freeShares !== null ? shares - freeShares : null,
        averageCostPerShare: evidence.averageCostPerShare.value,
        freeCash: evidence.availableCash.value,
        reservedForShortPuts: obligationsKnown ? reserveCents / 100 : null,
        shortCallContractsForSymbol: obligationsKnown ? cap.shortCallContracts : null,
      },
      commitments: { status: obligationsKnown ? 'COMPLETE' : 'UNAVAILABLE',
        positionsObservedAt: positions.observedAt, ordersObservedAt: orders.observedAt },
      source: `${label}_BROKER_RESPONSE`, limitations, observedAt: this.now(),
      authorization: 'ANALYSIS_ONLY_NOT_ORDER_PREFLIGHT',
    };
  }
}
