// Fase 6B.2 (ajuste): modo de descubrimiento de contratos. Todo sintético: sin red ni credenciales reales.
import { afterEach, describe, expect, it, vi } from 'vitest';
// @ts-expect-error módulo .mjs sin tipos
import * as V from '../../scripts/provider-verifier/verify-providers.mjs';
// @ts-expect-error módulo .mjs sin tipos
import * as FX from '../../scripts/provider-verifier/fixtures.mjs';

const keys = { alpaca: { 'APCA-API-KEY-ID': 'ALPKEY12345', 'APCA-API-SECRET-KEY': 'ALPSECRET123' } };
const secrets = ['ALPKEY12345', 'ALPSECRET123'];
const ENV = { PROVIDER_VERIFY_REAL_AUTHORIZED: V.REAL_AUTH_TOKEN, ALPACA_API_KEY_ID: 'ALPKEY12345', ALPACA_API_SECRET_KEY: 'ALPSECRET123' };
const discover = (scenario: string, extra: Record<string, unknown> = {}, log: any[] = []) =>
  V.runDiscovery({ transport: FX.makeTransport(scenario, log), keys, secrets, symbol: 'AAPL', expiration: FX.SIM_EXPIRATION, asOf: FX.SIM_AS_OF, ...extra });
const nextFriday = () => { let d = new Date(Date.now() + 30 * 86_400_000); while (d.getUTCDay() !== 5 || d.toISOString().slice(0, 10) === FX.SIM_EXPIRATION) d = new Date(d.getTime() + 86_400_000); return d.toISOString().slice(0, 10); };
afterEach(() => vi.restoreAllMocks());

describe('descubrimiento de contratos (simulado)', () => {
  it('lista símbolos OCC, strike, tipo, estado, Open Interest y su fecha; solo consulta /v2/options/contracts; no selecciona nada', async () => {
    const log: any[] = []; const rep = await discover('ok', {}, log);
    expect(rep.status).toBe('OK'); expect(rep.summary).toMatchObject({ contracts: 10, listable: 10, calls: 5, puts: 5, strikeMin: 190, strikeMax: 210, withOpenInterest: 10, openInterestDates: ['2026-11-11'], paginationExhausted: true });
    expect(rep.contracts[0]).toEqual({ symbol: 'AAPL261218C00190000', strike: 190, type: 'call', status: 'active', tradable: true, expiration: FX.SIM_EXPIRATION, openInterest: 19000, openInterestDate: '2026-11-11' });
    expect(rep.meta.selectedContract).toBeNull(); expect(rep.meta.requestsUsed).toBe(1);
    expect(log.length).toBe(1); expect(new URL(log[0].url).pathname).toBe('/v2/options/contracts'); expect(log[0].method).toBe('GET');
    const md = V.formatDiscovery(rep); expect(md).toContain('AAPL261218C00190000'); expect(md).toMatch(/Ningún contrato fue seleccionado/);
  });
  it('orden por strike (por defecto) u Open Interest, sin marcar «mejor»; --show limita las filas', async () => {
    const s = await discover('ok'); expect(s.contracts.map((c: any) => c.strike)).toEqual([190, 190, 195, 195, 200, 200, 205, 205, 210, 210]);
    const o = await discover('ok', { sort: 'oi', show: 3 }); expect(o.contracts.map((c: any) => c.strike)).toEqual([210, 210, 205]); expect(o.shown).toBe(3);
    expect(V.formatDiscovery(o)).toMatch(/Mostrando 3 de 10/);
  });
  it('respuesta vacía ≠ error ≠ incompleta', async () => {
    const empty = await discover('empty-chain'); expect(empty.status).toBe('EMPTY'); expect(empty.message).toMatch(/NO es evidencia de que no existan/); expect(empty.contracts).toEqual([]);
    const err = await discover('http-errors'); expect(err.status).toBe('ERROR'); expect(err.entry.coverage.errorClass).toBe('FORBIDDEN_OR_NO_SUBSCRIPTION'); expect(err.message).toMatch(/No se interpreta como ausencia/);
    const log: any[] = []; const cap = await discover('cap', { maxPages: 3 }, log);
    expect(cap.status).toBe('INCOMPLETE'); expect(cap.message).toMatch(/PARCIAL/); expect(log.length).toBe(3); expect(cap.contracts.length).toBeGreaterThan(0);
  });
  it('paginación agotada: OK con todas las páginas; Open Interest ausente se muestra sin inventarlo', async () => {
    const p = await discover('paginated'); expect(p.status).toBe('OK'); expect(p.summary).toMatchObject({ pagesRead: 3, contracts: 10 });
    const m = await discover('mixed-oi'); expect(m.status).toBe('OK'); expect(m.contracts.filter((c: any) => c.openInterest === null).length).toBe(1);
    expect(m.entry.missing.join(' ')).toMatch(/sin open_interest/); expect(V.formatDiscovery(m)).toMatch(/\| - \| 2026-11-11 \|/);
  });
  it('tope de solicitudes respetado y sin claves en el informe', async () => {
    const log: any[] = []; const rep = await discover('cap', { maxRequests: 2 }, log);
    expect(log.length).toBe(2); expect(rep.status).toBe('ERROR'); // tope alcanzado en la 3.ª página: se declara, no se oculta
    const text = V.formatDiscovery(await discover('ok')); for (const s of secrets) expect(text).not.toContain(s);
  });
  it('lo descubierto se puede usar luego para la verificación completa (el contrato figura en la cadena)', async () => {
    const d = await discover('ok'); const pick = d.contracts.find((c: any) => c.strike === 200 && c.type === 'call').symbol;
    const rep = await V.runVerification({ transport: FX.makeTransport('ok'), keys, providers: ['ALPACA'], expiration: FX.SIM_EXPIRATION, contract: pick, asOf: FX.SIM_AS_OF });
    expect(rep.results.find((r: any) => r.endpoint === '/v2/options/contracts').coverage.selectedContractListed).toBe(true);
    expect(rep.summary).toEqual({ PASS: 5 });
  });
});

