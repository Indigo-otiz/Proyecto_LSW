/**
 * SIXSEVEN v2 — Fase 6B.1: verificador INDEPENDIENTE de Finnhub y Alpaca (solo lectura).
 * No importa los adaptadores de producción: comprueba, con sus propias reglas, si las respuestas cumplen lo que
 * `coreFeeds.ts` espera. Dos modos:
 *   simulate (por defecto)  respuestas ficticias de fixtures.mjs; sin red ni credenciales.
 *   real                    DESHABILITADO hasta autorización escrita (ver assertRealAuthorized). Exige --providers explícito
 *                           (ALPACA y/o FINNHUB), solo pide las claves de los proveedores elegidos y entradas reales y válidas.
 * Reglas duras: solo GET; lista cerrada de host+ruta (nada de órdenes/cuentas); credenciales solo en cabeceras y desde
 * variables de entorno; sin reintentos; tope de solicitudes; los límites de tasa se OBSERVAN (cabeceras), no se suponen.
 *
 * Uso: node scripts/provider-verifier/verify-providers.mjs --scenario ok [--json salida.json]
 */
import { pathToFileURL } from 'node:url';

export const REAL_AUTH_TOKEN = 'SIXSEVEN-6B2-AUTORIZADO';
const ALLOWED = [
  { provider: 'FINNHUB', host: 'finnhub.io', re: /^\/api\/v1\/(stock\/metric|stock\/filings|calendar\/earnings)$/ },
  { provider: 'ALPACA', host: 'paper-api.alpaca.markets', re: /^\/v2\/options\/contracts$/ },
  { provider: 'ALPACA', host: 'data.alpaca.markets', re: /^\/v1beta1\/(options\/bars|options\/snapshots\/[A-Z][A-Z0-9.-]{0,9}|news)$/ },
  // 6C.2 D2–D5 (DE-12): cotización de acciones. `quotes/latest` solo para comparar con el snapshot; no es respaldo.
  { provider: 'ALPACA', host: 'data.alpaca.markets', re: /^\/v2\/stocks\/[A-Z][A-Z0-9.-]{0,9}\/(snapshot|quotes\/latest)$/ },
];
const SECRET_PARAMS = /^(token|apikey|api_key|key|secret|apca.*|authorization)$/i;

/** Lanza si la solicitud no es un GET https a un endpoint de lectura permitido, sin credenciales en la URL. */
/** Una credencial solo viaja al host de su proveedor (defensa adicional a la lista cerrada). */
export function checkHeadersForHost(provider, headers) {
  for (const h of Object.keys(headers)) {
    if (/^apca-/i.test(h) && provider !== 'ALPACA') throw new Error('Credencial Alpaca hacia un host que no es de Alpaca');
    if (/^x-finnhub-token$/i.test(h) && provider !== 'FINNHUB') throw new Error('Credencial Finnhub hacia un host que no es de Finnhub');
    if (/^authorization$/i.test(h)) throw new Error('Cabecera Authorization no permitida');
  }
}

