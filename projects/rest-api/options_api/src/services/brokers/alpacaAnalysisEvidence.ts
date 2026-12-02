import { AlpacaPaperBrokerAdapter } from '../../adapters/brokers/alpaca/alpacaPaperAdapter.js';
import { randomUUID } from 'node:crypto';
import { decimalStringToCents } from '@sixseven/contracts';
import type { AccountVerificationPersistence } from './accountVerificationService.js';

type Resolve = AccountVerificationPersistence['resolveAccountCredentials'];
type Query = Parameters<Resolve>[0] & { symbol: string };
export class AnalysisEvidenceError extends Error {
  constructor(readonly status: number, readonly code: string) { super(code); }
}
function numeric(value: unknown): number | null {
  if ((typeof value !== 'string' && typeof value !== 'number') || String(value).trim() === '') return null;
  const n = Number(value);
  return Number.isFinite(n) ? n : null;
}
function usdCents(value: unknown): number | null {
  if ((typeof value !== 'string' && typeof value !== 'number') || String(value).trim() === '') return null;
  try {
    const cents = decimalStringToCents(String(value));
    return Number.isSafeInteger(cents) && cents >= 0 ? cents : null;
  } catch { return null; }
}

const OCC = /^([A-Z]{1,6})(\d{2})(\d{2})(\d{2})([CP])(\d{8})$/;
interface OptionLeg { underlying: string; kind: 'C' | 'P'; strikeMilli: number; contracts: number; side: 'short' | 'long' }
/**
 * Normalizes ONLY listed equity options with an explicit side, an integer quantity and a valid OCC symbol.
 * Anything else (missing side, odd quantity, unparsable symbol) returns null and keeps blocking availability.
 */
