import { decimalStringToCents } from '@sixseven/contracts';

/**
 * Capacidad de una cuenta Alpaca PAPER a partir de sus lecturas de `account`, `positions` y órdenes abiertas
 * (`[AAE-02]`, `[AAE-03]`, `[AAE-04]`). Función PURA compartida por el lector de evidencia de análisis y por el preflight
 * de órdenes (v2-ordenes-paper-desde-modos, D1, `[BRK-07]`): misma lógica, sin I/O ni reloj.
 *
 * - CSP: efectivo neto del colateral de los puts cortos, acotado por el poder de compra de opciones; nunca negativo.
 * - CC: acciones libres según `qty_available`, nunca la cantidad total, descontando las prometidas a calls cortos.
 * - Una orden abierta, una posición no normalizada o un call corto descubierto dejan las obligaciones sin conocer: la
 *   capacidad no es verificable (`obligationsKnown = false`).
 */
export interface AlpacaReads { account: any; positions: unknown; orders: unknown }

export interface AlpacaCapacity {
  /** Efectivo utilizable para CSP en centavos (min(cash − reserva de puts cortos, options_buying_power)), o null. */
  cashCents: number | null;
  /** Acciones libres del símbolo (qty_available descontando calls cortos), o null si no se informan. */
  freeShares: number | null;
  ownedShares: number | null;
  averageCost: number | null;
  reserveCents: number;
  shortCallContracts: number;
  obligationsKnown: boolean;
  optionsBuyingPowerCents: number | null;
  rawCashCents: number | null;
  limitations: string[];
}