describe('descubrimiento por CLI', () => {
  it('simulación: no usa la red y devuelve 0; escenario con error devuelve 5', async () => {
    const f = vi.spyOn(globalThis, 'fetch'); vi.spyOn(console, 'log').mockImplementation(() => {});
    expect(await V.main(['--discover', '--scenario', 'ok'], {})).toBe(0);
    expect(await V.main(['--discover', '--scenario', 'empty-chain'], {})).toBe(0);
    expect(await V.main(['--discover', '--scenario', 'http-errors'], {})).toBe(5);
    expect(f).not.toHaveBeenCalled();
  });
  it.each([
    ['--discover y --providers FINNHUB', ['--providers', 'FINNHUB'], ENV, 2], ['--sort inválido', ['--sort', 'precio'], ENV, 2], ['--show fuera de rango', ['--show', '5000'], ENV, 2],
    ['con --contract', ['--contract', 'AAPL261211C00200000'], ENV, 2], ['sin autorización', [], { ...ENV, PROVIDER_VERIFY_REAL_AUTHORIZED: undefined }, 4],
    ['sin claves Alpaca', [], { PROVIDER_VERIFY_REAL_AUTHORIZED: V.REAL_AUTH_TOKEN }, 4], ['con --scenario', ['--scenario', 'ok'], ENV, 2], ['con --as-of', ['--as-of', '2026-11-12T15:00:00Z'], ENV, 2],
    ['max-pages > 5', ['--max-pages', '6'], ENV, 2],
  ])('real: rechaza %s antes de cualquier solicitud', async (_n, extra, env, code) => {
    const exp = nextFriday(); const f = vi.spyOn(globalThis, 'fetch'); vi.spyOn(console, 'error').mockImplementation(() => {});
    expect(await V.main(['--real', '--discover', '--symbol', 'AAPL', '--expiration', exp, ...(extra as string[])], env as any)).toBe(code);
    expect(f).not.toHaveBeenCalled();
  });
  it('real: exige símbolo y vencimiento válidos (sin fecha ficticia ni pasada ni de fin de semana)', async () => {
    const f = vi.spyOn(globalThis, 'fetch'); vi.spyOn(console, 'error').mockImplementation(() => {});
    for (const args of [[], ['--symbol', 'AAPL'], ['--symbol', 'AAPL', '--expiration', '2020-01-17'], ['--symbol', 'AAPL', '--expiration', '2027-01-02'], ['--symbol', 'AAPL', '--expiration', FX.SIM_EXPIRATION]])
      expect(await V.main(['--real', '--discover', ...args], ENV)).toBe(2);
    expect(f).not.toHaveBeenCalled();
  });
  it('real con entradas válidas: sin FINNHUB_API_KEY; una sola ruta GET a paper-api; cabeceras APCA; sin redirecciones; dentro del presupuesto; claves redactadas', async () => {
    const calls: any[] = [];
    vi.spyOn(globalThis, 'fetch').mockImplementation((async (url: string, init: any) => { calls.push({ url: String(url), init }); return new Response('forbidden ALPKEY12345', { status: 403 }); }) as any);
    const out: string[] = []; vi.spyOn(console, 'log').mockImplementation((s: string) => { out.push(String(s)); });
    expect(await V.main(['--real', '--discover', '--symbol', 'AAPL', '--expiration', nextFriday(), '--min-interval-ms', '250'], ENV)).toBe(5);
    expect(calls.length).toBe(1); // 403 en la primera página: no hay más
    const u = new URL(calls[0].url);
    expect(u.hostname).toBe('paper-api.alpaca.markets'); expect(u.pathname).toBe('/v2/options/contracts'); expect(u.searchParams.get('underlying_symbols')).toBe('AAPL');
    expect(calls[0].init).toMatchObject({ method: 'GET', redirect: 'error' }); expect(calls[0].init.signal).toBeDefined();
    expect(Object.keys(calls[0].init.headers).sort()).toEqual(['APCA-API-KEY-ID', 'APCA-API-SECRET-KEY']);
    const text = out.join('\n'); expect(text).not.toMatch(/ALPKEY12345|ALPSECRET123/); expect(text).toContain('[REDACTED]'); expect(text).toMatch(/ERROR/);
  });
  it('real: con respuesta vacía → EMPTY y código 0; el presupuesto por defecto son 3 solicitudes como máximo', async () => {
    const calls: any[] = [];
    vi.spyOn(globalThis, 'fetch').mockImplementation((async (url: string, init: any) => { calls.push({ url: String(url), init }); return new Response(JSON.stringify({ option_contracts: [], next_page_token: null })); }) as any);
    const out: string[] = []; vi.spyOn(console, 'log').mockImplementation((s: string) => { out.push(String(s)); });
    expect(await V.main(['--real', '--discover', '--symbol', 'AAPL', '--expiration', nextFriday(), '--min-interval-ms', '250'], ENV)).toBe(0);
    expect(out.join('\n')).toMatch(/EMPTY/); expect(calls.length).toBe(1);
  });
  it('real: paginación sin fin queda INCOMPLETE con como máximo --max-pages solicitudes', async () => {
    const calls: any[] = [];
    vi.spyOn(globalThis, 'fetch').mockImplementation((async (url: string, init: any) => { calls.push({ url: String(url), init }); return new Response(JSON.stringify({ option_contracts: [], next_page_token: `t${calls.length}` })); }) as any);
    const out: string[] = []; vi.spyOn(console, 'log').mockImplementation((s: string) => { out.push(String(s)); });
    expect(await V.main(['--real', '--discover', '--symbol', 'AAPL', '--expiration', nextFriday(), '--min-interval-ms', '250', '--max-pages', '2'], ENV)).toBe(0);
    expect(calls.length).toBe(2); expect(out.join('\n')).toMatch(/INCOMPLETE/);
  });
});
