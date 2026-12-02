// Fase 6B.1: pruebas sintéticas del verificador de proveedores. Sin red ni credenciales reales: `fetch` global se vigila y no debe usarse.
import { afterEach, describe, expect, it, vi } from 'vitest';
// @ts-expect-error módulo .mjs sin tipos
import * as V from '../../scripts/provider-verifier/verify-providers.mjs';
// @ts-expect-error módulo .mjs sin tipos
import * as FX from '../../scripts/provider-verifier/fixtures.mjs';
import { CoreFeedService, type FeedCapability } from '../../projects/rest-api/options_api/src/services/f2a/coreFeeds.js';

const keys = { finnhub: { 'X-Finnhub-Token': 'FINNSECRET123' }, alpaca: { 'APCA-API-KEY-ID': 'ALPKEY12345', 'APCA-API-SECRET-KEY': 'ALPSECRET123' } };
const secrets = ['FINNSECRET123', 'ALPKEY12345', 'ALPSECRET123'];
const run = async (scenario: string, extra: Record<string, unknown> = {}) => {
  const log: Array<{ url: string; method: string; headers: string[] }> = [];
  const rep = await V.runVerification({ transport: FX.makeTransport(scenario, log), keys, secrets, symbol: 'AAPL', expiration: FX.SIM_EXPIRATION, contract: FX.SIM_CONTRACT, asOf: FX.SIM_AS_OF, ...extra });
  const by = (provider: string, endpoint: string, n = 0) => rep.results.filter((r: any) => r.provider === provider && r.endpoint === endpoint)[n];
  return { rep, log, by };
};
const networkGuard = () => vi.spyOn(globalThis, 'fetch').mockImplementation(() => { throw new Error('RED NO PERMITIDA EN PRUEBAS'); });
afterEach(() => vi.restoreAllMocks());

describe('lista cerrada de solicitudes (solo GET de lectura)', () => {
  it('acepta únicamente los endpoints de lectura previstos', () => {
    for (const u of ['https://finnhub.io/api/v1/stock/metric?symbol=AAPL&metric=all', 'https://finnhub.io/api/v1/stock/filings?symbol=AAPL', 'https://finnhub.io/api/v1/calendar/earnings?from=a&to=b',
      'https://paper-api.alpaca.markets/v2/options/contracts?x=1', 'https://data.alpaca.markets/v1beta1/options/bars?symbols=X', 'https://data.alpaca.markets/v1beta1/options/snapshots/AAPL?limit=10', 'https://data.alpaca.markets/v1beta1/news?symbols=AAPL'])
      expect(() => V.checkAllowed('GET', u)).not.toThrow();
  });
  it.each([
    ['POST', 'https://paper-api.alpaca.markets/v2/options/contracts'],
    ['GET', 'https://paper-api.alpaca.markets/v2/orders'],
    ['GET', 'https://paper-api.alpaca.markets/v2/account'],
    ['GET', 'https://api.alpaca.markets/v2/positions'],
    ['GET', 'https://data.alpaca.markets/v1beta1/options/snapshots/AAPL/extra'],
    ['GET', 'http://finnhub.io/api/v1/stock/metric'],
    ['GET', 'https://finnhub.io/api/v1/stock/metric?token=ABCDEF'],
    ['GET', 'https://user:pw@finnhub.io/api/v1/stock/metric'],
    ['GET', 'https://finnhub.io.evil.example/api/v1/stock/metric'],
    ['DELETE', 'https://data.alpaca.markets/v1beta1/news'],
  ])('rechaza %s %s', (m, u) => expect(() => V.checkAllowed(m, u)).toThrow());
  it('una solicitud no permitida no llega al transporte', async () => {
    const transport = vi.fn(); const c = V.createClient({ transport });
    await expect(c.get('https://paper-api.alpaca.markets/v2/orders')).rejects.toThrow(); expect(transport).not.toHaveBeenCalled();
  });
});

