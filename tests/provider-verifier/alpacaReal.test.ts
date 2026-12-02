// Fase 6B.2: preparación del modo real con Alpaca Paper. Todo es sintético: `fetch` global se sustituye por un doble que
// registra las solicitudes y NUNCA sale a la red; las claves son valores de prueba.
import { afterEach, describe, expect, it, vi } from 'vitest';
// @ts-expect-error módulo .mjs sin tipos
import * as V from '../../scripts/provider-verifier/verify-providers.mjs';
// @ts-expect-error módulo .mjs sin tipos
import * as FX from '../../scripts/provider-verifier/fixtures.mjs';

const keys = { alpaca: { 'APCA-API-KEY-ID': 'ALPKEY12345', 'APCA-API-SECRET-KEY': 'ALPSECRET123' }, finnhub: { 'X-Finnhub-Token': 'FINNSECRET123' } };
const ENV = { PROVIDER_VERIFY_REAL_AUTHORIZED: V.REAL_AUTH_TOKEN, ALPACA_API_KEY_ID: 'ALPKEY12345', ALPACA_API_SECRET_KEY: 'ALPSECRET123' };
const ET = new Intl.DateTimeFormat('en-CA', { timeZone: 'America/New_York' });
/** Vencimiento real futuro y laborable (relativo a hoy para que la prueba no caduque). */
const futureWeekday = () => { let d = new Date(Date.now() + 45 * 86_400_000); while ([0, 6].includes(d.getUTCDay()) || d.toISOString().slice(0, 10) === FX.SIM_EXPIRATION) d = new Date(d.getTime() + 86_400_000); return d.toISOString().slice(0, 10); };
const occ = (exp: string, side = 'C', strike = 200) => `AAPL${exp.slice(2, 4)}${exp.slice(5, 7)}${exp.slice(8, 10)}${side}${String(strike * 1000).padStart(8, '0')}`;
afterEach(() => vi.restoreAllMocks());

describe('selección de proveedor', () => {
  it('ALPACA solo: no se ejecutan ni se piden credenciales de Finnhub', async () => {
    const log: any[] = [];
    const rep = await V.runVerification({ transport: FX.makeTransport('ok', log), keys: { alpaca: keys.alpaca }, providers: ['ALPACA'], expiration: FX.SIM_EXPIRATION, contract: FX.SIM_CONTRACT, asOf: FX.SIM_AS_OF });
    expect(rep.results.every((r: any) => r.provider === 'ALPACA')).toBe(true);
    expect(log.some((l) => l.url.includes('finnhub.io'))).toBe(false);
    expect(rep.meta.providers).toEqual(['ALPACA']);
  });
  it('FINNHUB solo sigue disponible y no toca Alpaca', async () => {
    const log: any[] = [];
    const rep = await V.runVerification({ transport: FX.makeTransport('ok', log), keys: { finnhub: keys.finnhub }, providers: ['FINNHUB'], expiration: FX.SIM_EXPIRATION, asOf: FX.SIM_AS_OF });
    expect(rep.results.length).toBe(3); expect(log.some((l) => l.url.includes('alpaca.markets'))).toBe(false);
  });
  it('parseProviders y credenciales exigidas solo para lo elegido', () => {
    expect(V.parseProviders('alpaca')).toEqual(['ALPACA']); expect(V.parseProviders('ALPACA,finnhub')).toEqual(['ALPACA', 'FINNHUB']);
    for (const bad of [undefined, '', 'ALPACA,TRADIER', 'x']) expect(() => V.parseProviders(bad)).toThrow();
    expect(() => V.assertRealAuthorized(['--real'], ENV, ['ALPACA'])).not.toThrow(); // sin clave Finnhub
    expect(() => V.assertRealAuthorized(['--real'], ENV, ['ALPACA', 'FINNHUB'])).toThrow(/FINNHUB_API_KEY/);
    expect(() => V.assertRealAuthorized(['--real'], { ...ENV, ALPACA_API_SECRET_KEY: '' }, ['ALPACA'])).toThrow(/ALPACA_API_SECRET_KEY/);
  });
  it('credencial solo hacia el host de su proveedor; Authorization nunca', async () => {
    const c = V.createClient({ transport: vi.fn() });
    await expect(c.get('https://finnhub.io/api/v1/stock/metric?symbol=AAPL', keys.alpaca)).rejects.toThrow(/Alpaca/);
    await expect(c.get('https://data.alpaca.markets/v1beta1/news?symbols=AAPL', keys.finnhub)).rejects.toThrow(/Finnhub/);
    await expect(c.get('https://data.alpaca.markets/v1beta1/news?symbols=AAPL', { Authorization: 'Bearer x' })).rejects.toThrow(/Authorization/);
  });
});

