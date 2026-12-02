// Respuestas FICTICIAS representativas para el modo simulación (sin red ni credenciales). La forma sigue la documentación
// oficial revisada el 2026-11-12 (ver docs/v2-fase6b1-verificacion-proveedores.md); los valores son inventados.
export const SIM_AS_OF = '2026-11-12T15:00:00.000Z'; // jueves 10:00 ET (sesión abierta)
export const SIM_EXPIRATION = '2026-12-18';
export const SIM_CONTRACT = 'AAPL261218C00200000';
const TODAY = '2026-11-12';

const strikes = [190, 195, 200, 205, 210];
const occ = (side, k) => `AAPL261218${side}${String(k * 1000).padStart(8, '0')}`;
const contract = (side, k, extra = {}) => ({ id: `id-${side}${k}`, symbol: occ(side, k), name: `AAPL ${side}${k}`, status: 'active', tradable: true, expiration_date: SIM_EXPIRATION,
  underlying_symbol: 'AAPL', type: side === 'C' ? 'call' : 'put', style: 'american', strike_price: String(k), multiplier: '100', size: '100', root_symbol: 'AAPL',
  open_interest: String(100 * k), open_interest_date: '2026-11-11', close_price: '1.25', close_price_date: '2026-11-11', ...extra });
const allContracts = (f = (c) => c) => strikes.flatMap((k) => [contract('C', k), contract('P', k)]).map(f);

const weekdays = (from, to) => { const out = []; for (let d = from; d < to; d = new Date(Date.parse(`${d}T12:00:00Z`) + 86_400_000).toISOString().slice(0, 10)) { const w = new Date(`${d}T12:00:00Z`).getUTCDay(); if (w !== 0 && w !== 6) out.push(d); } return out; };
const barT = (d, hour) => `${d}T${hour ?? (d <= '2026-10-31' ? '04' : '05')}:00:00Z`; // medianoche ET expresada en UTC
const bar = (d, v, hour) => ({ t: barT(d, hour), o: 1, h: 2, l: 1, c: 1.5, v, n: 10, vw: 1.4 });

const periods = ['2026-09-26', '2026-06-27', '2026-03-28', '2025-12-27'];
const metricBody = (o = {}) => ({ metricType: 'all', symbol: 'AAPL', metric: { epsTTM: 6.1, epsAnnual: 6.0, revenueGrowthTTMYoy: 8.2, 'totalDebt/totalEquityQuarterly': 1.8, 'totalDebt/totalEquityAnnual': 1.7,
  operatingMarginTTM: 31.5, currentRatioQuarterly: 0.9, quickRatioQuarterly: 0.85, peTTM: 30, ...o.metric }, series: { quarterly: { currentRatio: (o.periods ?? periods).map((p, i) => ({ period: p, v: 0.9 - i * 0.01 })) } } });
const filing = (form, d, i) => ({ accessNumber: `0000-${i}`, symbol: 'AAPL', cik: '1', form, filedDate: `${d} 00:00:00`, acceptedDate: `${d} 06:00:00`, reportUrl: 'x', filingUrl: 'y' });
const filingsOk = () => [filing('4', '2026-11-05', 1), filing('10-Q', '2026-10-30', 2), filing('8-K', '2026-10-29', 3), filing('10-K', '2026-07-31', 4)];
const earningsOk = () => ({ earningsCalendar: [{ date: '2026-12-03', hour: 'amc', epsActual: null, epsEstimate: 1.5, quarter: 1, year: 2027, revenueActual: null, revenueEstimate: 100, symbol: 'AAPL' }] });
const histBars = (sym, hour, drop = 0) => ({ bars: { [sym]: [...weekdays('2026-09-28', TODAY).slice(drop).map((d) => bar(d, 50 + drop)), bar(TODAY, 40)] }, next_page_token: null });

const J = (body, status = 200, headers = {}) => ({ body, status, headers });
const RL = { 'X-RateLimit-Limit': '100', 'X-RateLimit-Remaining': '0', 'X-RateLimit-Reset': '1789000000' };
const symsOf = (u) => (u.searchParams.get('symbols') ?? '').split(',').filter(Boolean);
const sessionBars = (u, only) => ({ bars: Object.fromEntries(symsOf(u).filter((s, i) => !only || only(s, i)).map((s) => [s, [bar(TODAY, 25)]])), next_page_token: null });

// 6C.2 D2–D5 (DE-12): acciones y cadena por rango de vencimientos. Valores inventados.
const stockSnap = (o = {}) => ({ latestTrade: { t: '2026-11-12T14:59:58.123456789Z', p: 224.23, s: 100, x: 'V' }, latestQuote: { t: '2026-11-12T14:59:59.5Z', bp: 224.2, ap: 224.3, bs: 1, as: 2 }, minuteBar: bar(TODAY, 10), dailyBar: bar(TODAY, 1000), ...o });
const occOf = (root, ymd, side, k) => `${root}${ymd}${side}${String(k * 1000).padStart(8, '0')}`;
const rangeSnapshots = (root, ymd) => Object.fromEntries([100, 105, 110].flatMap((k) => ['C', 'P'].map((side) => [occOf(root, ymd, side, k),
  { latestQuote: { t: '2026-11-12T14:59:30Z', bp: 1, ap: 1.1 }, impliedVolatility: 0.3, greeks: { delta: side === 'C' ? 0.3 : -0.3 } }])));
