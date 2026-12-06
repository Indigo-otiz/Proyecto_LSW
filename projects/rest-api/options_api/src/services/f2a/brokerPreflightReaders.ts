import type { BrokerCredentials } from '@sixseven/contracts';
import { IbkrTwsBrokerAdapter } from '../../adapters/brokers/ibkr/ibkrTwsBrokerAdapter.js';
import { WebullPaperBrokerAdapter } from '../../adapters/brokers/webull/webullPaperAdapter.js';
import type { AlpacaReads } from '../brokers/alpacaCapacity.js';
import { parseOcc } from './optionOrderRules.js';
import type { OptionsPreflightReader } from './optionsOrderPreflight.js';

/**
 * Lectores de preflight de SOLO LECTURA para IBKR (TWS) y Webull (OpenAPI sandbox). Local: no forman parte de una PR.
 * Normalizan la cuenta, las posiciones y las órdenes del broker a la forma que ya entiende `computeAlpacaCapacity`, que
 * es conservadora: cualquier posición u orden que no se reconozca con certeza deja la capacidad como no verificable.
 */

const TERMINAL_IBKR = new Set(['Filled', 'Cancelled', 'ApiCancelled', 'Inactive']);
const TERMINAL_WEBULL = new Set(['FILLED', 'CANCELLED', 'CANCELED', 'REJECTED', 'FAILED', 'EXPIRED']);
const num = (v: unknown): number | null => {
  if ((typeof v !== 'string' && typeof v !== 'number') || String(v).trim() === '') return null;
  const n = Number(v);
  return Number.isFinite(n) ? n : null;
};
const unknownRow = (symbol: unknown, kind: string) => ({ asset_class: `unrecognized_${kind}`, symbol: String(symbol ?? '') });

/** Símbolo OCC desde raíz, vencimiento YYYYMMDD, derecho y strike (USD). Null si algo no encaja. */
function occFrom(root: unknown, expiry: unknown, right: unknown, strike: unknown): string | null {
  const r = String(root ?? '').trim().toUpperCase();
  const e = String(expiry ?? '').trim();
  const k = String(right ?? '').trim().toUpperCase();
  const cp = k === 'C' || k === 'CALL' ? 'C' : k === 'P' || k === 'PUT' ? 'P' : null;
  const s = num(strike);
  if (!/^[A-Z]{1,6}$/.test(r) || !/^20\d{6}$/.test(e) || !cp || s === null || s <= 0) return null;
  const milli = Math.round(s * 1000);
  if (!Number.isSafeInteger(milli) || milli > 99_999_999) return null;
  return `${r}${e.slice(2)}${cp}${String(milli).padStart(8, '0')}`;
}

/**
 * Orden abierta de IBKR → forma de Alpaca que `computeAlpacaCapacity` sabe cuantificar: venta de opciones (se trata como
 * vender-para-abrir: reserva colateral, lo más conservador) y compra de acciones a límite. El resto sigue bloqueando.
 */
function ibkrOpenOrderRow(o: any) {
  const qty = num(o?.totalQuantity), filled = num(o?.filled) ?? 0;
  const common = { order_class: 'simple', qty: qty === null ? '' : String(qty), filled_qty: String(filled) };
  // Divisa y multiplicador salen del contrato del broker: sin USD explícito (o sin multiplicador 100 en opciones) se bloquea en lugar de
  // reservar una cifra equivocada (una divisa distinta de USD o un multiplicador distinto de 100 no se valoran como estándar).
  if (String(o?.currency ?? '').trim().toUpperCase() !== 'USD') return unknownRow(o?.symbol, 'order');
  if (o?.secType === 'OPT' && num(o?.multiplier) !== 100) return unknownRow(o?.symbol, 'order');
  if (o?.secType === 'OPT' && o?.action === 'SELL') {
    const occ = occFrom(o.symbol, o.lastTradeDateOrContractMonth, o.right, o.strike);
    if (occ) return { asset_class: 'us_option', symbol: occ, side: 'sell', position_intent: 'sell_to_open', ...common };
  }
  if (o?.secType === 'STK' && o?.action === 'BUY' && o?.orderType === 'LMT' && num(o?.lmtPrice) !== null) {
    return { asset_class: 'us_equity', symbol: String(o.symbol ?? '').toUpperCase(), side: 'buy', type: 'limit', limit_price: String(num(o.lmtPrice)), ...common };
  }
  return unknownRow(o?.symbol, 'order');
}