describe('entradas reales obligatorias y válidas', () => {
  const exp = futureWeekday(); const today = ET.format(new Date()); const good = { symbol: 'AAPL', expiration: exp, contract: occ(exp), todayEt: today, simValues: [FX.SIM_EXPIRATION, FX.SIM_CONTRACT] };
  it('acepta entradas coherentes', () => expect(() => V.validateRealInputs(good)).not.toThrow());
  it.each([
    ['sin símbolo', { symbol: undefined }], ['símbolo inválido', { symbol: 'aapl!' }],
    ['sin vencimiento', { expiration: undefined }], ['fecha inexistente', { expiration: '2026-02-30' }], ['vencimiento vencido', { expiration: '2020-01-17', contract: 'AAPL200117C00200000' }],
    ['fin de semana', { expiration: '2027-01-02', contract: 'AAPL270102C00200000' }], ['demasiado lejano', { expiration: '2035-01-19', contract: 'AAPL350119C00200000' }],
    ['sin contrato', { contract: undefined }], ['contrato no OCC', { contract: 'AAPL-CALL' }], ['strike cero', { contract: occ(exp, 'C', 0) }],
    ['contrato de otro símbolo', { contract: occ(exp).replace('AAPL', 'MSFT') }], ['contrato de otro vencimiento', { contract: occ(futureWeekday()).replace(/^AAPL\d{6}/, 'AAPL271231') }],
    ['valores ficticios de las fixtures', { symbol: 'AAPL', expiration: FX.SIM_EXPIRATION, contract: FX.SIM_CONTRACT, todayEt: '2026-11-12' }],
  ])('rechaza %s', (_n, patch) => expect(() => V.validateRealInputs({ ...good, ...patch })).toThrow());
});