describe('modo real deshabilitado por defecto', () => {
  it('exige indicador, autorización explícita y las variables de los proveedores elegidos', () => {
    expect(() => V.assertRealAuthorized([], {})).toThrow();
    expect(() => V.assertRealAuthorized(['--real'], {})).toThrow(/DESHABILITADO/);
    expect(() => V.assertRealAuthorized(['--real'], { PROVIDER_VERIFY_REAL_AUTHORIZED: V.REAL_AUTH_TOKEN }, ['ALPACA', 'FINNHUB'])).toThrow(/Falta/);
    expect(() => V.assertRealAuthorized(['--real'], { PROVIDER_VERIFY_REAL_AUTHORIZED: V.REAL_AUTH_TOKEN, FINNHUB_API_KEY: 'a', ALPACA_API_KEY_ID: 'b', ALPACA_API_SECRET_KEY: 'c' }, ['ALPACA', 'FINNHUB'])).not.toThrow();
  });
  it('--real sin autorización termina con código 4 sin tocar la red', async () => {
    const f = networkGuard(); const err = vi.spyOn(console, 'error').mockImplementation(() => {});
    expect(await V.main(['--real'], { FINNHUB_API_KEY: 'a', ALPACA_API_KEY_ID: 'b', ALPACA_API_SECRET_KEY: 'c' })).toBe(4);
    expect(f).not.toHaveBeenCalled(); expect(err).toHaveBeenCalled();
  });
  it('la simulación por CLI no usa la red ni credenciales', async () => {
    const f = networkGuard(); vi.spyOn(console, 'log').mockImplementation(() => {});
    expect(await V.main(['--scenario', 'ok'], {})).toBe(0); expect(f).not.toHaveBeenCalled();
  });
});

describe('seguridad del cliente', () => {
  it('solo GET, solo hosts permitidos, credenciales solo en cabeceras y nunca en el informe', async () => {
    const { rep, log } = await run('ok');
    expect(log.length).toBeGreaterThan(0);
    for (const l of log) { expect(l.method).toBe('GET'); expect(() => V.checkAllowed('GET', l.url)).not.toThrow(); for (const s of secrets) expect(l.url).not.toContain(s); }
    const text = V.formatMarkdown(rep) + JSON.stringify(rep.results);
    for (const s of secrets) expect(text).not.toContain(s);
  });
  it('una clave repetida por el proveedor en el cuerpo de un error se redacta', async () => {
    const transport = async () => new Response(JSON.stringify({ message: 'bad key FINNSECRET123 ALPSECRET123' }), { status: 403 });
    const rep = await V.runVerification({ transport, keys, secrets, expiration: FX.SIM_EXPIRATION, contract: FX.SIM_CONTRACT, asOf: FX.SIM_AS_OF });
    const text = V.formatMarkdown(rep);
    expect(text).toContain('[REDACTED]'); for (const s of secrets) expect(text).not.toContain(s);
  });
  it('tope de solicitudes: no se excede y el resto queda BLOCKED/BUDGET_EXHAUSTED', async () => {
    const { rep, log } = await run('ok', { maxRequests: 3 });
    expect(log.length).toBe(3); expect(rep.meta.requestsUsed).toBe(3);
    expect(rep.results.filter((r: any) => r.coverage.errorClass === 'BUDGET_EXHAUSTED').length).toBeGreaterThan(0);
  });
  it('sin reintentos: un 429 o 500 se pide una sola vez', async () => {
    const { log } = await run('http-errors');
    const counts = new Map<string, number>(); for (const l of log) counts.set(l.url, (counts.get(l.url) ?? 0) + 1);
    expect([...counts.values()].every((n) => n === 1)).toBe(true);
  });
  it('espaciado configurable entre solicitudes (sin suponer un límite de tasa)', async () => {
    const waits: number[] = [];
    await run('ok', { minIntervalMs: 500, sleep: async (ms: number) => { waits.push(ms); } });
    expect(waits.length).toBeGreaterThan(0); expect(waits.every((w) => w > 0 && w <= 500)).toBe(true);
  });
});