const rootOf = (u) => u.pathname.split('/').at(-1);

const ROUTES = {
  stockSnapshot: (u) => (u.searchParams.get('feed') === 'sip' ? J({ message: 'subscription does not permit querying recent SIP data' }, 403) : J(stockSnap())),
  stockQuote: () => J({ symbol: 'AAPL', quote: { t: '2026-11-12T14:59:59.5Z', bp: 224.2, ap: 224.3, bs: 1, as: 2 } }),
  // Dos páginas: la primera deja token y la segunda lo agota.
  chainRange: (u) => (u.searchParams.get('page_token') ? J({ snapshots: rangeSnapshots(rootOf(u), '261224'), next_page_token: null }) : J({ snapshots: rangeSnapshots(rootOf(u), '261218'), next_page_token: 'p2' })),
  metric: () => J(metricBody()),
  filings: () => J(filingsOk()),
  earnings: () => J(earningsOk()),
  contracts: () => J({ option_contracts: allContracts(), next_page_token: null }),
  barsHist: (u) => J(histBars(symsOf(u)[0])),
  barsSess: (u) => J(sessionBars(u)),
  // Plan Basic ficticio: sin feed → indicative; feed=opra → 403 (no distingue la causa).
  snapshot: (u) => (u.searchParams.get('feed') === 'opra' ? J({ message: 'forbidden.' }, 403)
    : J({ snapshots: { [SIM_CONTRACT]: { latestQuote: { t: '2026-11-12T14:59:30.123456789Z', bp: 1, ap: 1.1, bs: 1, as: 1, bx: 'A', ax: 'A', c: 'R' }, dailyBar: bar(TODAY, 25) } }, next_page_token: null })),
  news: () => J({ news: [{ id: 1, headline: 'Titular ficticio', author: 'x', created_at: '2026-11-12T12:00:00Z', updated_at: '2026-11-12T12:00:00Z', summary: '', content: '', images: [], symbols: ['AAPL'], source: 'x', url: null }], next_page_token: null }),
};