/** IBKR (worker TWS) → forma normalizada. `null` si la respuesta no tiene la forma esperada. */
export function ibkrToReads(raw: { account: any; positions: any; orders: any }): AlpacaReads | null {
  const { account, positions, orders } = raw;
  if (!account || !Array.isArray(positions?.items) || !Array.isArray(orders?.items)) return null;
  // Efectivo (no el poder de compra por margen): una CSP debe estar respaldada por efectivo.
  const cash = num(account.TotalCashValue);
  if (cash === null || cash < 0) return null;
  const mappedPositions = positions.items.map((p: any) => {
    const qty = num(p.position);
    if (qty === null) return unknownRow(p.symbol, 'position');
    if (qty === 0) return null;
    // Moneda y multiplicador salen del contrato del broker: una moneda distinta de USD o un multiplicador distinto de 100 no se
    // valoran como estándar (se bloquea en lugar de reservar un colateral equivocado).
    const cur = String(p.currency ?? '').trim().toUpperCase();
    if (p.secType === 'STK') {
      if (cur && cur !== 'USD') return unknownRow(p.symbol, 'stk_currency');
      return { asset_class: 'us_equity', symbol: String(p.symbol).toUpperCase(), qty: String(qty), side: qty > 0 ? 'long' : 'short', qty_available: qty > 0 ? String(qty) : '0',
        ...(num(p.averageCost) !== null && num(p.averageCost)! >= 0 ? { avg_entry_price: String(num(p.averageCost)) } : {}) };
    }
    if (p.secType === 'OPT') {
      if (cur !== 'USD' || num(p.multiplier) !== 100) return unknownRow(p.symbol, 'option');
      const occ = occFrom(p.symbol, p.lastTradeDateOrContractMonth, p.right, p.strike);
      if (!occ) return unknownRow(p.symbol, 'option');
      return { asset_class: 'us_option', symbol: occ, qty: String(qty), side: qty < 0 ? 'short' : 'long' };
    }
    return unknownRow(p.symbol, String(p.secType ?? 'position').toLowerCase());
  }).filter(Boolean);
  // Las órdenes completadas/canceladas no comprometen nada; cualquier otra (o con estado desconocido) bloquea.
  const openOrders = orders.items.filter((o: any) => !TERMINAL_IBKR.has(String(o?.status))).map(ibkrOpenOrderRow);
  return {
    account: { account_number: String(account.accountId ?? ''), currency: account.currency, cash: String(cash), options_buying_power: String(cash) },
    positions: mappedPositions, orders: openOrders,
  };
}

/**
 * La lista de órdenes abiertas de Webull trae envoltorios `{ combo_type, orders: [...] }` (OpenAPI «List Open Orders»): la orden
 * real está en `orders`. Un elemento sin `orders` se conserva tal cual (forma desconocida: seguirá bloqueando).
 */
function flattenWebullOrders(items: any[]): any[] {
  return items.flatMap((o: any) => (Array.isArray(o?.orders) ? o.orders.map((x: any) => ({ ...x, combo_type: o.combo_type ?? x?.combo_type })) : [o]));
}

/**
 * Orden abierta de Webull → forma de Alpaca que `computeAlpacaCapacity` sabe cuantificar. Solo órdenes simples (`combo_type` NORMAL):
 * venta de una opción de una pata (se trata como vender-para-abrir: reserva colateral, lo más conservador) y compra de acciones
 * a límite por cantidad. Cualquier otra forma sigue bloqueando.
 */