export function checkAllowed(method, rawUrl) {
  if (method !== 'GET') throw new Error(`Método no permitido: ${method}`);
  const u = new URL(rawUrl);
  if (u.protocol !== 'https:') throw new Error('Solo https');
  if (u.username || u.password) throw new Error('Credenciales en la URL no permitidas');
  for (const k of u.searchParams.keys()) if (SECRET_PARAMS.test(k)) throw new Error(`Parámetro secreto en la URL no permitido: ${k}`);
  const rule = ALLOWED.find((r) => r.host === u.hostname && r.re.test(u.pathname));
  if (!rule) throw new Error(`Endpoint fuera de la lista permitida: ${u.hostname}${u.pathname}`);
  return { provider: rule.provider, endpoint: u.pathname.replace(/\/options\/snapshots\/[^/]+$/, '/options/snapshots/{underlying}').replace(/^\/v2\/stocks\/[^/]+\//, '/v2/stocks/{symbol}/') };
}

/** Modo real: falta de cualquier condición → rechazo antes de crear un cliente. */
export const PROVIDER_ENV = { ALPACA: ['ALPACA_API_KEY_ID', 'ALPACA_API_SECRET_KEY'], FINNHUB: ['FINNHUB_API_KEY'] };
export function parseProviders(raw) {
  const list = String(raw ?? '').split(',').map((x) => x.trim().toUpperCase()).filter(Boolean);
  if (list.length === 0 || list.some((x) => !(x in PROVIDER_ENV))) throw new Error('--providers debe ser ALPACA, FINNHUB o ALPACA,FINNHUB.');
  return [...new Set(list)];
}
/** Solo exige las claves de los proveedores elegidos (Alpaca no pide Finnhub y viceversa). */
export function assertRealAuthorized(argv, env, providers) {
  if (!argv.includes('--real')) throw new Error('Modo real no solicitado.');
  if (env.PROVIDER_VERIFY_REAL_AUTHORIZED !== REAL_AUTH_TOKEN) throw new Error('Modo real DESHABILITADO: falta la autorización explícita (PROVIDER_VERIFY_REAL_AUTHORIZED).');
  const chosen = providers ?? parseProviders(argv[argv.indexOf('--providers') + 1]);
  for (const p of chosen) for (const k of PROVIDER_ENV[p]) if (!env[k]) throw new Error(`Falta ${k} en el entorno.`);
}

const OCC_RE = /^([A-Z]{1,6})(\d{6})([CP])(\d{8})$/;
/** Entradas reales: símbolo, vencimiento futuro y laborable, y contrato OCC coherentes; nunca los valores ficticios de fixtures. */
export function validateRealInputs({ symbol, expiration, contract, todayEt, simValues = [], requireContract = true }) {
  if (!/^[A-Z][A-Z0-9.-]{0,9}$/.test(symbol ?? '')) throw new Error('--symbol obligatorio y válido (p. ej. AAPL).');
  const real = /^\d{4}-\d{2}-\d{2}$/.test(expiration ?? '') && new Date(`${expiration}T12:00:00Z`).toISOString().slice(0, 10) === expiration;
  if (!real) throw new Error('--expiration obligatorio, AAAA-MM-DD y fecha real.');
  const wd = new Date(`${expiration}T12:00:00Z`).getUTCDay();
  if (wd === 0 || wd === 6) throw new Error('--expiration cae en fin de semana: no es un vencimiento de opciones.');
  if (expiration < todayEt) throw new Error('--expiration ya venció.');
  if (daysBetween(todayEt, expiration) > 800) throw new Error('--expiration demasiado lejano.');
  if (!requireContract) { // descubrimiento: el contrato lo elige la persona después, nunca se presupone
    if (contract !== undefined) throw new Error('--discover no admite --contract: descubre primero y verifica después.');
    if (simValues.includes(expiration)) throw new Error('Se rechazan los valores ficticios de las fixtures en modo real.');
    return;
  }
  const m = OCC_RE.exec(contract ?? '');
  if (!m) throw new Error('--contract obligatorio, símbolo OCC válido (p. ej. AAPL261218C00200000).');
  if (m[1] !== symbol.replace(/[.-]/g, '')) throw new Error('--contract no corresponde al --symbol.');
  if (`20${m[2].slice(0, 2)}-${m[2].slice(2, 4)}-${m[2].slice(4, 6)}` !== expiration) throw new Error('--contract no corresponde al --expiration.');
  if (Number(m[4]) <= 0) throw new Error('--contract con strike inválido.');
  if (simValues.includes(expiration) || simValues.includes(contract)) throw new Error('Se rechazan los valores ficticios de las fixtures en modo real.');
}

const classify = (status) => status === 200 ? 'OK' : status === 401 ? 'AUTH_REJECTED' : status === 403 ? 'FORBIDDEN_OR_NO_SUBSCRIPTION' : status === 429 ? 'RATE_LIMITED'
  : status === 400 || status === 422 ? 'BAD_REQUEST' : status >= 500 ? 'PROVIDER_ERROR' : 'UNEXPECTED_STATUS';

/** Cliente de un solo intento por solicitud, con tope y espaciado configurables. */
export function createClient({ transport, maxRequests = 30, minIntervalMs = 0, sleep = (ms) => new Promise((r) => setTimeout(r, ms)), secrets = [] }) {
  let used = 0, last = 0;
  const redact = (s) => secrets.filter((x) => x && x.length >= 4).reduce((a, x) => a.split(x).join('[REDACTED]'), String(s));
  return {
    get used() { return used; },
    redact,
    async get(url, headers = {}) {
      const meta = checkAllowed('GET', url); // antes de cualquier red y antes de contar
      checkHeadersForHost(meta.provider, headers);
      if (used >= maxRequests) return { ...meta, cls: 'BUDGET_EXHAUSTED', status: 0, json: null };
      if (minIntervalMs > 0 && used > 0) { const wait = last + minIntervalMs - Date.now(); if (wait > 0) await sleep(wait); }
      used += 1; last = Date.now();
      let res;
      try { res = await transport(url, { method: 'GET', headers }); } catch { return { ...meta, cls: 'NETWORK_ERROR', status: 0, json: null }; }
      const rl = {};
      for (const h of ['x-ratelimit-limit', 'x-ratelimit-remaining', 'x-ratelimit-reset', 'retry-after']) { const v = res.headers?.get?.(h); if (v != null) rl[h] = v; }
      let json = null, snippet = '';
      try { const text = await res.text(); snippet = redact(text).slice(0, 200); try { json = JSON.parse(text); } catch { json = null; } } catch { /* cuerpo ilegible */ }
      return { ...meta, status: res.status, cls: classify(res.status), json, rateLimitHeaders: rl, snippet: res.status === 200 ? '' : snippet };
    },
  };
}

const isDay = (s) => typeof s === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(s);
const isTs = (s) => typeof s === 'string' && /^\d{4}-\d{2}-\d{2}T/.test(s) && !Number.isNaN(Date.parse(s));
const ET = new Intl.DateTimeFormat('en-CA', { timeZone: 'America/New_York', year: 'numeric', month: '2-digit', day: '2-digit' });
const etDay = (d) => ET.format(d);
const isNum = (x) => typeof x === 'number' && Number.isFinite(x);
const numStr = (x) => (typeof x === 'string' && x.trim() !== '' && Number.isFinite(Number(x))) || isNum(x);
const addDays = (day, n) => new Date(Date.parse(`${day}T12:00:00Z`) + n * 86_400_000).toISOString().slice(0, 10);
const daysBetween = (a, b) => Math.round((Date.parse(`${b}T00:00:00Z`) - Date.parse(`${a}T00:00:00Z`)) / 86_400_000);

function base(r, provider, endpoint) { return { provider, endpoint, variant: null, requests: 0, http: null, found: [], missing: [], coverage: {}, result: 'INCONCLUSIVE', notes: [], ...r }; }
/** Respuesta no 200 → resultado BLOQUEADO con la clase de error; devuelve null si hay que seguir evaluando. */
function blocked(res, entry) {
  if (res.cls === 'OK') return null;
  entry.http = res.status; entry.result = 'BLOCKED'; entry.coverage.errorClass = res.cls;
  if (res.rateLimitHeaders && Object.keys(res.rateLimitHeaders).length) entry.coverage.rateLimitHeadersObserved = res.rateLimitHeaders;
  if (res.snippet) entry.notes.push(`Cuerpo (truncado y sin claves): ${res.snippet}`);
  entry.notes.push(res.cls === 'FORBIDDEN_OR_NO_SUBSCRIPTION' ? '403: la documentación lo atribuye a falta de autenticación, credenciales erróneas o permisos insuficientes; no distingue suscripción.'
    : res.cls === 'RATE_LIMITED' ? '429: se detiene este endpoint; sin reintentos ni espera supuesta.' : res.cls === 'BUDGET_EXHAUSTED' ? 'Tope de solicitudes alcanzado: no evaluado.' : `Clase ${res.cls}: sin interpretación de datos.`);
  return entry;
}
const ok = (res, entry) => { entry.http = res.status; if (res.rateLimitHeaders && Object.keys(res.rateLimitHeaders).length) entry.coverage.rateLimitHeadersObserved = res.rateLimitHeaders; };

export async function checkFinnhubMetric(c, { symbol }) {
  const e = base({}, 'FINNHUB', '/api/v1/stock/metric');
  const res = await c.get(`https://finnhub.io/api/v1/stock/metric?symbol=${encodeURIComponent(symbol)}&metric=all`, c.keys.finnhub);
  e.requests = 1; if (blocked(res, e)) return { entry: e };
  ok(res, e);
  const m = res.json?.metric;
  if (!m || typeof m !== 'object') { e.result = 'FAIL'; e.missing.push('metric'); e.notes.push('Sin objeto metric: el adaptador devolvería DATA_INCOMPLETE.'); return { entry: e }; }
  const groups = { eps: ['epsTTM', 'epsAnnual'], revenueGrowthYoY: ['revenueGrowthTTMYoy'], debtToEquity: ['totalDebt/totalEquityQuarterly', 'totalDebt/totalEquityAnnual'],
    operatingMargin: ['operatingMarginTTM', 'operatingMarginAnnual'], currentRatio: ['currentRatioQuarterly', 'currentRatioAnnual'], quickRatio: ['quickRatioQuarterly', 'quickRatioAnnual'] };
  const observed = {};
  for (const [g, keys] of Object.entries(groups)) {
    const hit = keys.find((k) => isNum(m[k]));
    if (hit) { e.found.push(`${g}=${hit}`); observed[g] = { field: hit, raw: m[hit], usesAnnualFallback: hit !== keys[0] }; } else e.missing.push(g);
    const bad = keys.filter((k) => k in m && !isNum(m[k]));
    if (bad.length) e.notes.push(`Campos presentes pero no numéricos: ${bad.join(', ')}.`);
  }
  if (!isNum(m.peTTM) && !isNum(m.peBasicExclExtraTTM)) e.notes.push('P/E ausente (el adaptador lo tolera).');
  // Escalas: la documentación revisada NO define unidades. Solo se observa; la confirmación es humana contra el informe del emisor.
  for (const g of ['revenueGrowthYoY', 'operatingMargin']) {
    const v = observed[g]?.raw;
    if (isNum(v)) e.notes.push(`${g}: valor crudo ${v}. ${Math.abs(v) > 1 ? 'Compatible con porcentaje (el adaptador divide entre 100)' : 'AMBIGUO (<=1: 1% o 100%): requiere confirmación humana'}; la unidad no está documentada.`);
  }
  if (observed.debtToEquity) e.notes.push(`debtToEquity: valor crudo ${observed.debtToEquity.raw}; el adaptador lo usa sin conversión (umbral 2.0): confirmar si es razón o porcentaje.`);
  for (const g of Object.keys(observed)) if (observed[g].usesAnnualFallback) e.notes.push(`${g}: solo existe el valor anual (${observed[g].field}); el trimestral no vino.`);
  const q = res.json?.series?.quarterly?.currentRatio;
  const periods = Array.isArray(q) ? q.map((x) => x?.period) : [];
  let periodEnd = null;
  if (periods.length === 0 || !periods.every(isDay)) { e.notes.push('series.quarterly.currentRatio sin períodos válidos: sin periodEnd (el core quedaría UNAVAILABLE por frescura).'); e.missing.push('periodEnd'); }
  else {
    const sortedDesc = periods.every((p, i) => i === 0 || periods[i - 1] >= p);
    e.coverage.quarterlyPeriods = { count: periods.length, first: periods[0], last: periods[periods.length - 1], order: sortedDesc ? 'NEWEST_FIRST' : 'NOT_NEWEST_FIRST' };
    if (!sortedDesc) { e.notes.push('Los períodos NO vienen del más nuevo al más antiguo: el adaptador usa el índice [0] y tomaría un período incorrecto.'); e.result = 'FAIL'; }
    else periodEnd = periods[0];
  }
  if (e.missing.length > 0) e.result = 'FAIL'; else if (e.result !== 'FAIL') e.result = 'PASS';
  e.notes.push('PASS = campos y estructura; las unidades requieren confirmación humana.');
  return { entry: e, periodEnd };
}

export async function checkFinnhubFilings(c, { symbol, today, periodEnd }) {
  const e = base({}, 'FINNHUB', '/api/v1/stock/filings');
  const res = await c.get(`https://finnhub.io/api/v1/stock/filings?symbol=${encodeURIComponent(symbol)}`, c.keys.finnhub);
  e.requests = 1; if (blocked(res, e)) return { entry: e };
  ok(res, e);
  const list = res.json;
  if (!Array.isArray(list)) { e.result = 'FAIL'; e.missing.push('array de presentaciones'); return { entry: e }; }
  const dates = list.map((f) => f?.filedDate).filter((d) => typeof d === 'string' && isDay(d.slice(0, 10))).map((d) => d.slice(0, 10));
  const order = dates.length < 2 ? 'UNDETERMINED' : dates.every((d, i) => i === 0 || dates[i - 1] >= d) ? 'NEWEST_FIRST' : dates.every((d, i) => i === 0 || dates[i - 1] <= d) ? 'OLDEST_FIRST' : 'UNSORTED';
  const annual = list.filter((f) => ['10-Q', '10-K', '20-F', '40-F'].includes(f?.form) && typeof f?.filedDate === 'string' && isDay(f.filedDate.slice(0, 10)));
  const forms = [...new Set(list.map((f) => f?.form))].filter(Boolean).sort();
  e.coverage = { returned: list.length, order, firstFiled: dates.length ? [...dates].sort()[0] : null, lastFiled: dates.length ? [...dates].sort().pop() : null, forms };
  e.found.push(`periodicFilings=${annual.length}`);
  if (annual.length === 0) { e.result = 'FAIL'; e.missing.push('10-Q/10-K'); e.notes.push('Sin 10-Q/10-K: el adaptador no tendría publishedAt y el core quedaría UNAVAILABLE.'); return { entry: e }; }
  const latest = annual.map((f) => f.filedDate.slice(0, 10)).sort().pop();
  e.coverage.latestPeriodicFiled = latest; e.coverage.ageDays = daysBetween(latest, today);
  if (order === 'OLDEST_FIRST' || order === 'UNSORTED') { e.result = 'INCONCLUSIVE'; e.notes.push(`Orden ${order} con ${list.length} registros: no se puede demostrar que la presentación más reciente esté incluida (el tope de la respuesta no está documentado; recibir muchos registros no demuestra ni descarta truncamiento).`); }
  else e.result = 'PASS';
  if (periodEnd) {
    if (latest < periodEnd) { e.result = 'FAIL'; e.notes.push(`La última presentación (${latest}) es anterior al fin del último período trimestral (${periodEnd}): las métricas no corresponden a ese filing.`); }
    else if (daysBetween(periodEnd, latest) > 120) e.notes.push(`Presentación ${daysBetween(periodEnd, latest)} días después del cierre del período: revisar correspondencia.`);
    e.notes.push('La correspondencia exacta métricas↔filing no es verificable con estos endpoints (limitación abierta).');
  }
  return { entry: e };
}

export async function checkFinnhubEarnings(c, { symbol, from, to }) {
  const e = base({}, 'FINNHUB', '/api/v1/calendar/earnings');
  const res = await c.get(`https://finnhub.io/api/v1/calendar/earnings?from=${from}&to=${to}&symbol=${encodeURIComponent(symbol)}`, c.keys.finnhub);
  e.requests = 1; if (blocked(res, e)) return { entry: e };
  ok(res, e);
  const cal = res.json?.earningsCalendar;
  if (!Array.isArray(cal)) { e.result = 'FAIL'; e.missing.push('earningsCalendar'); return { entry: e }; }
  e.coverage = { requestedFrom: from, requestedTo: to, items: cal.length };
  if (cal.length === 0) {
    e.result = 'INCONCLUSIVE';
    e.notes.push('Lista vacía: NO es evidencia de ausencia de resultados (la cobertura del calendario no está garantizada por la documentación). El adaptador la mantiene en UNKNOWN (no certifica ausencia).');
    return { entry: e };
  }
  const valid = cal.filter((x) => isDay(x?.date));
  const hours = [...new Set(cal.map((x) => x?.hour))];
  e.found.push(`date×${valid.length}`, `hour∈{${hours.join(',')}}`);
  e.coverage.minDate = valid.map((x) => x.date).sort()[0]; e.coverage.maxDate = valid.map((x) => x.date).sort().pop();
  if (valid.length !== cal.length) { e.missing.push('date válido en todos los elementos'); e.result = 'FAIL'; return { entry: e }; }
  const outside = valid.filter((x) => x.date < from || x.date > to).length;
  if (outside) e.notes.push(`${outside} elementos fuera del rango pedido.`);
  const odd = hours.filter((h) => !['bmo', 'amc', 'dmh', '', null, undefined].includes(h));
  if (odd.length) e.notes.push(`Valores de hour no previstos: ${odd.join(', ')} (el adaptador los trata como UNKNOWN).`);
  e.result = 'PASS';
  return { entry: e };
}

export async function checkAlpacaContracts(c, { symbol, expiration, today, maxPages = 3, selected }) {
  const e = base({}, 'ALPACA', '/v2/options/contracts');
  const h = c.keys.alpaca; const rows = []; let token = null, pages = 0, last = null;
  for (; pages < maxPages; pages += 1) {
    const res = await c.get(`https://paper-api.alpaca.markets/v2/options/contracts?underlying_symbols=${encodeURIComponent(symbol)}&expiration_date=${expiration}&limit=10000${token ? `&page_token=${encodeURIComponent(token)}` : ''}`, h);
    e.requests += 1; last = res;
    if (blocked(res, e)) { e.coverage.pagesRead = pages; return { entry: e }; }
    ok(res, e);
    for (const k of Array.isArray(res.json?.option_contracts) ? res.json.option_contracts : []) rows.push(k);
    token = typeof res.json?.next_page_token === 'string' && res.json.next_page_token ? res.json.next_page_token : null;
    if (!token) { pages += 1; break; }
  }
  void last;
  const strikeOk = rows.filter((k) => numStr(k?.strike_price) && Number(k.strike_price) > 0).length;
  const typeOk = rows.filter((k) => k?.type === 'call' || k?.type === 'put').length;
  const expOk = rows.filter((k) => k?.expiration_date === expiration).length;
  const withOi = rows.filter((k) => numStr(k?.open_interest) && Number.isInteger(Number(k.open_interest)) && Number(k.open_interest) >= 0);
  const oiDates = [...new Set(withOi.map((k) => k.open_interest_date))];
  const undated = withOi.filter((k) => !isDay(k.open_interest_date)).length;
  e.coverage = { pagesRead: pages, paginationExhausted: token === null, contracts: rows.length, strikeValid: strikeOk, typeValid: typeOk, expirationMatches: expOk, withOpenInterest: withOi.length, openInterestDates: oiDates, oiDateLagDays: oiDates.filter(isDay).map((d) => daysBetween(d, today)) };
  e.found.push(`contracts=${rows.length}`, `open_interest=${withOi.length}`);
  if (rows.length === 0) { e.result = 'INCONCLUSIVE'; e.notes.push('Cero contratos: no es evidencia de que el vencimiento no exista (revisar vencimiento, estado «active» por defecto y permisos).'); return { entry: e, rows }; }
  const problems = [];
  if (token !== null) problems.push(`paginación NO agotada tras ${pages} páginas: cadena incompleta`);
  if (strikeOk !== rows.length || typeOk !== rows.length || expOk !== rows.length) problems.push('contratos con strike/tipo/vencimiento inválidos');
  if (withOi.length !== rows.length) problems.push(`${rows.length - withOi.length} contratos sin open_interest`);
  if (undated > 0 || oiDates.length !== 1) problems.push('open_interest_date ausente o no única');
  if (selected) { const listed = rows.some((k) => k?.symbol === selected); e.coverage.selectedContractListed = listed; if (!listed) problems.push(`el contrato seleccionado ${selected} no figura en la cadena (¿inactivo, inexistente o página no leída?)`); }
  if (oiDates.some((d) => isDay(d) && d > today)) problems.push('open_interest_date posterior a hoy');
  e.result = problems.length ? 'FAIL' : 'PASS';
  if (problems.length) { e.missing.push(...problems); e.notes.push('El adaptador devolvería UNAVAILABLE/DATA_INCOMPLETE ante estos datos (comportamiento correcto; el hallazgo es del dato).'); }
  return { entry: e, rows };
}

// `current`: el corte coincide con el reloj → sin `end` (Basic aplica su límite de suscripción); con corte explícito se conserva `end`.
export async function checkAlpacaBars(c, { contract, symbolsBatch, today, asOf, current = false }) {
  const out = [];
  const h = c.keys.alpaca;
  // A) Historial del contrato (misma forma que optionVolumeHistory): 45 días naturales, limit=100.
  const hist = base({}, 'ALPACA', '/v1beta1/options/bars');
  const start = new Date(Date.parse(asOf) - 45 * 86_400_000).toISOString().slice(0, 10);
  const res = await c.get(`https://data.alpaca.markets/v1beta1/options/bars?symbols=${encodeURIComponent(contract)}&timeframe=1Day&start=${start}${current ? '' : `&end=${today}`}&limit=100&sort=asc`, h);
  hist.requests = 1;
  if (!blocked(res, hist)) {
    ok(res, hist);
    const list = res.json?.bars?.[contract];
    if (!Array.isArray(list)) { hist.result = 'INCONCLUSIVE'; hist.missing.push('barras del contrato'); hist.notes.push('Sin barras: según el FAQ de Alpaca una barra sin operaciones NO se emite; es ausencia de dato, no volumen cero. Con <20 sesiones el adaptador devuelve DATA_INCOMPLETE.'); }
    else {
      const bad = list.filter((b) => !isTs(b?.t) || !Number.isInteger(b?.v) || b.v < 0);
      const days = [...new Set(list.filter((b) => isTs(b?.t)).map((b) => b.t.slice(0, 10)))];
      const etMismatch = list.filter((b) => isTs(b?.t) && b.t.slice(0, 10) !== etDay(new Date(b.t))).length;
      const prior = days.filter((d) => d < today);
      const weekdays = [];
      for (let d = start; d < today; d = addDays(d, 1)) { const wd = new Date(`${d}T12:00:00Z`).getUTCDay(); if (wd !== 0 && wd !== 6) weekdays.push(d); }
      const missingWeekdays = weekdays.filter((d) => !prior.includes(d));
      hist.coverage = { bars: list.length, invalidBars: bad.length, priorSessionsWithBar: prior.length, requiredPriorSessions: 20, weekdaysWithoutBar: missingWeekdays.length, nextPageToken: Boolean(res.json?.next_page_token),
        utcTimeOfDay: [...new Set(list.map((b) => String(b?.t).slice(11, 19)))], dateSliceDiffersFromEtDate: etMismatch, hasTodayBar: days.includes(today) };
      hist.found.push(`bars=${list.length}`);
      if (bad.length) hist.missing.push('barras con t/v inválidos');
      if (etMismatch) hist.notes.push(`${etMismatch} barras cuya fecha UTC (t.slice(0,10)) no es la fecha ET: el adaptador asignaría la sesión equivocada.`);
      if (res.json?.next_page_token) hist.notes.push('Hay next_page_token con limit=100: el adaptador no pagina el historial.');
      hist.notes.push(`Días laborables sin barra: ${missingWeekdays.length} (festivos o sin operaciones; no distinguibles, nunca se cuentan como cero).`);
      hist.result = bad.length || etMismatch ? 'FAIL' : prior.length >= 20 ? 'PASS' : 'INCONCLUSIVE';
      if (prior.length < 20 && !bad.length) hist.notes.push(`${prior.length} de 20 sesiones previas con barra: contrato insuficiente para INS-04 (no es un defecto del proveedor).`);
    }
  }
  out.push(hist);
  // B) Volumen de la sesión para un lote de símbolos (misma forma que alpacaChain): ventana de un solo día, fecha sin hora.
  const sess = base({}, 'ALPACA', '/v1beta1/options/bars');
  sess.notes.push('Consulta de la sesión actual (start=hoy sin end en consulta actual; con corte explícito, start=end=hoy; fecha sin hora).');
  const syms = symbolsBatch.slice(0, 100);
  const r2 = await c.get(`https://data.alpaca.markets/v1beta1/options/bars?symbols=${encodeURIComponent(syms.join(','))}&timeframe=1Day&start=${today}${current ? '' : `&end=${today}`}&limit=10000`, h);
  sess.requests = 1;
  if (!blocked(r2, sess)) {
    ok(r2, sess);
    const map = r2.json?.bars ?? {};
    const withBar = syms.filter((s) => Array.isArray(map[s]) && map[s].some((b) => isTs(b?.t) && b.t.slice(0, 10) === today && Number.isInteger(b.v)));
    sess.coverage = { symbolsRequested: syms.length, symbolsWithTodayBar: withBar.length, symbolsWithoutBar: syms.length - withBar.length, nextPageToken: Boolean(r2.json?.next_page_token) };
    sess.found.push(`conBarra=${withBar.length}/${syms.length}`);
    sess.notes.push('Sin barra ≠ volumen cero: el agregado/PCR solo es válido con cobertura total.');
    sess.result = withBar.length === syms.length && !r2.json?.next_page_token ? 'PASS' : 'INCONCLUSIVE';
    if (r2.json?.next_page_token) sess.notes.push('Respuesta paginada: el adaptador sigue los tokens (comprobar tope de páginas).');
  }
  out.push(sess);
  return out;
}

export async function checkAlpacaSnapshot(c, { symbol, expiration, contract, side, strike, nowMs, feedProbe = false }) {
  const e = base({}, 'ALPACA', '/v1beta1/options/snapshots/{underlying}');
  const url = (feed) => `https://data.alpaca.markets/v1beta1/options/snapshots/${encodeURIComponent(symbol)}?expiration_date=${expiration}&type=${side}&strike_price_gte=${strike}&strike_price_lte=${strike}&limit=10${feed ? `&feed=${feed}` : ''}`;
  const res = await c.get(url(), c.keys.alpaca);
  e.requests = 1; if (blocked(res, e)) return { entry: e };
  ok(res, e);
  const extra = feedProbe ? await probeFeeds(c, url, contract, res.json?.snapshots?.[contract]?.latestQuote) : [];
  const snap = res.json?.snapshots?.[contract];
  const t = snap?.latestQuote?.t;
  e.coverage = { snapshotsReturned: Object.keys(res.json?.snapshots ?? {}).length, hasDailyBar: Boolean(snap?.dailyBar), feedReported: false };
  e.notes.push('La respuesta no informa el feed usado: sin parámetro feed, por documentación el default es opra solo con suscripción en tiempo real y acuerdo OPRA firmado; si no, indicative (cotizaciones «modificadas», operaciones retrasadas).');
  if (!snap) { e.result = 'INCONCLUSIVE'; e.missing.push('snapshot del contrato'); return { entry: e, extra }; }
  if (!isTs(t)) { e.result = 'FAIL'; e.missing.push('latestQuote.t'); e.notes.push('Sin hora de cotización de la fuente: el adaptador no inventa quoteAsOf (el core quedaría UNAVAILABLE).'); return { entry: e, extra }; }
  const age = Math.round((nowMs - Date.parse(t)) / 1000);
  e.found.push('latestQuote.t'); e.coverage.quoteAgeSeconds = age; e.coverage.quoteTimestamp = t;
  e.result = age < -60 ? 'FAIL' : 'PASS';
  if (age < -60) e.notes.push('Hora de cotización en el futuro.');
  if (age > 3600) e.notes.push(`Cotización de hace ${age} s (> límite del core de 3600 s): fuera de sesión o feed retrasado.`);
  return { entry: e, extra };
}

const quoteKey = (q) => (q ? `${q.t}|${q.bp}|${q.ap}|${q.bs}|${q.as}` : null);
/** Sondeo explícito de feed (2 solicitudes GET): identifica restricciones del plan y diferencias observables indicative↔opra. Solo infiere; no afirma. */
async function probeFeeds(c, url, contract, defaultQuote) {
  const out = []; const seen = {};
  for (const feed of ['indicative', 'opra']) {
    const e = base({}, 'ALPACA', '/v1beta1/options/snapshots/{underlying}'); e.variant = `feed=${feed}`; e.requests = 1;
    const res = await c.get(url(feed), c.keys.alpaca);
    if (blocked(res, e)) { seen[feed] = { cls: res.cls }; e.notes.push(feed === 'opra' && res.cls === 'FORBIDDEN_OR_NO_SUBSCRIPTION' ? 'OPRA rechazado: coherente con un plan sin OPRA, pero 403 no distingue suscripción de credenciales o permisos.' : 'Sondeo sin datos.'); out.push(e); continue; }
    ok(res, e);
    const q = res.json?.snapshots?.[contract]?.latestQuote; seen[feed] = { cls: 'OK', quote: quoteKey(q) };
    e.found.push(q?.t ? 'latestQuote.t' : '(sin cotización)'); e.coverage = { ...e.coverage, quoteTimestamp: q?.t ?? null };
    e.result = q?.t ? 'PASS' : 'INCONCLUSIVE'; out.push(e);
  }
  const v = base({}, 'ALPACA', '/v1beta1/options/snapshots/{underlying}'); v.variant = 'feed: comparación';
  const d = quoteKey(defaultQuote);
  if (seen.opra?.cls === 'OK' && seen.indicative?.cls === 'OK') {
    v.coverage = { opraAccessible: true, indicativeEqualsOpra: seen.opra.quote === seen.indicative.quote, defaultEqualsOpra: d === seen.opra.quote, defaultEqualsIndicative: d === seen.indicative.quote };
    v.notes.push(seen.opra.quote === seen.indicative.quote ? 'Cotizaciones idénticas en ambos feeds: NO concluyente (pueden coincidir en un instante).' : 'Cotizaciones distintas entre indicative y opra: la diferencia es observable.');
    v.result = 'PASS';
  } else if (seen.indicative?.cls === 'OK') {
    v.coverage = { opraAccessible: false, opraClass: seen.opra?.cls ?? null, defaultEqualsIndicative: d === seen.indicative.quote };
    v.notes.push('OPRA no accesible e indicative sí: con esta suscripción los datos NO se pueden tratar como consolidados OPRA.');
    v.result = 'PASS';
  } else { v.result = 'INCONCLUSIVE'; v.notes.push('No se pudo comparar feeds.'); }
  v.notes.push('El feed de la consulta sin parámetro lo decide Alpaca según la suscripción y la respuesta no lo informa: cualquier conclusión sobre el feed predeterminado es una inferencia.');
  out.push(v);
  return out;
}

export async function checkAlpacaNews(c, { symbol, nowMs }) {
  const e = base({}, 'ALPACA', '/v1beta1/news');
  const start = new Date(nowMs - 72 * 3600_000).toISOString();
  const res = await c.get(`https://data.alpaca.markets/v1beta1/news?symbols=${encodeURIComponent(symbol)}&start=${encodeURIComponent(start)}&limit=50&sort=desc`, c.keys.alpaca);
  e.requests = 1; if (blocked(res, e)) return { entry: e };
  ok(res, e);
  const list = res.json?.news;
  if (!Array.isArray(list)) { e.result = 'FAIL'; e.missing.push('news'); return { entry: e }; }
  const bad = list.filter((n) => n?.id === undefined || typeof n.headline !== 'string' || !isTs(n.created_at));
  e.coverage = { articles: list.length, invalid: bad.length, nextPageToken: Boolean(res.json?.next_page_token) };
  e.found.push(`articles=${list.length}`);
  if (list.length === 0) { e.result = 'INCONCLUSIVE'; e.notes.push('Sin artículos en la ventana: no es evidencia de ausencia de noticias.'); }
  else e.result = bad.length ? 'FAIL' : 'PASS';
  return { entry: e };
}

/** Ejecuta todas las comprobaciones. `keys` = cabeceras ya armadas (nunca se imprimen). */
export async function runVerification({ transport, keys, providers = ['ALPACA', 'FINNHUB'], feedProbe = false, symbol = 'AAPL', expiration, contract, asOf, maxRequests = 30, minIntervalMs = 0, maxPages = 3, secrets = [], sleep, current }) {
  current ??= Math.abs(Date.now() - Date.parse(asOf)) <= 300_000; // real: asOf = reloj → sin `end`; simulación: asOf fijo → con `end`
const want = (p) => providers.includes(p);
  const client = createClient({ transport, maxRequests, minIntervalMs, secrets, sleep });
  client.keys = keys;
  const now = new Date(asOf), nowMs = now.getTime(), today = etDay(now);
  const results = [];
  const finish = () => {
    const summary = results.reduce((a, r) => ({ ...a, [r.result]: (a[r.result] ?? 0) + 1 }), {});
    return { meta: { providers, symbol, expiration, contract: contract ?? null, asOf: now.toISOString(), requestsUsed: client.used, maxRequests, minIntervalMs, mode: 'solo-lectura (GET)' }, results, summary, redact: client.redact };
  };
  if (want('FINNHUB')) {
    const fm = await checkFinnhubMetric(client, { symbol }); results.push(fm.entry);
    results.push((await checkFinnhubFilings(client, { symbol, today, periodEnd: fm.periodEnd })).entry);
    results.push((await checkFinnhubEarnings(client, { symbol, from: today, to: expiration })).entry);
  }
  if (!want('ALPACA')) return finish();
  const ct = await checkAlpacaContracts(client, { symbol, expiration, today, maxPages, selected: contract }); results.push(ct.entry);
  const occ = OCC_RE.exec(contract ?? '');
  const centre = occ ? Number(occ[4]) / 1000 : 0;
  // Muestra de hasta 100 contratos: los más cercanos al strike objetivo (la cobertura se informa como muestra).
  const symbols = (ct.rows ?? []).filter((k) => typeof k?.symbol === 'string')
    .sort((a, b) => Math.abs(Number(a.strike_price) - centre) - Math.abs(Number(b.strike_price) - centre)).map((k) => k.symbol);
  const target = occ ? contract : symbols.find((s) => /C\d{8}$/.test(s));
  if (target) {
    const bars = await checkAlpacaBars(client, { contract: target, symbolsBatch: symbols.length ? symbols : [target], today, asOf: now.toISOString(), current });
    if (symbols.length > 100 && bars[1]) bars[1].notes.push(`Muestra de 100 de ${symbols.length} contratos (los más cercanos al strike objetivo): no es cobertura total de la cadena.`);
    results.push(...bars);
    const m = OCC_RE.exec(target);
    if (m) {
      const sn = await checkAlpacaSnapshot(client, { symbol, expiration, contract: target, side: m[3] === 'C' ? 'call' : 'put', strike: Number(m[4]) / 1000, nowMs, feedProbe });
      results.push(sn.entry, ...(sn.extra ?? []));
    }
  } else results.push(base({ result: 'INCONCLUSIVE', notes: ['Sin contrato objetivo: barras y snapshot no evaluados.'] }, 'ALPACA', '/v1beta1/options/bars'));
  results.push((await checkAlpacaNews(client, { symbol, nowMs })).entry);
  return finish();
}

/** Presupuesto de la verificación de datos de mercado del escáner (DE-12): todo a Alpaca Market Data, concurrencia 1, sin reintentos. */
export const MARKET_SCAN_BUDGET = Object.freeze({ symbols: Object.freeze(['AAPL', 'F']), maxRequests: 8, pageSize: 1000, maxPages: 2, dteMin: 30, dteMax: 45 });

/**
 * Verificación de solo lectura de los datos de mercado del escáner (6C.2 D2–D5, DE-12):
 *   snapshot de acciones con feed=iex (cada símbolo), con feed=sip y `quotes/latest` (solo el primero), y cadena por
 *   rango de vencimientos 30–45 DTE con `limit=1000`, máximo 2 páginas por símbolo. Como mucho 8 solicitudes.
 * Se detiene de inmediato ante: 401; 403 no previsto (el de feed=sip es el previsto y se registra); 429; segundo 5xx;
 * rechazo de `limit=1000`. Registra estado HTTP, cabeceras de límite, feed, fechas de observación, páginas y conteos;
 * nunca claves ni cuerpos completos. No decide nada: solo observa.
 */
export async function runMarketScanVerification({ transport, keys, asOf, symbols = MARKET_SCAN_BUDGET.symbols, minIntervalMs = 0, secrets = [], sleep }) {
  const client = createClient({ transport, maxRequests: MARKET_SCAN_BUDGET.maxRequests, minIntervalMs, secrets, sleep });
  const now = new Date(asOf), today = etDay(now);
  const from = addDays(today, MARKET_SCAN_BUDGET.dteMin - 1), to = addDays(today, MARKET_SCAN_BUDGET.dteMax + 1);
  const results = [];
  let stopped = null, serverErrors = 0;
  const finish = () => ({
    meta: { providers: ['ALPACA'], symbol: symbols.join(','), expiration: `${from}..${to}`, contract: null, asOf: now.toISOString(), requestsUsed: client.used, maxRequests: MARKET_SCAN_BUDGET.maxRequests, minIntervalMs, mode: 'solo-lectura (GET)', stopped },
    results, summary: results.reduce((a, r) => ({ ...a, [r.result]: (a[r.result] ?? 0) + 1 }), {}), redact: client.redact,
  });
  /** Pide una URL y aplica las condiciones de detención. `expected403`: el 403 de feed=sip no detiene. */
  const request = async (entry, url, { expected403 = false, limitProbe = false } = {}) => {
    const res = await client.get(url, keys.alpaca);
    entry.requests += 1;
    if (res.cls === 'OK') { ok(res, entry); return res; }
    blocked(res, entry);
    if (res.cls === 'PROVIDER_ERROR') serverErrors += 1;
    stopped = res.cls === 'AUTH_REJECTED' ? '401: credenciales rechazadas'
      : res.cls === 'FORBIDDEN_OR_NO_SUBSCRIPTION' && !expected403 ? '403 no previsto'
      : res.cls === 'RATE_LIMITED' ? '429: límite de tasa'
      : res.cls === 'PROVIDER_ERROR' && serverErrors >= 2 ? 'segundo error 5xx'
      : res.cls === 'BAD_REQUEST' && limitProbe ? `rechazo de limit=${MARKET_SCAN_BUDGET.pageSize}`
      : res.cls === 'BUDGET_EXHAUSTED' ? 'presupuesto de solicitudes agotado' : null;
    if (stopped) entry.notes.push(`Detención inmediata: ${stopped}. Sin reintentos.`);
    return null;
  };
  const stock = (symbol, path, feed) => `https://data.alpaca.markets/v2/stocks/${encodeURIComponent(symbol)}/${path}?feed=${feed}`;
  const observe = (entry, trade, quote) => {
    const coherent = isNum(quote?.bp) && isNum(quote?.ap) && quote.bp > 0 && quote.ap >= quote.bp;
    entry.coverage = { ...entry.coverage, hasTrade: isNum(trade?.p) && trade.p > 0, tradeTimestamp: isTs(trade?.t) ? trade.t : null, hasCoherentQuote: coherent, quoteTimestamp: isTs(quote?.t) ? quote.t : null };
    if (entry.coverage.hasTrade) (entry.coverage.tradeTimestamp ? entry.found : entry.missing).push('latestTrade.t');
    if (coherent) (entry.coverage.quoteTimestamp ? entry.found : entry.missing).push('latestQuote.t');
    // PASS = hay una observación con precio y fecha de la fuente; sin fecha el backend no entrega precio fechado.
    entry.result = (entry.coverage.hasTrade && entry.coverage.tradeTimestamp) || (coherent && entry.coverage.quoteTimestamp) ? 'PASS' : 'FAIL';
    if (entry.result === 'FAIL') entry.notes.push('Sin operación ni cotización coherente con fecha de la fuente: el spot quedaría no disponible.');
  };

  let firstQuote = null;
  for (const [i, symbol] of symbols.entries()) {
    const e = base({ variant: `${symbol} feed=iex` }, 'ALPACA', '/v2/stocks/{symbol}/snapshot'); e.coverage.feed = 'iex'; results.push(e);
    const res = await request(e, stock(symbol, 'snapshot', 'iex'));
    if (stopped) return finish();
    if (res) { observe(e, res.json?.latestTrade, res.json?.latestQuote); if (i === 0) firstQuote = res.json?.latestQuote ?? null; }
  }
  const first = symbols[0];
  const sip = base({ variant: `${first} feed=sip` }, 'ALPACA', '/v2/stocks/{symbol}/snapshot'); sip.coverage.feed = 'sip'; results.push(sip);
  const sipRes = await request(sip, stock(first, 'snapshot', 'sip'), { expected403: true });
  if (stopped) return finish();
  if (sipRes) { observe(sip, sipRes.json?.latestTrade, sipRes.json?.latestQuote); sip.notes.push('feed=sip accesible con esta suscripción.'); }
  else if (sip.coverage.errorClass === 'FORBIDDEN_OR_NO_SUBSCRIPTION') { sip.result = 'INCONCLUSIVE'; sip.notes.push('403 previsto con feed=sip: coherente con un plan sin SIP reciente; el backend no cambia de feed ante el rechazo.'); }

  const latest = base({ variant: `${first} feed=iex` }, 'ALPACA', '/v2/stocks/{symbol}/quotes/latest'); latest.coverage.feed = 'iex'; results.push(latest);
  const latestRes = await request(latest, stock(first, 'quotes/latest', 'iex'));
  if (stopped) return finish();
  if (latestRes) {
    const q = latestRes.json?.quote;
    observe(latest, null, q);
    latest.coverage.sameQuoteAsSnapshot = Boolean(q?.t) && q.t === firstQuote?.t;
    latest.notes.push('Solo comparación con el snapshot: quotes/latest no vuelve a ser respaldo del spot.');
  }

  for (const symbol of symbols) {
    const e = base({ variant: `${symbol} ${from}..${to}` }, 'ALPACA', '/v1beta1/options/snapshots/{underlying}'); results.push(e);
    const occs = []; let token = null, pages = 0, withQuote = 0, withQuoteTime = 0, withGreeks = 0, failed = false;
    do {
      const res = await request(e, `https://data.alpaca.markets/v1beta1/options/snapshots/${encodeURIComponent(symbol)}?limit=${MARKET_SCAN_BUDGET.pageSize}&expiration_date_gte=${from}&expiration_date_lte=${to}${token ? `&page_token=${encodeURIComponent(token)}` : ''}`, { limitProbe: true });
      if (!res) { failed = true; break; }
      pages += 1;
      for (const [occ, snap] of Object.entries(res.json?.snapshots ?? {})) {
        occs.push(occ);
        const q = snap?.latestQuote;
        if (isNum(q?.bp) && isNum(q?.ap) && q.ap > 0 && q.ap >= q.bp) { withQuote += 1; if (isTs(q.t)) withQuoteTime += 1; }
        if (isNum(snap?.impliedVolatility) && isNum(snap?.greeks?.delta)) withGreeks += 1;
      }
      token = typeof res.json?.next_page_token === 'string' && res.json.next_page_token ? res.json.next_page_token : null;
    } while (token && pages < MARKET_SCAN_BUDGET.maxPages);
    const expirations = [...new Set(occs.map((o) => OCC_RE.exec(o)).filter(Boolean).map((m) => `20${m[2].slice(0, 2)}-${m[2].slice(2, 4)}-${m[2].slice(4, 6)}`))].sort();
    e.coverage = { ...e.coverage, pageSize: MARKET_SCAN_BUDGET.pageSize, pagesRead: pages, paginationExhausted: failed ? null : token === null, contractsReceived: occs.length, withQuote, withQuoteTime, withGreeks,
      expirationsObserved: expirations, outsideRange: expirations.filter((d) => d < from || d > to).length, orderedBySymbol: occs.every((o, i) => i === 0 || occs[i - 1] <= o) };
    if (stopped) return finish();
    if (failed) continue;
    e.found.push(`contratos=${occs.length}`, `páginas=${pages}`);
    if (e.coverage.outsideRange > 0) { e.result = 'FAIL'; e.notes.push('El proveedor devolvió vencimientos fuera del rango pedido: el backend los filtra, pero el filtro del proveedor no es fiable.'); }
    else if (token) { e.result = 'INCONCLUSIVE'; e.notes.push(`Token pendiente tras ${pages} páginas: la cobertura del backend sería INCOMPLETE (PAGE_LIMIT_REACHED).`); }
    else if (occs.length === 0) { e.result = 'INCONCLUSIVE'; e.notes.push('200 sin contratos en el rango: cadena vacía con cobertura COMPLETE; no prueba que no existan.'); }
    else e.result = 'PASS';
    if (withQuote > 0 && withQuoteTime < withQuote) e.notes.push(`${withQuote - withQuoteTime} cotizaciones sin hora de la fuente: su fecha quedaría ausente.`);
  }
  return finish();
}

export function formatMarkdown(rep) {
  const L = [`# Verificación de proveedores (${rep.meta.providers.join('+')}) — ${rep.meta.symbol} (${rep.meta.asOf})`, `Solicitudes: ${rep.meta.requestsUsed}/${rep.meta.maxRequests}. Resumen: ${JSON.stringify(rep.summary)}`, '',
    '| Proveedor | Endpoint | HTTP | Resultado | Encontrado | Ausente | Cobertura |', '|---|---|---|---|---|---|---|'];
  const name = (r) => `${r.endpoint}${r.variant ? ` (${r.variant})` : ''}`;
  for (const r of rep.results) L.push(`| ${r.provider} | ${name(r)} | ${r.http ?? '-'} | ${r.result} | ${r.found.join('; ') || '-'} | ${r.missing.join('; ') || '-'} | ${JSON.stringify(r.coverage)} |`);
  L.push('', '## Notas');
  for (const r of rep.results) for (const n of r.notes) L.push(`- [${r.provider} ${name(r)}] ${n}`);
  return rep.redact(L.join('\n'));
}

/**
 * Descubrimiento: SOLO `GET /v2/options/contracts`. Lista lo que Alpaca publica; no elige ningún contrato ni usa precios.
 * Estados: OK (cadena completa), EMPTY (200 sin contratos: no prueba que no existan), INCOMPLETE (paginación sin agotar), ERROR (HTTP/red/tope).
 */
export async function runDiscovery({ transport, keys, symbol, expiration, asOf, maxRequests = 3, minIntervalMs = 0, maxPages = 3, secrets = [], sleep, show = 100, sort = 'strike' }) {
  const client = createClient({ transport, maxRequests, minIntervalMs, secrets, sleep });
  client.keys = keys;
  const now = new Date(asOf), today = etDay(now);
  const { entry, rows = [] } = await checkAlpacaContracts(client, { symbol, expiration, today, maxPages });
  const contracts = rows.map((k) => ({ symbol: k?.symbol ?? null, strike: numStr(k?.strike_price) ? Number(k.strike_price) : null, type: k?.type ?? null, status: k?.status ?? null, tradable: k?.tradable ?? null,
    expiration: k?.expiration_date ?? null, openInterest: numStr(k?.open_interest) ? Number(k.open_interest) : null, openInterestDate: isDay(k?.open_interest_date) ? k.open_interest_date : null }));
  const valid = contracts.filter((c) => typeof c.symbol === 'string' && OCC_RE.test(c.symbol) && c.strike !== null && (c.type === 'call' || c.type === 'put'));
  const byStrike = (a, b) => a.strike - b.strike || String(a.type).localeCompare(String(b.type));
  valid.sort(sort === 'oi' ? (a, b) => (b.openInterest ?? -1) - (a.openInterest ?? -1) || byStrike(a, b) : byStrike);
  let status, message;
  if (entry.result === 'BLOCKED') { status = 'ERROR'; message = `Sin datos: ${entry.coverage.errorClass ?? 'error'}. No se interpreta como ausencia de contratos.`; }
  else if (entry.coverage.paginationExhausted === false) { status = 'INCOMPLETE'; message = `Paginación no agotada tras ${entry.coverage.pagesRead} páginas: la lista es PARCIAL; no la use como cadena completa.`; }
  else if (contracts.length === 0) { status = 'EMPTY'; message = 'Alpaca respondió 200 sin contratos: NO es evidencia de que no existan (revise símbolo, vencimiento, estado «active» por defecto y permisos).'; }
  else { status = 'OK'; message = `${contracts.length} contratos leídos; paginación agotada.`; }
  const strikes = valid.map((c) => c.strike);
  const summary = { contracts: contracts.length, listable: valid.length, notListable: contracts.length - valid.length, calls: valid.filter((c) => c.type === 'call').length, puts: valid.filter((c) => c.type === 'put').length,
    strikeMin: strikes.length ? Math.min(...strikes) : null, strikeMax: strikes.length ? Math.max(...strikes) : null, withOpenInterest: valid.filter((c) => c.openInterest !== null).length,
    openInterestDates: [...new Set(valid.map((c) => c.openInterestDate).filter(Boolean))], pagesRead: entry.coverage.pagesRead ?? 0, paginationExhausted: entry.coverage.paginationExhausted ?? null };
  return { meta: { mode: 'descubrimiento (solo GET /v2/options/contracts)', symbol, expiration, asOf: now.toISOString(), requestsUsed: client.used, maxRequests, selectedContract: null }, status, message, summary, contracts: valid.slice(0, show), shown: Math.min(show, valid.length), entry, redact: client.redact };
}

export function formatDiscovery(rep) {
  const L = [`# Descubrimiento de contratos — ${rep.meta.symbol} ${rep.meta.expiration}`, `Estado: **${rep.status}** — ${rep.message}`, `Solicitudes: ${rep.meta.requestsUsed}/${rep.meta.maxRequests}. Resumen: ${JSON.stringify(rep.summary)}`];
  if (rep.entry.http !== null && rep.entry.coverage.rateLimitHeadersObserved) L.push(`Cabeceras de límite observadas: ${JSON.stringify(rep.entry.coverage.rateLimitHeadersObserved)}`);
  if (rep.contracts.length) {
    L.push('', `Mostrando ${rep.shown} de ${rep.summary.listable}. Ningún contrato fue seleccionado: elija uno y use su símbolo OCC en --contract.`, '', '| Símbolo OCC | Strike | Tipo | Estado | Operable | Open Interest | Fecha OI |', '|---|---|---|---|---|---|---|');
    for (const c of rep.contracts) L.push(`| ${c.symbol} | ${c.strike} | ${c.type} | ${c.status ?? '-'} | ${c.tradable ?? '-'} | ${c.openInterest ?? '-'} | ${c.openInterestDate ?? '-'} |`);
  }
  if (rep.summary.notListable > 0) L.push('', `${rep.summary.notListable} contratos con campos inválidos no se listan.`);
  const issues = [...rep.entry.missing, ...rep.entry.notes]; if (issues.length) { L.push('', '## Observaciones'); for (const n of issues) L.push(`- ${n}`); }
  return rep.redact(L.join('\n'));
}

const intArg = (raw, def, min, max, label) => {
  if (raw === undefined) return def;
  const n = Number(raw);
  if (!Number.isInteger(n) || n < min || n > max) throw new Error(`${label} debe ser un entero entre ${min} y ${max}.`);
  return n;
};

export async function main(argv, env) {
  const arg = (n, d) => { const i = argv.indexOf(n); return i >= 0 ? argv[i + 1] : d; };
  const real = argv.includes('--real');
  const fx = await import('./fixtures.mjs');
  let providers, transport, keys, secrets = [], asOf, expiration, contract, symbol, feedProbe, limits;
  const discover = argv.includes('--discover');
  if (argv.includes('--market-scan')) return marketScanMain(argv, env, arg, real, fx);
  try {
    if (discover) { // el descubrimiento es solo de Alpaca
      providers = parseProviders(arg('--providers', 'ALPACA'));
      if (providers.length !== 1 || providers[0] !== 'ALPACA') throw new Error('--discover solo admite --providers ALPACA.');
    } else providers = parseProviders(real ? arg('--providers') : arg('--providers', 'ALPACA,FINNHUB'));
  } catch (e) { console.error(e.message); return real && !discover ? 4 : 2; }
  let show, sort;
  try { show = intArg(arg('--show'), 100, 1, 1000, '--show'); sort = arg('--sort', 'strike'); if (!['strike', 'oi'].includes(sort)) throw new Error('--sort debe ser strike u oi.'); } catch (e) { console.error(e.message); return 2; }
  if (real) {
    // Orden: autorización → entradas válidas → límites. Nada de red hasta aquí.
    try { assertRealAuthorized(argv, env, providers); } catch (e) { console.error(e.message); return 4; }
    if (arg('--as-of') !== undefined || arg('--scenario') !== undefined) { console.error('--as-of y --scenario no se admiten en modo real.'); return 2; }
    const now = new Date(); asOf = now.toISOString();
    symbol = arg('--symbol'); expiration = arg('--expiration'); contract = arg('--contract');
    try {
      validateRealInputs({ symbol, expiration, contract, todayEt: etDay(now), simValues: [fx.SIM_EXPIRATION, fx.SIM_CONTRACT], requireContract: !discover });
      // Presupuestos conservadores por defecto y topes duros (el descubrimiento usa como mucho --max-pages solicitudes).
      limits = { maxRequests: intArg(arg('--max-requests'), discover ? 3 : 12, 1, 30, '--max-requests'), maxPages: intArg(arg('--max-pages'), 3, 1, 5, '--max-pages'),
        minIntervalMs: intArg(arg('--min-interval-ms'), 1000, 250, 60_000, '--min-interval-ms'), timeoutMs: intArg(arg('--timeout-ms'), 10_000, 1000, 30_000, '--timeout-ms') };
    } catch (e) { console.error(e.message); return 2; }
    keys = {}; secrets = [];
    if (providers.includes('ALPACA')) { keys.alpaca = { 'APCA-API-KEY-ID': env.ALPACA_API_KEY_ID, 'APCA-API-SECRET-KEY': env.ALPACA_API_SECRET_KEY }; secrets.push(env.ALPACA_API_KEY_ID, env.ALPACA_API_SECRET_KEY); }
    if (providers.includes('FINNHUB')) { keys.finnhub = { 'X-Finnhub-Token': env.FINNHUB_API_KEY }; secrets.push(env.FINNHUB_API_KEY); }
    // redirect:'error': una redirección nunca reenvía las credenciales a otro host.
    transport = (url, init) => fetch(url, { ...init, redirect: 'error', signal: AbortSignal.timeout(limits.timeoutMs) });
    feedProbe = providers.includes('ALPACA') && !argv.includes('--no-feed-probe');
  } else {
    const scenario = arg('--scenario', 'ok');
    if (!fx.SCENARIOS[scenario]) { console.error(`Escenario desconocido: ${scenario}. Disponibles: ${Object.keys(fx.SCENARIOS).join(', ')}`); return 2; }
    transport = fx.makeTransport(scenario);
    keys = { finnhub: { 'X-Finnhub-Token': 'sim' }, alpaca: { 'APCA-API-KEY-ID': 'sim', 'APCA-API-SECRET-KEY': 'sim' } };
    asOf = arg('--as-of', fx.SIM_AS_OF); symbol = arg('--symbol', 'AAPL'); expiration = arg('--expiration', fx.SIM_EXPIRATION); contract = arg('--contract', fx.SIM_CONTRACT);
    if (!/^\d{4}-\d{2}-\d{2}$/.test(expiration)) { console.error('Vencimiento inválido.'); return 2; }
    try { limits = { maxRequests: intArg(arg('--max-requests'), 30, 1, 100, '--max-requests'), maxPages: intArg(arg('--max-pages'), 3, 1, 10, '--max-pages'), minIntervalMs: 0 }; } catch (e) { console.error(e.message); return 2; }
    feedProbe = argv.includes('--feed-probe');
  }
  if (discover) {
    const d = await runDiscovery({ transport, keys, secrets, symbol, expiration, asOf, show, sort, ...limits });
    console.log(formatDiscovery(d));
    const o = arg('--json');
    if (o) { const { writeFileSync } = await import('node:fs'); writeFileSync(o, d.redact(JSON.stringify({ meta: d.meta, status: d.status, message: d.message, summary: d.summary, contracts: d.contracts }, null, 2))); }
    return d.status === 'ERROR' ? 5 : 0;
  }
  const rep = await runVerification({ transport, keys, secrets, providers, feedProbe, symbol, expiration, contract, asOf, ...limits });
  console.log(formatMarkdown(rep));
  const out = arg('--json');
  if (out) { const { writeFileSync } = await import('node:fs'); writeFileSync(out, rep.redact(JSON.stringify({ meta: rep.meta, summary: rep.summary, results: rep.results }, null, 2))); }
  return 0;
}

/** `--market-scan`: verificación DE-12. Símbolos y presupuesto fijos; el modo real exige la misma autorización escrita. */
async function marketScanMain(argv, env, arg, real, fx) {
  let transport, keys, secrets = [], asOf, minIntervalMs = 0;
  if (real) {
    try { assertRealAuthorized(argv, env, ['ALPACA']); } catch (e) { console.error(e.message); return 4; }
    for (const flag of ['--as-of', '--scenario', '--symbol', '--max-requests', '--max-pages']) if (arg(flag) !== undefined) { console.error(`${flag} no se admite con --market-scan en modo real: símbolos y presupuesto son fijos.`); return 2; }
    asOf = new Date().toISOString(); minIntervalMs = 1000;
    keys = { alpaca: { 'APCA-API-KEY-ID': env.ALPACA_API_KEY_ID, 'APCA-API-SECRET-KEY': env.ALPACA_API_SECRET_KEY } };
    secrets = [env.ALPACA_API_KEY_ID, env.ALPACA_API_SECRET_KEY];
    // redirect:'error': una redirección nunca reenvía las credenciales a otro host.
    transport = (url, init) => fetch(url, { ...init, redirect: 'error', signal: AbortSignal.timeout(10_000) });
  } else {
    const scenario = arg('--scenario', 'ok');
    if (!fx.SCENARIOS[scenario]) { console.error(`Escenario desconocido: ${scenario}. Disponibles: ${Object.keys(fx.SCENARIOS).join(', ')}`); return 2; }
    transport = fx.makeTransport(scenario);
    keys = { alpaca: { 'APCA-API-KEY-ID': 'sim', 'APCA-API-SECRET-KEY': 'sim' } };
    asOf = arg('--as-of', fx.SIM_AS_OF);
  }
  const rep = await runMarketScanVerification({ transport, keys, secrets, asOf, minIntervalMs });
  console.log(formatMarkdown(rep));
  if (rep.meta.stopped) console.log(`\nDETENIDA: ${rep.meta.stopped}.`);
  const out = arg('--json');
  if (out) { const { writeFileSync } = await import('node:fs'); writeFileSync(out, rep.redact(JSON.stringify({ meta: rep.meta, summary: rep.summary, results: rep.results }, null, 2))); }
  return rep.meta.stopped ? 5 : 0;
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  main(process.argv.slice(2), process.env).then((c) => { process.exitCode = c; }, (e) => { console.error('Verificación fallida:', e?.message ?? e); process.exitCode = 1; });
}