describe('resultados con respuestas ficticias', () => {
  it('completas: todo PASS; contratos agotan la paginación; la cotización tiene hora de la fuente', async () => {
    const { rep, by } = await run('ok');
    expect(rep.summary).toEqual({ PASS: 8 });
    expect(by('ALPACA', '/v2/options/contracts').coverage).toMatchObject({ paginationExhausted: true, contracts: 10, openInterestDates: ['2026-11-11'] });
  });
  it('incompletas: nada se promueve a PASS; vacío ≠ ausencia; sin cero inventado', async () => {
    const { by } = await run('incomplete');
    expect(by('FINNHUB', '/api/v1/stock/metric').result).toBe('FAIL');
    expect(by('FINNHUB', '/api/v1/stock/metric').missing).toEqual(expect.arrayContaining(['debtToEquity', 'operatingMargin', 'quickRatio']));
    expect(by('FINNHUB', '/api/v1/stock/filings').result).toBe('FAIL');
    const earn = by('FINNHUB', '/api/v1/calendar/earnings');
    expect(earn.result).toBe('INCONCLUSIVE'); expect(earn.notes.join(' ')).toMatch(/NO es evidencia/);
    expect(by('ALPACA', '/v2/options/contracts').result).toBe('FAIL');
    expect(by('ALPACA', '/v1beta1/options/bars', 0).result).toBe('INCONCLUSIVE');
    expect(by('ALPACA', '/v1beta1/options/bars', 0).coverage.priorSessionsWithBar).toBeLessThan(20);
    expect(by('ALPACA', '/v1beta1/options/bars', 1)).toMatchObject({ result: 'INCONCLUSIVE', coverage: { symbolsWithoutBar: 5 } });
    expect(by('ALPACA', '/v1beta1/options/snapshots/{underlying}').result).toBe('FAIL');
    expect(by('ALPACA', '/v1beta1/news').result).toBe('INCONCLUSIVE');
  });
  it('OI ausente o con fechas mixtas: FAIL con el motivo', async () => {
    const { by } = await run('mixed-oi');
    const c = by('ALPACA', '/v2/options/contracts');
    expect(c.result).toBe('FAIL'); expect(c.missing.join(' ')).toMatch(/sin open_interest/); expect(c.missing.join(' ')).toMatch(/no única/);
  });
  it('errores HTTP: clases distintas, cabeceras de límite solo observadas, sin interpretar datos', async () => {
    const { by } = await run('http-errors');
    expect(by('FINNHUB', '/api/v1/stock/metric').coverage.errorClass).toBe('AUTH_REJECTED');
    expect(by('FINNHUB', '/api/v1/stock/filings').coverage.errorClass).toBe('FORBIDDEN_OR_NO_SUBSCRIPTION');
    expect(by('FINNHUB', '/api/v1/calendar/earnings').coverage).toMatchObject({ errorClass: 'RATE_LIMITED', rateLimitHeadersObserved: { 'x-ratelimit-limit': '100', 'x-ratelimit-remaining': '0' } });
    expect(by('ALPACA', '/v2/options/contracts').coverage.errorClass).toBe('FORBIDDEN_OR_NO_SUBSCRIPTION');
    expect(by('ALPACA', '/v1beta1/options/bars', 0).coverage.errorClass).toBe('RATE_LIMITED');
    expect(by('ALPACA', '/v1beta1/options/bars', 1).coverage.errorClass).toBe('PROVIDER_ERROR');
    expect(by('ALPACA', '/v1beta1/options/snapshots/{underlying}').coverage.errorClass).toBe('BAD_REQUEST');
    expect(by('ALPACA', '/v1beta1/news').coverage.errorClass).toBe('BAD_REQUEST');
    for (const r of by('ALPACA', '/v1beta1/news') ? [by('ALPACA', '/v1beta1/news')] : []) expect(r.result).toBe('BLOCKED');
  });
  it('riesgos de orden/zona horaria: períodos ascendentes, filings truncados sin orden reciente y fecha UTC≠ET', async () => {
    const { by } = await run('order-risk');
    const m = by('FINNHUB', '/api/v1/stock/metric');
    expect(m.result).toBe('FAIL'); expect(m.coverage.quarterlyPeriods.order).toBe('NOT_NEWEST_FIRST');
    const f = by('FINNHUB', '/api/v1/stock/filings');
    expect(f.result).toBe('INCONCLUSIVE'); expect(f.coverage).toMatchObject({ returned: 250, order: 'OLDEST_FIRST' }); expect(f.coverage).not.toHaveProperty('truncatedAt250');
    const b = by('ALPACA', '/v1beta1/options/bars', 0);
    expect(b.result).toBe('FAIL'); expect(b.coverage.dateSliceDiffersFromEtDate).toBeGreaterThan(0);
  });
  it('paginación: se lee hasta agotar; si nunca termina, FAIL por tope sin pedir más páginas', async () => {
    const p = await run('paginated');
    expect(p.by('ALPACA', '/v2/options/contracts')).toMatchObject({ result: 'PASS', coverage: { pagesRead: 3, contracts: 10, paginationExhausted: true } });
    const c = await run('cap');
    const e = c.by('ALPACA', '/v2/options/contracts');
    expect(e.result).toBe('FAIL'); expect(e.coverage).toMatchObject({ pagesRead: 3, paginationExhausted: false });
    expect(c.log.filter((l) => l.url.includes('/v2/options/contracts')).length).toBe(3);
  });
});