function webullOpenOrderRow(o: any) {
  const symbol = o?.symbol ?? o?.ticker?.symbol;
  // Esquema de Webull sin contrastar con una orden real: los campos que fijan la forma deben venir explícitos (nada se asume por omisión).
  if (String(o?.combo_type ?? '').toUpperCase() !== 'NORMAL' || String(o?.entrust_type ?? '').toUpperCase() !== 'QTY') return unknownRow(symbol, 'order');
  const kind = String(o?.instrument_type ?? '').toUpperCase();
  const side = String(o?.side ?? '').toUpperCase();
  const filled = num(o?.filled_quantity) ?? 0;
  if (kind === 'OPTION') {
    const leg = Array.isArray(o?.legs) && o.legs.length === 1 ? o.legs[0] : null;
    const multiplier = leg?.option_contract_multiplier;
    if (!leg || String(leg.side ?? '').toUpperCase() !== 'SELL' || side !== 'SELL' || (multiplier !== undefined && num(multiplier) !== 100)) return unknownRow(symbol, 'order');
    const occ = occFrom(leg.symbol, String(leg.option_expire_date ?? '').replace(/-/g, ''), leg.option_type, leg.strike_price);
    const qty = num(leg.quantity), total = num(o?.total_quantity);
    // La cantidad de la pata y la total de la orden deben coincidir: si difieren no se sabe cuál manda y se bloquea (no se infravalora).
    if (!occ || qty === null || total === null || qty !== total) return unknownRow(symbol, 'order');
    return { asset_class: 'us_option', symbol: occ, side: 'sell', position_intent: 'sell_to_open', order_class: 'simple', qty: String(qty), filled_qty: String(filled) };
  }
  if ((kind === 'EQUITY' || kind === 'STOCK') && side === 'BUY' && String(o?.order_type ?? '').toUpperCase() === 'LIMIT' && num(o?.limit_price) !== null && num(o?.total_quantity) !== null) {
    return { asset_class: 'us_equity', symbol: String(symbol ?? '').toUpperCase(), side: 'buy', type: 'limit', limit_price: String(num(o.limit_price)), order_class: 'simple', qty: String(num(o.total_quantity)), filled_qty: String(filled) };
  }
  return unknownRow(symbol, 'order');
}

/** Webull (OpenAPI) → forma normalizada. Solo las acciones se reconocen; cualquier otro instrumento bloquea. */
export function webullToReads(raw: { account: { accountNumber: string; currency: string; cashCents: number }; positions: any[]; orders: any[] }): AlpacaReads | null {
  const { account, positions, orders } = raw;
  if (!account || !Array.isArray(positions) || !Array.isArray(orders) || !Number.isSafeInteger(account.cashCents) || account.cashCents < 0) return null;
  const mappedPositions = positions.map((p: any) => {
    const sym = String(p?.symbol ?? p?.ticker?.symbol ?? '').toUpperCase();
    const kind = String(p?.instrument_type ?? p?.asset_type ?? p?.secType ?? '').toUpperCase();
    const qty = num(p?.position ?? p?.quantity ?? p?.qty);
    if (qty === null) return unknownRow(sym, 'position');
    if (qty === 0) return null;
    if ((kind === 'EQUITY' || kind === 'STOCK') && sym) {
      return { asset_class: 'us_equity', symbol: sym, qty: String(qty), side: qty > 0 ? 'long' : 'short', qty_available: qty > 0 ? String(qty) : '0' };
    }
    return unknownRow(sym, kind.toLowerCase() || 'instrument');
  }).filter(Boolean);
  const openOrders = flattenWebullOrders(orders).filter((o: any) => !TERMINAL_WEBULL.has(String(o?.status ?? '').toUpperCase())).map(webullOpenOrderRow);
  const cash = (account.cashCents / 100).toFixed(2);
  return { account: { account_number: account.accountNumber, currency: account.currency, cash, options_buying_power: cash }, positions: mappedPositions, orders: openOrders };
}