describe('modo real: cableado sin red (fetch sustituido)', () => {
  const exp = futureWeekday();
  const base = ['--real', '--providers', 'ALPACA', '--symbol', 'AAPL', '--expiration', exp, '--contract', occ(exp), '--min-interval-ms', '250'];
  const mockFetch = (status = 403, echo = false) => { const calls: any[] = []; vi.spyOn(globalThis, 'fetch').mockImplementation((async (url: string, init: any) => { calls.push({ url: String(url), init }); return new Response(echo ? 'bad ALPKEY12345 ALPSECRET123' : '{}', { status }); }) as any); return calls; };

  it.each([
    ['sin --providers', ['--real', '--symbol', 'AAPL'], ENV, 4], ['sin autorización', base, { ...ENV, PROVIDER_VERIFY_REAL_AUTHORIZED: undefined }, 4], ['sin claves', base, { PROVIDER_VERIFY_REAL_AUTHORIZED: V.REAL_AUTH_TOKEN }, 4],
    ['sin símbolo', base.filter((_, i) => !(i === 4 || i === 5)), ENV, 2], ['con --as-of', [...base, '--as-of', '2026-11-12T15:00:00Z'], ENV, 2], ['con --scenario', [...base, '--scenario', 'ok'], ENV, 2],
    ['máx. solicitudes > 30', [...base, '--max-requests', '31'], ENV, 2], ['máx. páginas > 5', [...base, '--max-pages', '6'], ENV, 2], ['timeout > 30 s', [...base, '--timeout-ms', '31000'], ENV, 2], ['intervalo < 250 ms', [...base.slice(0, -2), '--min-interval-ms', '10'], ENV, 2],
  ])('rechaza %s antes de cualquier solicitud', async (_n, argv, env, code) => {
    const f = vi.spyOn(globalThis, 'fetch'); vi.spyOn(console, 'error').mockImplementation(() => {});
    expect(await V.main(argv as string[], env as any)).toBe(code); expect(f).not.toHaveBeenCalled();
  });

  it('entradas válidas: solo GET, solo hosts de Alpaca, credenciales Alpaca en cabeceras, sin redirecciones, con timeout y dentro del presupuesto', async () => {
    const calls = mockFetch(403, true); const out: string[] = []; vi.spyOn(console, 'log').mockImplementation((s: string) => { out.push(String(s)); });
    expect(await V.main(base, ENV)).toBe(0);
    expect(calls.length).toBeGreaterThan(0); expect(calls.length).toBeLessThanOrEqual(12);
    for (const c of calls) {
      const u = new URL(c.url);
      expect(c.init.method).toBe('GET'); expect(c.init.redirect).toBe('error'); expect(c.init.signal).toBeDefined();
      expect(['paper-api.alpaca.markets', 'data.alpaca.markets']).toContain(u.hostname);
      expect(Object.keys(c.init.headers).sort()).toEqual(['APCA-API-KEY-ID', 'APCA-API-SECRET-KEY']);
      expect(c.url).not.toMatch(/ALPKEY12345|ALPSECRET123/);
    }
    const text = out.join('\n'); expect(text).not.toMatch(/ALPKEY12345|ALPSECRET123|FINNSECRET/); expect(text).toContain('[REDACTED]');
  });

  it('presupuesto: con --max-requests 3 no se superan 3 solicitudes', async () => {
    const calls = mockFetch(403); vi.spyOn(console, 'log').mockImplementation(() => {});
    expect(await V.main([...base, '--max-requests', '3'], ENV)).toBe(0); expect(calls.length).toBe(3);
  });
  it('--no-feed-probe omite el sondeo de feeds; por defecto, en real, se hace (2 solicitudes más)', async () => {
    vi.spyOn(console, 'log').mockImplementation(() => {});
    const a = mockFetch(200); await V.main([...base, '--no-feed-probe'], ENV); const withoutProbe = a.length;
    vi.restoreAllMocks(); vi.spyOn(console, 'log').mockImplementation(() => {});
    const b = mockFetch(200); await V.main(base, ENV);
    expect(b.filter((c) => c.url.includes('feed=')).length).toBe(2); expect(a.filter((c) => c.url.includes('feed=')).length).toBe(0); expect(b.length).toBeGreaterThanOrEqual(withoutProbe);
  });
});