export const SCENARIOS = {
  'scan-rate-limited': { description: 'Verificación de mercado: el primer snapshot de acciones responde 429.', overrides: { stockSnapshot: () => J({ message: 'too many requests' }, 429, RL) } },
  'scan-limit-rejected': { description: 'Verificación de mercado: el proveedor rechaza limit=1000 en la cadena.', overrides: { chainRange: () => J({ message: 'limit must be <= 100' }, 422) } },
  'scan-server-errors': { description: 'Verificación de mercado: dos errores 5xx seguidos en acciones.', overrides: { stockSnapshot: () => J({ message: 'internal' }, 500) } },
  'scan-token-pending': { description: 'Verificación de mercado: la cadena nunca agota el token.', overrides: { chainRange: (u) => J({ snapshots: rangeSnapshots(rootOf(u), '261218'), next_page_token: 'más' }) } },
  'scan-undated': { description: 'Verificación de mercado: operación y cotización sin fecha de la fuente.', overrides: { stockSnapshot: () => J(stockSnap({ latestTrade: { p: 224.23 }, latestQuote: { bp: 224.2, ap: 224.3 } })) } },
  ok: { description: 'Respuestas completas y coherentes.', overrides: {} },
  incomplete: { description: 'Métricas/OI/barras/cotización incompletos, calendario vacío, sin 10-Q.', overrides: {
    metric: () => J(metricBody({ metric: { 'totalDebt/totalEquityQuarterly': undefined, 'totalDebt/totalEquityAnnual': undefined, quickRatioQuarterly: 'n/a', operatingMarginTTM: undefined } })),
    filings: () => J([filing('4', '2026-11-05', 1), filing('8-K', '2026-10-29', 3)]),
    earnings: () => J({ earningsCalendar: [] }),
    contracts: () => J({ option_contracts: allContracts((c, i) => (i < 2 ? { ...c, open_interest: null } : c)), next_page_token: null }),
    barsHist: (u) => J(histBars(symsOf(u)[0], undefined, 18)),
    barsSess: (u) => J(sessionBars(u, (s, i) => i % 2 === 0)),
    snapshot: () => J({ snapshots: { [SIM_CONTRACT]: { latestQuote: { bp: 1, ap: 1.1 } } }, next_page_token: null }),
    news: () => J({ news: [], next_page_token: null }),
  } },
  'mixed-oi': { description: 'Contratos sin open_interest y con fechas de OI mixtas.', overrides: {
    contracts: () => J({ option_contracts: allContracts((c, i) => (i === 1 ? { ...c, open_interest: null } : i === 2 ? { ...c, open_interest_date: '2026-11-10' } : i === 3 ? { ...c, open_interest_date: undefined } : c)), next_page_token: null }),
  } },
  'http-errors': { description: 'Errores HTTP 401/403/429/422/400/500 por endpoint.', overrides: {
    metric: () => J({ error: 'Invalid API key' }, 401),
    filings: () => J({ error: "You don't have access to this resource." }, 403),
    earnings: () => J({ error: 'API limit reached' }, 429, RL),
    contracts: () => J({ code: 40310000, message: 'forbidden.' }, 403),
    barsHist: () => J({ message: 'Too many requests' }, 429, RL),
    barsSess: () => J({ message: 'internal' }, 500),
    snapshot: () => J({ message: 'bad param' }, 422),
    news: () => J({ message: 'bad param' }, 400),
  } },
  'order-risk': { description: 'Períodos ascendentes, filings más antiguos primero con 250 elementos, barras con fecha UTC≠ET.', overrides: {
    metric: () => J(metricBody({ periods: [...periods].reverse() })),
    filings: () => J(Array.from({ length: 250 }, (_, i) => filing(i % 2 ? '4' : '10-Q', `${2023 + Math.floor(i / 100)}-0${1 + (i % 9)}-15`, i)).sort((a, b) => a.filedDate.localeCompare(b.filedDate))),
    barsHist: (u) => J({ bars: { [symsOf(u)[0]]: weekdays('2026-09-28', TODAY).map((d) => bar(d, 50, '01')) }, next_page_token: null }),
  } },
  'opra-entitled': { description: 'Plan con OPRA: feed=opra responde con una cotización distinta de indicative.', overrides: {
    snapshot: (u) => { const f = u.searchParams.get('feed'); const q = f !== 'indicative' ? { t: '2026-11-12T14:59:59.5Z', bp: 1.05, ap: 1.08 } : { t: '2026-11-12T14:44:30Z', bp: 1, ap: 1.1 }; return J({ snapshots: { [SIM_CONTRACT]: { latestQuote: { bs: 1, as: 1, ...q } } }, next_page_token: null }); },
  } },
  'basic-plan': { description: 'Plan Basic ficticio: las barras con `end` reciente se rechazan (403); sin `end` responden con el retraso de la suscripción.', overrides: {
    barsHist: (u) => (u.searchParams.has('end') ? J({ message: 'subscription does not permit querying recent SIP data' }, 403) : J(histBars(symsOf(u)[0]))),
    barsSess: (u) => (u.searchParams.has('end') ? J({ message: 'subscription does not permit querying recent SIP data' }, 403) : J(sessionBars(u))),
  } },
  'empty-chain': { description: 'Contratos: 200 con lista vacía y sin más páginas.', overrides: {
    contracts: () => J({ option_contracts: [], next_page_token: null }),
  } },
  paginated: { description: 'Contratos en 3 páginas con next_page_token (se agotan).', overrides: {
    contracts: (u, st) => { const p = Number(u.searchParams.get('page_token')?.replace('t', '') ?? 0); const all = allContracts(); const part = all.slice(p * 4, p * 4 + 4); st.pages = (st.pages ?? 0) + 1; return J({ option_contracts: part, next_page_token: p < 2 ? `t${p + 1}` : null }); },
  } },
  cap: { description: 'La paginación nunca termina (tope de páginas alcanzado).', overrides: {
    contracts: (u) => J({ option_contracts: allContracts().slice(0, 2), next_page_token: `t${Math.random()}` }),
  } },
};

const routeOf = (u) => {
  const p = u.pathname;
  if (p === '/api/v1/stock/metric') return 'metric';
  if (p === '/api/v1/stock/filings') return 'filings';
  if (p === '/api/v1/calendar/earnings') return 'earnings';
  if (p === '/v2/options/contracts') return 'contracts';
  if (p === '/v1beta1/options/bars') return u.searchParams.get('limit') === '100' ? 'barsHist' : 'barsSess';
  if (/^\/v2\/stocks\/[^/]+\/snapshot$/.test(p)) return 'stockSnapshot';
  if (/^\/v2\/stocks\/[^/]+\/quotes\/latest$/.test(p)) return 'stockQuote';
  if (p.startsWith('/v1beta1/options/snapshots/') && u.searchParams.has('expiration_date_gte')) return 'chainRange';
  if (p.startsWith('/v1beta1/options/snapshots/')) return 'snapshot';
  if (p === '/v1beta1/news') return 'news';
  return null;
};

/** Transporte simulado: nunca toca la red. Registra las URL pedidas en `log`. */
export function makeTransport(name, log = []) {
  const sc = SCENARIOS[name]; const state = {};
  return async (url, init) => {
    log.push({ url, method: init?.method, headers: Object.keys(init?.headers ?? {}) });
    const u = new URL(url); const r = routeOf(u);
    const h = r ? (sc.overrides[r] ?? ROUTES[r]) : null;
    const { body, status, headers } = h ? h(u, state) : J({ message: 'not found' }, 404);
    return new Response(JSON.stringify(body), { status, headers });
  };
}