// ---- Contraste con los adaptadores de producción (sin modificarlos) ----
const asPort = (code: Record<string, string>) => ({ async resolve(cap: FeedCapability) { return code[cap] ? { ok: true as const, providerCode: code[cap]!, credentials: { apiKey: 'k', secretKey: 's' } } : { ok: false as const, reason: 'NOT_CONFIGURED' as const }; } });
const svc = (scenario: string, ports: Record<string, string>) => new CoreFeedService({ providers: asPort(ports) as any, fetcher: (url, init) => FX.makeTransport(scenario)(url, init), now: () => new Date(FX.SIM_AS_OF) });
const allPorts = { FUNDAMENTALS: 'FINNHUB', CORPORATE_ACTIONS: 'FINNHUB', NEWS: 'ALPACA', OPTION_CHAIN: 'ALPACA', OPTION_VOLUME_HISTORY: 'ALPACA' };

describe('contraste verificador ↔ adaptadores (misma fixture)', () => {
  it('las respuestas completas son aceptadas por los adaptadores reales', async () => {
    const s = svc('ok', allPorts);
    expect((await s.fundamental('AAPL', 'MONGODB')).status).toBe('OK');
    expect((await s.institucional('AAPL', FX.SIM_EXPIRATION, FX.SIM_CONTRACT, 200, 'MONGODB')).status).toBe('OK');
  });
  it('las respuestas incompletas (que el verificador marca) dejan a los adaptadores en UNAVAILABLE o con cobertura declarada', async () => {
    const s = svc('incomplete', allPorts);
    expect((await s.fundamental('AAPL', 'MONGODB')).status).toBe('UNAVAILABLE');
    // El interés abierto parcial ya no rechaza la cadena: el feed la entrega declarando su cobertura y el mínimo de
    // política decide en el evaluador (INS-06-D, INS-09). Aquí faltan las dos patas del strike 190: 4 de 5 strikes.
    const parcial = await s.institucional('AAPL', FX.SIM_EXPIRATION, FX.SIM_CONTRACT, 200, 'MONGODB');
    expect(parcial.status).toBe('OK');
    expect(parcial.status === 'OK' && (parcial.payload.institutionalInput as any).market.oiCoverage)
      .toEqual({ publishedContracts: 8, totalContracts: 10, usableStrikes: 4, totalStrikes: 5 });
    // La incoherencia ESTRUCTURAL (fechas de OI mixtas) sigue rechazando, que es distinto de la cobertura parcial.
    expect((await svc('mixed-oi', allPorts).institucional('AAPL', FX.SIM_EXPIRATION, FX.SIM_CONTRACT, 200, 'MONGODB')).status).toBe('UNAVAILABLE');
  });
  it('calendario vacío → el adaptador mantiene UNKNOWN y el verificador lo trata como INCONCLUSIVE (coherentes)', async () => {
    const r = await svc('incomplete', allPorts).noticias('AAPL', FX.SIM_EXPIRATION, { lookbackHours: 72, freshnessLimitSeconds: 3600 }, 'MONGODB');
    expect(r.status).toBe('OK');
    if (r.status === 'OK') expect((r.payload.earnings as { status: string }).status).toBe('UNKNOWN');
  });
  // Antes caracterizaba el defecto (429 → PROVIDER_UNREACHABLE). Corregido en 6C.2 D2–D5 (MDS-13): el 429 es RATE_LIMITED.
  it('el 429 del proveedor se reporta como RATE_LIMITED, igual que lo distingue el verificador', async () => {
    const r = await svc('http-errors', allPorts).fundamental('AAPL', 'MONGODB');
    expect(r).toMatchObject({ status: 'UNAVAILABLE', reasonCode: 'PROVIDER_REJECTED' }); // 401 de Finnhub en este escenario
    const s429 = new CoreFeedService({ providers: asPort(allPorts) as any, fetcher: async () => new Response('{}', { status: 429 }), now: () => new Date(FX.SIM_AS_OF) });
    expect(await s429.fundamental('AAPL', 'MONGODB')).toMatchObject({ status: 'UNAVAILABLE', reasonCode: 'RATE_LIMITED' });
  });
  it('RIESGO REPORTADO: con períodos ascendentes el adaptador toma el índice [0] (el más antiguo) como periodEnd', async () => {
    const r = await svc('order-risk', allPorts).fundamental('AAPL', 'MONGODB');
    expect(r.status).toBe('OK');
    if (r.status === 'OK') expect((r.payload.fundamentalInput as { periodEnd?: string }).periodEnd).toBe('2025-12-27');
  });
});