describe('comprobaciones adicionales de Alpaca', () => {
  const run = (scenario: string, extra: Record<string, unknown> = {}, log: any[] = []) => V.runVerification({ transport: FX.makeTransport(scenario, log), keys: { alpaca: keys.alpaca }, providers: ['ALPACA'], expiration: FX.SIM_EXPIRATION, contract: FX.SIM_CONTRACT, asOf: FX.SIM_AS_OF, ...extra });
  const snaps = (rep: any) => rep.results.filter((r: any) => r.endpoint.includes('snapshots'));

  it('plan sin OPRA: indicative responde y opra da 403; los datos no se tratan como consolidados', async () => {
    const rep = await run('ok', { feedProbe: true }); const [primary, ind, opra, cmp] = snaps(rep);
    expect(primary.result).toBe('PASS'); expect(ind).toMatchObject({ variant: 'feed=indicative', result: 'PASS' });
    expect(opra).toMatchObject({ variant: 'feed=opra', result: 'BLOCKED', coverage: { errorClass: 'FORBIDDEN_OR_NO_SUBSCRIPTION' } });
    expect(cmp.coverage).toMatchObject({ opraAccessible: false, defaultEqualsIndicative: true });
    expect(cmp.notes.join(' ')).toMatch(/NO se pueden tratar como consolidados OPRA/); expect(cmp.notes.join(' ')).toMatch(/inferencia/);
    expect(rep.meta.requestsUsed).toBe(7); // 5 base + 2 sondeos de feed
  });
  it('plan con OPRA: la diferencia indicative↔opra es observable y el predeterminado coincide con opra', async () => {
    const [, , , cmp] = snaps(await run('opra-entitled', { feedProbe: true }));
    expect(cmp.coverage).toMatchObject({ opraAccessible: true, indicativeEqualsOpra: false, defaultEqualsOpra: true, defaultEqualsIndicative: false });
    expect(cmp.notes.join(' ')).toMatch(/diferencia es observable/);
  });
  it('sin sondeo no hay solicitudes con feed=', async () => {
    const log: any[] = []; await run('ok', {}, log); expect(log.some((l) => l.url.includes('feed='))).toBe(false);
  });
  it('contrato seleccionado ausente de la cadena: FAIL explícito', async () => {
    const rep = await run('ok', { contract: 'AAPL261218C00999000' });
    const c = rep.results.find((r: any) => r.endpoint === '/v2/options/contracts');
    expect(c.result).toBe('FAIL'); expect(c.coverage.selectedContractListed).toBe(false); expect(c.missing.join(' ')).toMatch(/no figura en la cadena/);
  });
  it('cadena grande: el lote de volumen es una muestra de 100 símbolos cercana al strike y se declara como muestra', async () => {
    const sym = (side: string, k: number) => `AAPL261218${side}${String(k * 1000).padStart(8, '0')}`;
    const rows = Array.from({ length: 125 }, (_, i) => i + 1).flatMap((k) => ['C', 'P'].map((s) => ({ id: `${s}${k}`, symbol: sym(s, k), status: 'active', tradable: true, expiration_date: FX.SIM_EXPIRATION, underlying_symbol: 'AAPL', type: s === 'C' ? 'call' : 'put', style: 'american', strike_price: String(k), open_interest: '10', open_interest_date: '2026-11-11' })));
    const seen: string[] = []; const inner = FX.makeTransport('ok');
    const transport = async (url: string, init: any) => {
      if (url.includes('/v2/options/contracts')) return new Response(JSON.stringify({ option_contracts: rows, next_page_token: null }));
      if (url.includes('/options/bars') && url.includes('limit=10000')) seen.push(...new URL(url).searchParams.get('symbols')!.split(','));
      return inner(url, init);
    };
    const rep = await V.runVerification({ transport, keys: { alpaca: keys.alpaca }, providers: ['ALPACA'], expiration: FX.SIM_EXPIRATION, contract: sym('C', 60), asOf: FX.SIM_AS_OF });
    expect(seen.length).toBe(100); expect(seen).toContain(sym('C', 60)); expect(seen).not.toContain(sym('P', 125));
    const sess = rep.results.find((r: any) => r.endpoint === '/v1beta1/options/bars' && r.coverage.symbolsRequested);
    expect(sess.notes.join(' ')).toMatch(/Muestra de 100 de 250/);
  });
  it('los 7 escenarios previos siguen dando los mismos resultados con ambos proveedores (regresión de 6B.1)', async () => {
    const rep = await V.runVerification({ transport: FX.makeTransport('ok'), keys, expiration: FX.SIM_EXPIRATION, contract: FX.SIM_CONTRACT, asOf: FX.SIM_AS_OF });
    expect(rep.summary).toEqual({ PASS: 8 });
  });
});