/** Lector IBKR por TWS (127.0.0.1:7497 por omisión). El canal Gateway (REST) no está soportado aquí. */
export function createIbkrPreflightReader(adapter: Pick<IbkrTwsBrokerAdapter, 'readRaw'> = new IbkrTwsBrokerAdapter(), now: () => string = () => new Date().toISOString()): OptionsPreflightReader {
  const usable = (c: BrokerCredentials) => c.ibkrChannel !== 'GATEWAY';
  return {
    optionsLevelSource: 'NOT_EXPOSED_BY_API',
    async readAccountSnapshot(credentials) {
      if (!usable(credentials)) return { ok: false };
      try {
        // Serializadas por el transporte (una conexión TWS por clientId).
        const account = await adapter.readRaw(credentials, 'account');
        const positions = await adapter.readRaw(credentials, 'positions');
        const orders = await adapter.readRaw(credentials, 'orders');
        const reads = ibkrToReads({ account, positions, orders });
        if (!reads) console.error('[ibkr-preflight] lectura no normalizable (forma inesperada)');
        return reads ? { ok: true, reads, observedAt: now() } : { ok: false };
      } catch (e: any) { console.error('[ibkr-preflight] lectura fallida:', String(e?.code ?? ''), String(e?.message ?? e).slice(0, 200)); return { ok: false }; }
    },
    async readContract(credentials, occSymbol) {
      const occ = parseOcc(occSymbol);
      if (!occ || !usable(credentials)) return { ok: false };
      try {
        const c = await adapter.readRaw(credentials, 'contract', {
          symbol: occ.root, expiry: occ.expiration.replace(/-/g, ''), strike: String(occ.strikeCents / 100), right: occ.type === 'CALL' ? 'C' : 'P',
        }) as any;
        if (!c || typeof c !== 'object' || !c.conId) return { ok: false };
        // IBKR califica el contrato por su identificador; no informa «tradable» aparte: contrato calificado = existente.
        return { ok: true, contract: { symbol: occSymbol, status: 'active', tradable: true, type: occ.type, expiration_date: occ.expiration,
          strike_price: String(c.strike), underlying_symbol: String(c.underlying ?? occ.root) } };
      } catch (e: any) { return e?.status === 404 ? { ok: false, notFound: true } : { ok: false }; }
    },
  };
}

/** Lector Webull OpenAPI sandbox. El contrato lo valida la previsualización oficial de Webull en el envío (fallo cerrado). */
export function createWebullPreflightReader(adapter: Pick<WebullPaperBrokerAdapter, 'getAccount' | 'readRawPositions' | 'readRawOrders'> = new WebullPaperBrokerAdapter({}), now: () => string = () => new Date().toISOString()): OptionsPreflightReader {
  return {
    optionsLevelSource: 'NOT_EXPOSED_BY_API',
    contractCheck: 'DEFERRED_TO_ADAPTER_PREVIEW',
    async readAccountSnapshot(credentials) {
      try {
        const account = await adapter.getAccount({ ...credentials, paper: true });
        const [positions, orders] = await Promise.all([adapter.readRawPositions({ ...credentials, paper: true }), adapter.readRawOrders({ ...credentials, paper: true })]);
        const reads = webullToReads({ account, positions, orders });
        return reads ? { ok: true, reads, observedAt: now() } : { ok: false };
      } catch { return { ok: false }; }
    },
    async readContract() { return { ok: false }; },
  };
}

/** Lector de análisis (Estrategia propia) para IBKR por TWS: misma lectura normalizada, sin nivel de opciones ni contrato. */
export function createIbkrAnalysisReader(adapter: Pick<IbkrTwsBrokerAdapter, 'readRaw'> = new IbkrTwsBrokerAdapter()) {
  return async (credentials: any, accountNumber: string): Promise<AlpacaReads | null> => {
    if (credentials?.ibkrChannel === 'GATEWAY') return null;
    const c = { ...credentials, accountNumber, paper: true } as BrokerCredentials;
    const account = await adapter.readRaw(c, 'account');
    const positions = await adapter.readRaw(c, 'positions');
    const orders = await adapter.readRaw(c, 'orders');
    return ibkrToReads({ account, positions, orders });
  };
}

/** Lector de análisis (Estrategia propia) para Webull OpenAPI sandbox. */
export function createWebullAnalysisReader(adapter: Pick<WebullPaperBrokerAdapter, 'getAccount' | 'readRawPositions' | 'readRawOrders'> = new WebullPaperBrokerAdapter({})) {
  return async (credentials: any, accountNumber: string): Promise<AlpacaReads | null> => {
    const c = { ...credentials, accountNumber, paper: true } as BrokerCredentials;
    const account = await adapter.getAccount(c);
    const [positions, orders] = await Promise.all([adapter.readRawPositions(c), adapter.readRawOrders(c)]);
    return webullToReads({ account, positions, orders });
  };
}
