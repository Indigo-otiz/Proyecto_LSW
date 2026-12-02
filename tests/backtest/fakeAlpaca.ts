import type { HistoricalDataset } from '../../projects/packages/quant-core/src/backtesting/market.js';

/** Alpaca simulado para las pruebas del servicio: sin red real, sin credenciales reales. */
export interface FakeAlpacaOptions {
  dataset: HistoricalDataset;
  /** Fecha «de hoy» del simulador: separa contratos activos de inactivos. */
  today?: string;
  splits?: { type: 'forward_split' | 'reverse_split'; exDate: string; oldRate: number; newRate: number }[];
  /** Tamaño de página de las velas del subyacente (para probar la paginación). */
  stockPageSize?: number;
  /** Devuelve un estado HTTP de error para la URL, o `undefined`. */
  failOn?: (url: URL) => number | undefined;
  /** Campos del presente añadidos a cada contrato del listado. */
  currentFields?: Record<string, unknown>;
}

export interface FakeAlpaca {
  fetcher: (url: string, init?: RequestInit) => Promise<Response>;
  calls: { url: string; method: string }[];
}

const json = (body: unknown, status = 200, headers: Record<string, string> = {}) =>
  new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json', ...headers } });

export function fakeAlpaca(o: FakeAlpacaOptions): FakeAlpaca {
  const calls: FakeAlpaca['calls'] = [];
  const today = o.today ?? '2026-11-23';
  const fetcher = async (raw: string, init?: RequestInit): Promise<Response> => {
    const url = new URL(raw);
    calls.push({ url: raw, method: init?.method ?? 'GET' });
    const failure = o.failOn?.(url);
    if (failure !== undefined) return json({ message: 'fail' }, failure, failure === 429 ? { 'retry-after': '30' } : {});
    const q = url.searchParams;
    const inRange = (date: string) => (!q.get('start') || date >= q.get('start')!.slice(0, 10)) && (!q.get('end') || date <= q.get('end')!.slice(0, 10));

    if (url.host === 'data.alpaca.markets' && /^\/v2\/stocks\/[^/]+\/bars$/.test(url.pathname)) {
      const all = o.dataset.underlying.filter((b) => inRange(b.date)).map((b) => ({ t: `${b.date}T05:00:00Z`, o: b.open, h: b.high, l: b.low, c: b.close, v: b.volume }));
      const size = o.stockPageSize ?? 100_000;
      const offset = Number(q.get('page_token') ?? 0);
      const next = offset + size < all.length ? String(offset + size) : null;
      return json({ bars: all.slice(offset, offset + size), symbol: o.dataset.symbol, next_page_token: next });
    }
    if (url.host === 'data.alpaca.markets' && url.pathname === '/v1/corporate-actions') {
      const types = (q.get('types') ?? '').split(',');
      const pick = (type: string) => (o.splits ?? []).filter((s) => s.type === type && types.includes(type) && inRange(s.exDate))
        .map((s) => ({ id: 'x', symbol: o.dataset.symbol, ex_date: s.exDate, process_date: s.exDate, old_rate: s.oldRate, new_rate: s.newRate }));
      return json({ corporate_actions: { forward_splits: pick('forward_split'), reverse_splits: pick('reverse_split') }, next_page_token: null });
    }
    if (url.host === 'paper-api.alpaca.markets' && url.pathname === '/v2/options/contracts') {
      const status = q.get('status') ?? 'active';
      const type = q.get('type');
      const list = o.dataset.contracts.filter((c) => {
        if (status === 'active' ? c.expiration < today : c.expiration >= today) return false;
        if (type && c.optionType !== type.toUpperCase()) return false;
        if (q.get('expiration_date') && c.expiration !== q.get('expiration_date')) return false;
        if (q.get('expiration_date_gte') && c.expiration < q.get('expiration_date_gte')!) return false;
        if (q.get('expiration_date_lte') && c.expiration > q.get('expiration_date_lte')!) return false;
        if (q.get('strike_price_gte') && c.strike < Number(q.get('strike_price_gte'))) return false;
        if (q.get('strike_price_lte') && c.strike > Number(q.get('strike_price_lte'))) return false;
        return true;
      }).map((c) => ({
        symbol: c.contractSymbol, type: c.optionType.toLowerCase(), strike_price: String(c.strike), expiration_date: c.expiration,
        status, ...(o.currentFields ?? { open_interest: '1200', open_interest_date: today, close_price: '1.23', close_price_date: today }),
      }));
      return json({ option_contracts: list, next_page_token: null });
    }
    if (url.host === 'data.alpaca.markets' && url.pathname === '/v1beta1/options/bars') {
      const bars: Record<string, unknown[]> = {};
      for (const symbol of (q.get('symbols') ?? '').split(',')) {
        const list = (o.dataset.optionBars[symbol] ?? []).filter((b) => inRange(b.date)).map((b) => ({ t: `${b.date}T05:00:00Z`, o: b.close, h: b.close, l: b.close, c: b.close, v: 10, n: 1, vw: b.close }));
        if (list.length > 0) bars[symbol] = list;
      }
      return json({ bars, next_page_token: null });
    }
    return json({ message: `ruta no simulada ${url.pathname}` }, 404);
  };
  return { fetcher, calls };
}

/** Puerto de proveedores con ALPACA activo y credenciales ficticias para las tres capacidades. */
export function alpacaProviders(overrides: Partial<Record<'BARS' | 'OPTION_CHAIN' | 'OPTION_VOLUME_HISTORY', unknown>> = {}) {
  return {
    async resolve(capability: 'BARS' | 'OPTION_CHAIN' | 'OPTION_VOLUME_HISTORY') {
      if (capability in overrides) return overrides[capability] as never;
      return { ok: true as const, providerCode: 'ALPACA', credentials: { apiKey: 'test-key', secretKey: 'test-secret' } };
    },
  };
}