function optionLeg(row: any): OptionLeg | null {
  if (!row || row.asset_class !== 'us_option' || (row.side !== 'short' && row.side !== 'long')) return null;
  const match = OCC.exec(String(row.symbol));
  const qty = numeric(row.qty);
  if (!match || qty === null || !Number.isSafeInteger(qty) || qty === 0) return null;
  if ((row.side === 'short') !== (qty < 0)) return null;
  const strikeMilli = Number(match[6]);
  if (!Number.isSafeInteger(strikeMilli) || strikeMilli <= 0) return null;
  return { underlying: match[1]!, kind: match[5] as 'C' | 'P', strikeMilli, contracts: Math.abs(qty), side: row.side };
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
  ) {}

  async read(p: Query) {
    const symbol = p.symbol.trim().toUpperCase();
    if (!/^[A-Z]{1,6}(?:\.[A-Z]{1,2})?$/.test(symbol)) throw new AnalysisEvidenceError(400, 'INVALID_SYMBOL');
    const owned = await this.resolve(p);
    if (!owned.ok) throw new AnalysisEvidenceError(owned.reason === 'ACCOUNT_NOT_OWNED' ? 404 : 503, owned.reason);
    if (!['ALPACA', 'ALPACA_PAPER'].includes(owned.broker.toUpperCase())) throw new AnalysisEvidenceError(422, 'ANALYSIS_BROKER_NOT_SUPPORTED');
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
    const limitations: string[] = [];
    const isLongStock = (row: any) => row && row.asset_class === 'us_equity' && row.side === 'long' && numeric(row.qty) !== null && numeric(row.qty)! >= 0;
    const legs: OptionLeg[] = [];
    let onlyKnownPositions = true;
    for (const row of positions.data) {
      if (isLongStock(row)) continue;
      const leg = optionLeg(row);
      if (leg) legs.push(leg); else onlyKnownPositions = false;
    }
    // A short call is acceptable only if the same underlying has enough long shares (never a naked call).
    const stockBy = (u: string): number => positions.data.filter((r: any) => isLongStock(r) && r.symbol === u).reduce((n: number, r: any) => n + numeric(r.qty)!, 0);
    const callContractsBy = (u: string): number => legs.filter(l => l.side === 'short' && l.kind === 'C' && l.underlying === u).reduce((n, l) => n + l.contracts, 0);
    const nakedCall = legs.some(l => l.side === 'short' && l.kind === 'C' && stockBy(l.underlying) < callContractsBy(l.underlying) * 100);
    if (nakedCall) limitations.push('UNCOVERED_SHORT_CALL');
    const onlyLongStocks = onlyKnownPositions && !nakedCall;
    // Cash-secured reserve of every short put (strike x 100 x contracts) in integer cents. Long options hedge nothing here.
    const reserveCents = legs.filter(l => l.side === 'short' && l.kind === 'P').reduce((n, l) => n + l.strikeMilli * l.contracts * 10, 0);
    const noOrders = orders.data.length === 0;
    const obligationsKnown = onlyLongStocks && noOrders;
    if (!onlyKnownPositions) limitations.push('SHORT_OR_NON_EQUITY_OBLIGATIONS_NOT_NORMALIZED');
    if (reserveCents > 0) limitations.push('CASH_NET_OF_SHORT_PUT_COLLATERAL');
    if (legs.some(l => l.side === 'long')) limitations.push('LONG_OPTIONS_NOT_USED_AS_HEDGE');
    if (!noOrders) limitations.push(orders.data.length >= 500 ? 'OPEN_ORDER_COVERAGE_INCOMPLETE' : 'OPEN_ORDER_COMMITMENTS_NOT_NORMALIZED');
    const selected = positions.data.filter((row: any) => row && row.asset_class === 'us_equity' && row.symbol === symbol);
    const quantitiesKnown = selected.every((row: any) => row.side === 'long' && numeric(row.qty) !== null && numeric(row.qty)! >= 0);
    let shares: number | null = quantitiesKnown ? selected.reduce((sum: number, row: any) => sum + numeric(row.qty)!, 0) : null;
    if (shares !== null && !Number.isFinite(shares)) shares = null;
    // qty is ownership; ONLY qty_available proves availability. Never use qty as its fallback.
    const availableKnown = quantitiesKnown && selected.every((row: any) =>
      numeric(row.qty_available) !== null && numeric(row.qty_available)! >= 0 && numeric(row.qty_available)! <= numeric(row.qty)!);
    let freeShares: number | null = availableKnown
      ? selected.reduce((sum: number, row: any) => sum + numeric(row.qty_available)!, 0) : null;
    if (freeShares !== null && !Number.isFinite(freeShares)) freeShares = null;
    // Shares already promised to short calls of this underlying are not free, even if qty_available does not show it.
    if (freeShares !== null && shares !== null) freeShares = Math.min(freeShares, Math.max(0, shares - callContractsBy(symbol) * 100));
    if (!availableKnown) limitations.push('SHARE_AVAILABILITY_QTY_AVAILABLE_NOT_PROVIDED');
    const costKnown = shares !== null && shares > 0 && selected.every((row: any) =>
      numeric(row.avg_entry_price) !== null && numeric(row.avg_entry_price)! >= 0);
    const averageCost = costKnown
      ? selected.reduce((sum: number, row: any) => sum + numeric(row.qty)! * numeric(row.avg_entry_price)!, 0) / shares! : null;
    if (averageCost === null || !Number.isFinite(averageCost)) limitations.push('AVERAGE_COST_NOT_PROVIDED_FOR_SYMBOL');
    const cashCents = usdCents(account.data.cash);
    const optionCents = usdCents(account.data.options_buying_power);
    // options_buying_power already nets the broker collateral view while cash does not: only cash is reduced by the
    // short-put reserve, so nothing is counted twice. Never negative.
    const cash = cashCents !== null && optionCents !== null ? Math.max(0, Math.min(cashCents - reserveCents, optionCents)) / 100 : null;
    if (cashCents === null) limitations.push('NONNEGATIVE_USD_CASH_NOT_VERIFIED');
    if (optionCents === null) limitations.push('OPTIONS_BUYING_POWER_NOT_PROVIDED');
    const field = <T>(value: T | null, observedAt: string, source: string) => ({ value, source, observedAt });
    const shareAt = positions.observedAt < orders.observedAt ? positions.observedAt : orders.observedAt;
    const cashAt = account.observedAt < shareAt ? account.observedAt : shareAt;
    const evidence = {
      snapshotId: randomUUID(), accountId: owned.accountId, symbol, currency: 'USD' as const,
      origin: 'CONNECTED_ACCOUNT' as const, cashBasis: 'BROKER' as const,
      availableShares: field(obligationsKnown ? freeShares : null, shareAt, 'ALPACA_PAPER_QTY_AVAILABLE'),
      averageCostPerShare: field(averageCost !== null && Number.isFinite(averageCost) ? averageCost : null,
        positions.observedAt, 'ALPACA_PAPER_AVG_ENTRY_PRICE'),
      availableCash: field(obligationsKnown ? cash : null, cashAt, 'MIN_ALPACA_PAPER_CASH_AND_OPTIONS_BUYING_POWER'),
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
        shortCallContractsForSymbol: obligationsKnown ? callContractsBy(symbol) : null,
      },
      commitments: { status: obligationsKnown ? 'COMPLETE' : 'UNAVAILABLE',
        positionsObservedAt: positions.observedAt, ordersObservedAt: orders.observedAt },
      source: 'ALPACA_PAPER_BROKER_RESPONSE', limitations, observedAt: this.now(),
      authorization: 'ANALYSIS_ONLY_NOT_ORDER_PREFLIGHT',
    };
  }
}