function numeric(value: unknown): number | null {
  if ((typeof value !== 'string' && typeof value !== 'number') || String(value).trim() === '') return null;
  const n = Number(value);
  return Number.isFinite(n) ? n : null;
}
export function usdCents(value: unknown): number | null {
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

/** Orden abierta de opciones vender-para-abrir, simple y con símbolo OCC válido: su obligación sí se puede cuantificar. */
interface OrderLeg { underlying: string; kind: 'C' | 'P'; strikeMilli: number; contracts: number }
function openSellToOpenLeg(row: any): OrderLeg | null {
  if (!row || row.asset_class !== 'us_option' || row.side !== 'sell' || row.position_intent !== 'sell_to_open') return null;
  if (row.order_class && row.order_class !== 'simple') return null;
  const match = OCC.exec(String(row.symbol));
  const qty = numeric(row.qty);
  const filled = row.filled_qty === undefined || row.filled_qty === null ? 0 : numeric(row.filled_qty);
  if (!match || qty === null || filled === null || !Number.isSafeInteger(qty) || !Number.isSafeInteger(filled) || qty <= 0 || filled < 0 || filled > qty) return null;
  const strikeMilli = Number(match[6]);
  if (!Number.isSafeInteger(strikeMilli) || strikeMilli <= 0) return null;
  // Solo la parte aún sin ejecutar reserva colateral: lo ejecutado ya aparece como posición.
  return { underlying: match[1]!, kind: match[5] as 'C' | 'P', strikeMilli, contracts: qty - filled };
}

/**
 * Orden abierta de COMPRA de acciones, simple, límite y con cantidad entera: reserva efectivo (restante x límite) en centavos.
 * Cualquier otra forma (a mercado, por importe, compuesta, venta) devuelve null y sigue bloqueando.
 */
function openStockBuyReserveCents(row: any): number | null {
  if (!row || row.asset_class !== 'us_equity' || row.side !== 'buy') return null;
  if (row.order_class && row.order_class !== 'simple') return null;
  if (row.type !== undefined && row.type !== 'limit') return null;
  const qty = numeric(row.qty), limit = numeric(row.limit_price);
  const filled = row.filled_qty === undefined || row.filled_qty === null ? 0 : numeric(row.filled_qty);
  if (qty === null || limit === null || filled === null || !Number.isSafeInteger(qty) || !Number.isSafeInteger(filled) || qty <= 0 || limit <= 0 || filled < 0 || filled > qty) return null;
  const cents = Math.ceil((qty - filled) * limit * 100 - 1e-9); // hacia arriba: nunca se infravalora la reserva (tolerancia solo para el ruido binario)
  return Number.isSafeInteger(cents) ? cents : null;
}

export interface CapacityOptions {
  /**
   * Cuantifica las órdenes abiertas de opciones vender-para-abrir (puts: strike x 100 x
   * contratos de colateral; calls: acciones comprometidas) y las compras de acciones a límite (efectivo restante x límite) en lugar de invalidar toda la capacidad. Cualquier otra orden
   * abierta sigue sin normalizarse. El análisis y el preflight de órdenes lo activan; las órdenes no normalizables siguen bloqueando (`[AAE-04]`).
   */
  normalizeOpenOptionOrders?: boolean;
}

/** Precondición: `positions` y `orders` son arreglos (quien llama valida la forma de la respuesta). */
export function computeAlpacaCapacity(reads: AlpacaReads, symbol: string, options: CapacityOptions = {}): AlpacaCapacity {
  const positions = reads.positions as any[];
  const orders = reads.orders as any[];
  const limitations: string[] = [];
  const isLongStock = (row: any) => row && row.asset_class === 'us_equity' && row.side === 'long' && numeric(row.qty) !== null && numeric(row.qty)! >= 0;
  const legs: OptionLeg[] = [];
  let onlyKnownPositions = true;
  for (const row of positions) {
    if (isLongStock(row)) continue;
    const leg = optionLeg(row);
    if (leg) legs.push(leg); else onlyKnownPositions = false;
  }
  // A short call is acceptable only if the same underlying has enough long shares (never a naked call).
  const stockBy = (u: string): number => positions.filter((r: any) => isLongStock(r) && r.symbol === u).reduce((n: number, r: any) => n + numeric(r.qty)!, 0);
  const callContractsBy = (u: string): number => legs.filter(l => l.side === 'short' && l.kind === 'C' && l.underlying === u).reduce((n, l) => n + l.contracts, 0);
  const nakedCall = legs.some(l => l.side === 'short' && l.kind === 'C' && stockBy(l.underlying) < callContractsBy(l.underlying) * 100);
  if (nakedCall) limitations.push('UNCOVERED_SHORT_CALL');
  const onlyLongStocks = onlyKnownPositions && !nakedCall;
  // Cash-secured reserve of every short put (strike x 100 x contracts) in integer cents. Long options hedge nothing here.
  const positionReserveCents = legs.filter(l => l.side === 'short' && l.kind === 'P').reduce((n, l) => n + l.strikeMilli * l.contracts * 10, 0);
  // Órdenes abiertas: en modo análisis, las de opciones vender-para-abrir se cuantifican; el resto bloquea como siempre.
  const orderLegs: OrderLeg[] = [];
  let buyReserveCents = 0;
  let ordersNormalized = orders.length > 0 && orders.length < 500 && options.normalizeOpenOptionOrders === true;
  if (ordersNormalized) {
    for (const row of orders) {
      const leg = openSellToOpenLeg(row);
      if (leg) { orderLegs.push(leg); continue; }
      const buyCents = openStockBuyReserveCents(row);
      if (buyCents !== null) buyReserveCents += buyCents; else { ordersNormalized = false; break; }
    }
  }
  // Un call corto pendiente solo es aceptable con acciones suficientes (nunca descubierto), igual que en las posiciones.
  if (ordersNormalized && orderLegs.some(l => l.kind === 'C'
    && stockBy(l.underlying) < (callContractsBy(l.underlying) + orderLegs.filter(o => o.kind === 'C' && o.underlying === l.underlying).reduce((n, o) => n + o.contracts, 0)) * 100)) {
    ordersNormalized = false;
    limitations.push('UNCOVERED_SHORT_CALL');
  }
  const orderReserveCents = ordersNormalized ? orderLegs.filter(l => l.kind === 'P').reduce((n, l) => n + l.strikeMilli * l.contracts * 10, 0) + buyReserveCents : 0;
  const orderCallContractsFor = (u: string): number => ordersNormalized ? orderLegs.filter(l => l.kind === 'C' && l.underlying === u).reduce((n, l) => n + l.contracts, 0) : 0;
  const reserveCents = positionReserveCents + orderReserveCents;
  const noOrders = orders.length === 0;
  const obligationsKnown = onlyLongStocks && (noOrders || ordersNormalized);
  if (!onlyKnownPositions) limitations.push('SHORT_OR_NON_EQUITY_OBLIGATIONS_NOT_NORMALIZED');
  if (reserveCents > 0) limitations.push('CASH_NET_OF_SHORT_PUT_COLLATERAL');
  if (legs.some(l => l.side === 'long')) limitations.push('LONG_OPTIONS_NOT_USED_AS_HEDGE');
  if (ordersNormalized) limitations.push('OPEN_OPTION_ORDERS_COLLATERAL_RESERVED');
  if (!noOrders && !ordersNormalized) limitations.push(orders.length >= 500 ? 'OPEN_ORDER_COVERAGE_INCOMPLETE' : 'OPEN_ORDER_COMMITMENTS_NOT_NORMALIZED');
  const selected = positions.filter((row: any) => row && row.asset_class === 'us_equity' && row.symbol === symbol);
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
  if (freeShares !== null && shares !== null) freeShares = Math.min(freeShares, Math.max(0, shares - (callContractsBy(symbol) + orderCallContractsFor(symbol)) * 100));
  if (!availableKnown) limitations.push('SHARE_AVAILABILITY_QTY_AVAILABLE_NOT_PROVIDED');
  const costKnown = shares !== null && shares > 0 && selected.every((row: any) =>
    numeric(row.avg_entry_price) !== null && numeric(row.avg_entry_price)! >= 0);
  const averageCost = costKnown
    ? selected.reduce((sum: number, row: any) => sum + numeric(row.qty)! * numeric(row.avg_entry_price)!, 0) / shares! : null;
  if (averageCost === null || !Number.isFinite(averageCost)) limitations.push('AVERAGE_COST_NOT_PROVIDED_FOR_SYMBOL');
  const rawCashCents = usdCents(reads.account?.cash);
  const optionCents = usdCents(reads.account?.options_buying_power);
  // options_buying_power already nets the broker collateral view while cash does not: only cash is reduced by the
  // short-put reserve, so nothing is counted twice. Never negative.
  const cashCents = rawCashCents !== null && optionCents !== null ? Math.max(0, Math.min(rawCashCents - reserveCents, optionCents)) : null;
  if (rawCashCents === null) limitations.push('NONNEGATIVE_USD_CASH_NOT_VERIFIED');
  if (optionCents === null) limitations.push('OPTIONS_BUYING_POWER_NOT_PROVIDED');
  return {
    cashCents, freeShares, ownedShares: shares,
    averageCost: averageCost !== null && Number.isFinite(averageCost) ? averageCost : null,
    reserveCents, shortCallContracts: callContractsBy(symbol) + orderCallContractsFor(symbol), obligationsKnown,
    optionsBuyingPowerCents: optionCents, rawCashCents, limitations,
  };
}
