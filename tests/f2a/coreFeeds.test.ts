import { describe, expect, it, vi } from 'vitest';
import request from 'supertest';
import express from 'express';
import { ACADEMIC_POLICY_C05, fundamentalCore, institucionalCore, noticiasPlugin } from '@sixseven/quant-core/cores';
import { CoreFeedService, type FeedCapability, type FeedProviderPort } from '../../projects/rest-api/options_api/src/services/f2a/coreFeeds.js';
import { createCatalogFeedResolver } from '../../projects/rest-api/options_api/src/services/f2a/feedProviderResolver.js';
import { QuotaRegistry, quotaKey } from '../../projects/rest-api/options_api/src/services/f2a/providerQuota.js';
import { CoreFeedController } from '../../projects/rest-api/options_api/src/controllers/f2a/coreFeedController.js';
import { getRuntimeSettings, parseConfiguration } from '../../projects/rest-api/options_api/src/config/configuration.js';

// DOBLES: fetch simulado con la forma documentada de Finnhub/Tradier/Alpaca. NO verificado contra los servicios reales.
// El proveedor activo y sus credenciales salen del CATÁLOGO (puerto), no de claves fijas por core.
const NOW = new Date('2026-11-11T15:00:00Z');
type Active = Partial<Record<FeedCapability, { code: string; apiKey?: string; secretKey?: string }>>;
const FULL: Active = {
  FUNDAMENTALS: { code: 'FINNHUB', apiKey: 'SYNTH_FIN' },
  CORPORATE_ACTIONS: { code: 'FINNHUB', apiKey: 'SYNTH_FIN' },
  NEWS: { code: 'ALPACA', apiKey: 'SYNTH_K', secretKey: 'SYNTH_S' },
  OPTION_VOLUME_HISTORY: { code: 'TRADIER', apiKey: 'SYNTH_TRD' },
};
const catalog = (active: Active): FeedProviderPort => ({
  async resolve(capability) {
    const a = active[capability];
    return a
      ? {
          ok: true,
          providerCode: a.code,
          credentials: {
            apiKey: a.apiKey,
            secretKey: a.secretKey,
            contact: (a as any).contact,
            userAgent: (a as any).userAgent,
            operatorAuthorized: (a as any).operatorAuthorized,
          },
        }
      : { ok: false, reason: 'NOT_CONFIGURED' };
  },
});
const service = (active: Active, fetcher?: never, now: () => Date = () => NOW) => new CoreFeedService({ providers: catalog(active), ...(fetcher ? { fetcher } : {}), now });

function router(handlers: Record<string, () => Response | Promise<Response>>) {
  const calls: Array<{ url: string; headers: Record<string, string> }> = [];
  const fetcher = async (url: string, init?: { headers?: Record<string, string> }) => {
    calls.push({ url, headers: init?.headers ?? {} });
    const key = Object.keys(handlers).find((k) => url.includes(k));
    if (!key) throw new Error(`sin doble para ${url}`);
    return handlers[key]!();
  };
  return { fetcher: fetcher as never, calls };
}
const json = (b: unknown, status = 200) => new Response(JSON.stringify(b), { status });
const DS = 'POSTGRES_SUPABASE' as const;

const metric = { epsTTM: 6.1, revenueGrowthTTMYoy: 8.5, 'totalDebt/totalEquityAnnual': 1.4, operatingMarginTTM: 29.9, currentRatioAnnual: 0.95, quickRatioAnnual: 0.8, peTTM: 28 };

describe('F-3: los feeds usan el proveedor activo del catálogo, sin selección paralela', () => {
  it('capacidad sin proveedor → UNAVAILABLE «No configurado»; proveedor activo sin adaptador → UNAVAILABLE sin fallback', async () => {
    expect(await service({}).fundamental('AAPL', DS)).toMatchObject({ status: 'UNAVAILABLE', reasonCode: 'PROVIDER_NOT_CONFIGURED' });
    const { fetcher, calls } = router({ 'stock/metric': () => json({ metric }) });
    const unsupp = await service({ FUNDAMENTALS: { code: 'UNSUPPORTED_PROVIDER' }, ...{} }, fetcher).fundamental('AAPL', DS);
    expect(unsupp).toMatchObject({ status: 'UNAVAILABLE', reasonCode: 'PROVIDER_NOT_SUPPORTED' });
    expect(calls).toEqual([]); // no cae a Finnhub por su cuenta
  });

  it('el resolutor lee preferencia y credenciales generales del catálogo; cero fallback a variables de servidor (D05)', async () => {
    const settings = getRuntimeSettings(parseConfiguration({ FINNHUB_API_KEY: 'SRV_FIN' }));
    const db = {
      getMarketCapabilities: async () => [{ capability: 'FUNDAMENTALS', activeProviderCode: 'FINNHUB', supportedProviders: [{ code: 'FINNHUB' }] }, { capability: 'NEWS', activeProviderCode: '', supportedProviders: [] }],
      getGeneralMarketCredentials: async () => ({ apiKey: 'STORE_KEY' }),
    };
    const port = createCatalogFeedResolver(db, settings);
    expect(await port.resolve('FUNDAMENTALS', DS)).toEqual({ ok: true, providerCode: 'FINNHUB', credentials: { apiKey: 'STORE_KEY', secretKey: undefined } });
    expect(await port.resolve('NEWS', DS)).toEqual({ ok: false, reason: 'NOT_CONFIGURED' });
    expect(await port.resolve('OPTION_VOLUME_HISTORY', DS)).toEqual({ ok: false, reason: 'NOT_CONFIGURED' });

    // BD activa vacía -> no cae a SRV_FIN de entorno
    const emptyDb = {
      getMarketCapabilities: async () => [{ capability: 'FUNDAMENTALS', activeProviderCode: 'FINNHUB', supportedProviders: [{ code: 'FINNHUB' }] }],
      getGeneralMarketCredentials: async () => ({}),
    };
    const portEmpty = createCatalogFeedResolver(emptyDb, settings);
    expect((await portEmpty.resolve('FUNDAMENTALS', DS)).credentials.apiKey).toBeUndefined();

    const broken = createCatalogFeedResolver({ ...db, getMarketCapabilities: async () => { throw new Error('x'); } }, settings);
    expect(await broken.resolve('NEWS', DS)).toEqual({ ok: false, reason: 'STORE_UNAVAILABLE' });
  });
});

describe('FUNDAMENTAL (Finnhub, vía catálogo)', () => {
  it('mapea métricas (porcentaje → fracción) y el core real las acepta', async () => {
    const { fetcher, calls } = router({ 'stock/metric': () => json({ metric }) });
    const feed = await service(FULL, fetcher).fundamental('AAPL', DS);
    expect(feed.status).toBe('OK');
    if (feed.status !== 'OK') return;
    expect(feed.payload.fundamentalInput).toMatchObject({ source: 'FINNHUB', metrics: { eps: 6.1, revenueGrowthYoY: 0.085, operatingMargin: 0.299, debtToEquity: 1.4, peRatio: 28 } });
    expect(calls[0]!.headers['X-Finnhub-Token']).toBe('SYNTH_FIN');
    const ctx = { symbol: 'AAPL', strategy: 'CASH_SECURED_PUT', asOf: NOW.toISOString(), evaluatedAt: NOW.toISOString() };
    // Sin política de umbrales aprobada el core queda UNAVAILABLE: la política la aprueba el equipo, no se inventa aquí.
    const noPolicy = await fundamentalCore.evaluate({ ...ctx, ...feed.payload } as never);
    expect(noPolicy.status).toBe('UNAVAILABLE');
    expect(JSON.stringify(noPolicy.evidence)).toContain('EXPLICIT_APPROVED_POLICY_REQUIRED');
    const testPolicy = { id: 'TEST-DOUBLE', approvalRef: 'TEST-DOUBLE', maxDebtToEquity: 2, minCurrentRatio: 1, minQuickRatio: 0.8, vetoCurrentRatio: 0.5, vetoQuickRatio: 0.4, ccMaxDebtToEquity: 3, ccMinOperatingMargin: 0, ccLiquidityMinOperatingMargin: 0.05, maxObservationAgeSeconds: 3600 };
    const input = (feed.payload as { fundamentalInput: Record<string, unknown> }).fundamentalInput;
    expect((await fundamentalCore.evaluate({ ...ctx, fundamentalInput: { ...input, policy: testPolicy } } as never)).status).not.toBe('UNAVAILABLE');
  });

  it('prefiere la métrica trimestral sobre la anual (coherente con el último 10-Q)', async () => {
    const both = { ...metric, 'totalDebt/totalEquityQuarterly': 1.9, currentRatioQuarterly: 1.2, quickRatioQuarterly: 1.1 };
    const { fetcher } = router({ 'stock/metric': () => json({ metric: both }), 'stock/filings': () => json([]) });
    const feed: any = await service(FULL, fetcher).fundamental('AAPL', DS);
    expect(feed.payload.fundamentalInput.metrics).toMatchObject({ debtToEquity: 1.9, currentRatio: 1.2, quickRatio: 1.1 });
  });
  it('sin credencial, con 401, métricas incompletas o sin red: UNAVAILABLE con motivo (sin cifras por defecto)', async () => {
    expect(await service({ FUNDAMENTALS: { code: 'FINNHUB' } }).fundamental('AAPL', DS)).toMatchObject({ reasonCode: 'CREDENTIALS_MISSING' });
    expect(await service(FULL, router({ 'stock/metric': () => json({}, 401) }).fetcher).fundamental('AAPL', DS)).toMatchObject({ reasonCode: 'PROVIDER_REJECTED' });
    const partial = await service(FULL, router({ 'stock/metric': () => json({ metric: { epsTTM: 1 } }) }).fetcher).fundamental('AAPL', DS);
    expect(partial).toMatchObject({ status: 'UNAVAILABLE', reasonCode: 'DATA_INCOMPLETE' });
    expect(partial.status === 'UNAVAILABLE' && partial.message).toContain('currentRatio');
    expect(await service(FULL, (async () => { throw new Error('ECONNRESET'); }) as never).fundamental('AAPL', DS)).toMatchObject({ reasonCode: 'PROVIDER_UNREACHABLE' });
  });
});

describe('INSTITUCIONAL e INS-04 por contrato (OPTION_VOLUME_HISTORY)', () => {
  const OCC = 'AAPL261120P00220000';
  const tradierDays = (n: number, from = '2026-10-01') => Array.from({ length: n }, (_, i) => ({ date: new Date(Date.parse(`${from}T00:00:00Z`) + i * 86_400_000).toISOString().slice(0, 10), volume: 100 + i }));

  // Cadena sintética: strikes 210/220/230 (6 contratos). OI y su fecha oficial en la lista de contratos; volumen en barras diarias.
  const EXP = '2026-11-20';
  const TODAY = '2026-11-11'; // NOW = 10:00 ET: sesión abierta
  const occ = (side: 'C' | 'P', strike: number) => `AAPL261120${side}${String(strike * 1000).padStart(8, '0')}`;
  const mkContracts = (over: (c: Record<string, unknown>) => Record<string, unknown> | null = (c) => c) =>
    [210, 220, 230].flatMap((k) => [
      { symbol: occ('C', k), expiration_date: EXP, strike_price: String(k), type: 'call', open_interest: String(1000 + k), open_interest_date: '2026-11-10' },
      { symbol: occ('P', k), expiration_date: EXP, strike_price: String(k), type: 'put', open_interest: String(2000 + k), open_interest_date: '2026-11-10' },
    ]).flatMap((c) => { const r = over(c); return r ? [r] : []; });
  const chainActive: Active = { ...FULL, OPTION_CHAIN: { code: 'ALPACA', apiKey: 'SYNTH_K', secretKey: 'SYNTH_S' } };
  const histDays = [...tradierDays(21), { date: TODAY, volume: 300 }];
  /** Enrutador con acceso a la URL: barras de cadena (varios símbolos) vs historial del contrato (uno); contratos paginables. */
  function chainRouter(o: { contracts?: (page: number) => unknown; bars?: (symbols: string[]) => Record<string, unknown[]>; snapshot?: unknown; hist?: unknown } = {}) {
    const calls: Array<{ url: string; headers: Record<string, string> }> = [];
    const defaultBars = (symbols: string[]) => Object.fromEntries(symbols.map((sy, i) => [sy, [{ t: `${TODAY}T05:00:00Z`, v: 10 + i }]]));
    const fetcher = (async (url: string, init?: { headers?: Record<string, string> }) => {
      calls.push({ url, headers: init?.headers ?? {} });
      const u = decodeURIComponent(url);
      if (u.includes('options/contracts')) {
        const page = u.includes('page_token=') ? Number(u.split('page_token=')[1]) : 0;
        return json(o.contracts ? o.contracts(page) : { option_contracts: mkContracts(), next_page_token: null });
      }
      if (u.includes('data.alpaca.markets/v1beta1/options/bars')) {
        const symbols = (u.match(/symbols=([^&]*)/)?.[1] ?? '').split(',');
        return json({ bars: (o.bars ?? defaultBars)(symbols), next_page_token: null });
      }
      if (u.includes('options/snapshots')) return json(o.snapshot ?? { snapshots: { [occ('P', 220)]: { latestQuote: { t: '2026-11-11T14:40:00.123456Z' } } }, next_page_token: null });
      if (u.includes('markets/history')) return json({ history: { day: o.hist ?? histDays } });
      throw new Error(`sin doble para ${u}`);
    }) as never;
    return { fetcher, calls };
  }
  const run = (r: ReturnType<typeof chainRouter>, active: Active = chainActive, strike = 220) => service(active, r.fetcher).institucional('AAPL', EXP, occ('P', strike), 221.5, DS);
  const ev = (d: { evidence: { metric: string; observedValue: unknown }[] }, m: string) => d.evidence.find((e) => e.metric === m)?.observedValue;

  it('sin contrato seleccionado o sin spot no hay cadena que evaluar (UNAVAILABLE explícito)', async () => {
    expect(service(FULL).institucionalNotRequested()).toMatchObject({ status: 'UNAVAILABLE', reasonCode: 'INVALID_REQUEST' });
    expect(await service(chainActive).institucional('AAPL', EXP, 'XXX', 220, DS)).toMatchObject({ reasonCode: 'INVALID_REQUEST' });
    expect(await service(chainActive).institucional('AAPL', '2026-11-27', occ('P', 220), 220, DS)).toMatchObject({ reasonCode: 'INVALID_REQUEST' });
  });

  it('OPTION_CHAIN sin proveedor, o con WEBULL (sin adaptador de OI): UNAVAILABLE sin fallback ni llamadas', async () => {
    const r = chainRouter();
    expect(await run(r, FULL)).toMatchObject({ reasonCode: 'PROVIDER_NOT_CONFIGURED' });
    expect(await run(r, { ...FULL, OPTION_CHAIN: { code: 'WEBULL' } })).toMatchObject({ reasonCode: 'PROVIDER_NOT_SUPPORTED' });
    expect(r.calls).toEqual([]);
  });

  it('Alpaca (API oficial): OI + fecha oficial, barras de volumen, cotización fechada por la fuente y línea base por contrato', async () => {
    const r = chainRouter();
    const res = await run(r);
    expect(res.status).toBe('OK');
    if (res.status !== 'OK') return;
    const input = res.payload.institutionalInput as any;
    expect(input.market).toMatchObject({ expirationDate: EXP, spotPrice: 221.5, selectedStrike: 220, putOpenInterest: 2000 * 3 + 660, callOpenInterest: 1000 * 3 + 660, openInterestDate: '2026-11-10', quoteAsOf: '2026-11-11T14:40:00.123Z' });
    expect(input.market.strikes.map((s: any) => s.strike)).toEqual([210, 220, 230]);
    expect(input.market.putVolume).toBeGreaterThan(0); // cobertura total de barras → agregado permitido
    expect(input.contractVolume).toMatchObject({ contractSymbol: occ('P', 220), sessionCount: 20, currentVolume: 300, currentSessionDate: TODAY });
    expect(r.calls.find((c) => c.url.includes('options/contracts'))!.headers['APCA-API-KEY-ID']).toBe('SYNTH_K');
    const barsCall = r.calls.find((c) => c.url.includes('data.alpaca.markets/v1beta1/options/bars'))!;
    // INS-14: la ventana retrocede 7 días naturales desde la fecha de mercado del corte para alcanzar la última
    // sesión con barras; antes la consulta empezaba en el propio día y quedaba vacía fuera de sesión.
    expect(decodeURIComponent(barsCall.url)).toContain('start=2026-11-04&limit=10000');
    expect(new URL(barsCall.url).searchParams.has('end')).toBe(false); // consulta actual (Alpaca Basic): sin `end`
    // El core real, con la política académica, no encuentra incidencias de datos (la sesión sigue abierta → INS-04 provisional).
    const dto = await institucionalCore.evaluate({ symbol: 'AAPL', strategy: 'CASH_SECURED_PUT', timeframe: '1Day', asOf: NOW.toISOString(), evaluatedAt: NOW.toISOString(),
      institutionalInput: { ...input, policy: { ...ACADEMIC_POLICY_C05.institucional } } } as never);
    expect(dto.evidence.some((e) => e.metric.startsWith('INS-01.issue.'))).toBe(false);
    expect(ev(dto, 'INS-04.sessionStatus')).toBe('PROVISIONAL');
    expect(['PASS', 'FAIL']).toContain(dto.status);
  });

  // La ausencia de barra sigue sin ser volumen cero, pero ya no apaga la métrica: el agregado se construye sobre los
  // contratos con barra y declara su cobertura; la suficiencia la decide el mínimo de política (INS-06-C, INS-08).
  it('ausencia de barra NO es volumen cero: el agregado se construye sobre lo publicado con su cobertura declarada', async () => {
    const r = chainRouter({ bars: (symbols) => Object.fromEntries(symbols.filter((_, i) => i !== 0).map((sy) => [sy, [{ t: `${TODAY}T05:00:00Z`, v: 5 }]])) });
    const res = await run(r);
    expect(res.status).toBe('OK');
    if (res.status !== 'OK') return;
    const input = res.payload.institutionalInput as any;
    expect(input.market.volumeCoverage).toEqual({ publishedContracts: 5, totalContracts: 6, sessionDate: TODAY });
    expect(input.market.putVolume).toBeGreaterThan(0); // 5 de 6 = 83 % ≥ mínimo 0.40
    const dto = await institucionalCore.evaluate({ symbol: 'AAPL', strategy: 'CASH_SECURED_PUT', timeframe: '1Day', asOf: NOW.toISOString(), evaluatedAt: NOW.toISOString(),
      institutionalInput: { ...input, policy: { ...ACADEMIC_POLICY_C05.institucional } } } as never);
    expect(['PASS', 'FAIL']).toContain(dto.status);
    // INS-14: la evidencia ya no dice «del día», porque la sesión del agregado se declara aparte y puede no serlo.
    expect(ev(dto, 'INS-08.volumeCoverage')).toBe('5/6 contratos con barra de la sesión declarada');
    expect(ev(dto, 'INS-14.volumeSession')).toBe(TODAY);
    expect(dto.limitations.some((l) => l.includes('5 de 6 contratos con barra publicada'))).toBe(true);
  });

  it('cobertura de volumen por debajo del mínimo: el PCR de volumen no se calcula y el core queda UNAVAILABLE', async () => {
    // 2 de 6 barras = 33 % < 0.40: el agregado existe, pero la política lo declara insuficiente.
    const r = chainRouter({ bars: (symbols) => Object.fromEntries(symbols.slice(0, 2).map((sy) => [sy, [{ t: `${TODAY}T05:00:00Z`, v: 5 }]])) });
    const res = await run(r);
    expect(res.status).toBe('OK');
    if (res.status !== 'OK') return;
    const input = res.payload.institutionalInput as any;
    expect(input.market.volumeCoverage).toEqual({ publishedContracts: 2, totalContracts: 6, sessionDate: TODAY });
    const dto = await institucionalCore.evaluate({ symbol: 'AAPL', strategy: 'CASH_SECURED_PUT', timeframe: '1Day', asOf: NOW.toISOString(), evaluatedAt: NOW.toISOString(),
      institutionalInput: { ...input, policy: { ...ACADEMIC_POLICY_C05.institucional } } } as never);
    expect(dto.status).toBe('UNAVAILABLE');
    expect(ev(dto, 'PCR_VOLUME.coverage')).toBe('2/6');
  });

  it('paginación: se siguen todas las páginas; con token pendiente al tope la cadena es UNAVAILABLE', async () => {
    const all = mkContracts();
    const two = chainRouter({ contracts: (page) => page === 0 ? { option_contracts: all.slice(0, 3), next_page_token: '1' } : { option_contracts: all.slice(3), next_page_token: null } });
    expect((await run(two)).status).toBe('OK');
    const endless = chainRouter({ contracts: () => ({ option_contracts: all.slice(0, 3), next_page_token: '1' }) });
    expect(await run(endless)).toMatchObject({ reasonCode: 'DATA_INCOMPLETE' });
    // Un contrato sin OI ya NO rechaza por sí mismo (INS-06-D); en esta cadena de 3 strikes deja el strike 230 con una
    // sola pata y lo que falla es el mínimo de 3 strikes utilizables, no la cobertura.
    const noOi = chainRouter({ contracts: () => ({ option_contracts: mkContracts((c) => (c.symbol === occ('C', 230) ? { ...c, open_interest: null } : c)) }) });
    const res = await run(noOi);
    expect(res).toMatchObject({ reasonCode: 'DATA_INCOMPLETE' });
    expect(res.status === 'UNAVAILABLE' && res.message).toContain('publicó 2 strikes con ambas patas');
  });

  it('coherencia: fechas de OI mixtas o ausentes, strike con una sola pata o strike elegido ausente → UNAVAILABLE', async () => {
    const mixed = chainRouter({ contracts: () => ({ option_contracts: mkContracts((c) => (c.symbol === occ('P', 210) ? { ...c, open_interest_date: '2026-11-09' } : c)) }) });
    expect(await run(mixed)).toMatchObject({ reasonCode: 'DATA_INCOMPLETE' });
    const undated = chainRouter({ contracts: () => ({ option_contracts: mkContracts((c) => { const { open_interest_date: _d, ...rest } = c; return rest; }) }) });
    expect(await run(undated)).toMatchObject({ reasonCode: 'DATA_INCOMPLETE' });
    const oneLeg = chainRouter({ contracts: () => ({ option_contracts: mkContracts((c) => (c.symbol === occ('P', 230) ? null : c)) }) });
    expect(await run(oneLeg)).toMatchObject({ reasonCode: 'DATA_INCOMPLETE' });
    // Causas distintas con mensajes propios (evidencia real de Alpaca, 2026-11-26: MSFT 2027-01-08 trae open_interest y open_interest_date NULOS
    // en los 150 contratos, mientras que 2026-12-18 trae una única fecha, 2026-11-24, en 210 de 242).
    const mixedRes = await run(mixed);
    expect(mixedRes.status === 'UNAVAILABLE' && mixedRes.message).toMatch(/2 fechas oficiales distintas \(2026-11-09, 2026-11-10\)/);
    const undatedRes = await run(undated);
    expect(undatedRes.status === 'UNAVAILABLE' && undatedRes.message).toMatch(/contratos publican interés abierto sin fecha oficial/);
    const unpublished = chainRouter({ contracts: () => ({ option_contracts: mkContracts((c) => ({ ...c, open_interest: null, open_interest_date: null })) }) });
    const unpublishedRes = await run(unpublished);
    expect(unpublishedRes).toMatchObject({ status: 'UNAVAILABLE', reasonCode: 'DATA_NOT_PUBLISHED' });
    expect(unpublishedRes.status === 'UNAVAILABLE' && unpublishedRes.message).toMatch(/0 de \d+ contratos lo traen \(open_interest nulo\)/);
    expect(unpublishedRes.status === 'UNAVAILABLE' && unpublishedRes.message).not.toMatch(/única fecha oficial coherente/);
    expect(await run(chainRouter(), chainActive, 225)).toMatchObject({ reasonCode: 'DATA_INCOMPLETE' });
    expect(await service(chainActive, (async () => json({}, 403)) as never).institucional('AAPL', EXP, occ('P', 220), 220, DS)).toMatchObject({ reasonCode: 'PROVIDER_REJECTED' });
    expect(await run(chainRouter(), { ...chainActive, OPTION_CHAIN: { code: 'ALPACA' } })).toMatchObject({ reasonCode: 'CREDENTIALS_MISSING' });
  });

  // Cadena ANCHA (9 strikes, 18 contratos): con solo 3 strikes, quitar una pata deja la cadena por debajo del mínimo
  // de 3 utilizables y no se puede distinguir «cobertura parcial» de «cadena insuficiente».
  describe('cobertura declarada por métrica (INS-06-C/D, INS-08, INS-09)', () => {
    const WIDE = [180, 190, 200, 210, 220, 230, 240, 250, 260];
    const mkWide = (over: (c: Record<string, unknown>) => Record<string, unknown> | null = (c) => c) =>
      WIDE.flatMap((k) => [
        { symbol: occ('C', k), expiration_date: EXP, strike_price: String(k), type: 'call', open_interest: String(1000 + k), open_interest_date: '2026-11-10' },
        { symbol: occ('P', k), expiration_date: EXP, strike_price: String(k), type: 'put', open_interest: String(2000 + k), open_interest_date: '2026-11-10' },
      ]).flatMap((c) => { const r = over(c); return r ? [r] : []; });
    const wide = (over?: (c: Record<string, unknown>) => Record<string, unknown> | null, bars?: (symbols: string[]) => Record<string, unknown[]>) =>
      chainRouter({ contracts: () => ({ option_contracts: mkWide(over), next_page_token: null }), ...(bars ? { bars } : {}) });
    const evaluate = (input: unknown, policy: Record<string, unknown> = { ...ACADEMIC_POLICY_C05.institucional }) =>
      institucionalCore.evaluate({ symbol: 'AAPL', strategy: 'CASH_SECURED_PUT', timeframe: '1Day', asOf: NOW.toISOString(), evaluatedAt: NOW.toISOString(),
        institutionalInput: { ...(input as object), policy } } as never);
    /** Deja sin OI la pata call de los strikes indicados, que pasan a no ser utilizables. */
    const sinOi = (strikes: number[]) => (c: Record<string, unknown>) => (strikes.some((k) => c.symbol === occ('C', k)) ? { ...c, open_interest: null } : c);

    it('cobertura parcial de interés abierto por encima del mínimo: se declara y el core evalúa', async () => {
      const res = await run(wide(sinOi([180, 260])), chainActive, 220); // 7 de 9 strikes utilizables = 77,8 %
      expect(res.status).toBe('OK');
      if (res.status !== 'OK') return;
      const input = res.payload.institutionalInput as any;
      expect(input.market.oiCoverage).toEqual({ publishedContracts: 16, totalContracts: 18, usableStrikes: 7, totalStrikes: 9 });
      expect(input.market.strikes).toHaveLength(7);
      const dto = await evaluate(input);
      expect(['PASS', 'FAIL']).toContain(dto.status);
      expect(ev(dto, 'INS-08.oiCoverage')).toBe('7/9 strikes utilizables; 16/18 contratos con interés abierto publicado');
      expect(dto.limitations.some((l) => l.includes('7 de 9 strikes'))).toBe(true);
    });

    it('cobertura de interés abierto por debajo del mínimo: no se calcula Max Pain ni el PCR de interés abierto', async () => {
      const res = await run(wide(sinOi([180, 190, 200, 210, 250, 260])), chainActive, 220); // 3 de 9 = 33,3 % < 0.40
      expect(res.status).toBe('OK');
      if (res.status !== 'OK') return;
      const input = res.payload.institutionalInput as any;
      expect(input.market.oiCoverage).toMatchObject({ usableStrikes: 3, totalStrikes: 9 });
      const dto = await evaluate(input);
      expect(dto.status).toBe('UNAVAILABLE');
      expect(ev(dto, 'PCR_OI.coverage')).toBe('3/9');
      // Max Pain se conserva como evidencia porque es determinista; lo que la cobertura decide es que no sostenga
      // veredicto, y de eso se encarga el check de cobertura (INS-09-A).
      expect(typeof ev(dto, 'INS-03.maxPainStrike')).toBe('number');
    });

    it('frontera exacta del mínimo de cobertura: igual al mínimo evalúa, por debajo no', async () => {
      const cuatro = await run(wide(sinOi([180, 190, 200, 210, 250])), chainActive, 220); // 4 de 9 = 44,4 % >= 0.40
      const tres = await run(wide(sinOi([180, 190, 200, 210, 250, 260])), chainActive, 220); // 3 de 9 = 33,3 %
      const dtoOk = await evaluate((cuatro as any).payload.institutionalInput);
      const dtoNo = await evaluate((tres as any).payload.institutionalInput);
      expect(ev(dtoOk, 'PCR_OI.coverage')).toBeUndefined(); // cobertura suficiente: no se emite el check
      expect(ev(dtoNo, 'PCR_OI.coverage')).toBe('3/9');
    });

    it('las dos coberturas son independientes: el volumen escaso no degrada el interés abierto', async () => {
      // OI completo (18/18, 9 strikes) y volumen en solo 2 de 18 contratos = 11 % < 0.40.
      const res = await run(wide(undefined, (symbols) => Object.fromEntries(symbols.slice(0, 1).map((sy) => [sy, [{ t: `${TODAY}T05:00:00Z`, v: 7 }]]))), chainActive, 220);
      expect(res.status).toBe('OK');
      if (res.status !== 'OK') return;
      const input = res.payload.institutionalInput as any;
      expect(input.market.oiCoverage).toMatchObject({ usableStrikes: 9, totalStrikes: 9 });
      const dto = await evaluate(input);
      // El interés abierto sostiene su veredicto (no se emite check de cobertura) aunque el volumen no alcance su mínimo.
      expect(ev(dto, 'PCR_OI.coverage')).toBeUndefined();
      expect(ev(dto, 'PCR_VOLUME.coverage')).toBe('1/18');
      expect(dto.status).toBe('UNAVAILABLE'); // la métrica de volumen la necesita la regla CSP (INS-10-A)
    });

    it('sin mínimo en la política no se asume ningún valor', async () => {
      const res = await run(wide(sinOi([180, 260])), chainActive, 220);
      const input = (res as any).payload.institutionalInput;
      const { minOiCoverageFraction: _o, minVolumeCoverageFraction: _v, ...sinMinimos } = ACADEMIC_POLICY_C05.institucional as Record<string, unknown>;
      const dto = await evaluate(input, sinMinimos);
      expect(dto.status).toBe('UNAVAILABLE');
      expect(dto.evidence.find((e) => e.metric === 'PCR_OI.coverage')?.thresholdValue).toBe('EXPLICIT_APPROVED_POLICY_REQUIRED');
    });

    it('el strike seleccionado sin interés abierto publicado no se compensa con la cobertura global', async () => {
      // Cobertura global alta, pero la pata call del strike elegido no publica OI.
      expect(await run(wide(sinOi([220])), chainActive, 220)).toMatchObject({ reasonCode: 'DATA_INCOMPLETE' });
    });

    // Decisión de diseño que los fixtures del core acabaron de confirmar: la cadena recibida NO se presume el
    // vencimiento completo. Sin declaración no hay universo conocido y la métrica no se calcula (INS-09-D).
    it('la cobertura no declarada no se infiere como completa', async () => {
      const res = await run(wide(), chainActive, 220);
      const input = (res as any).payload.institutionalInput;
      const { oiCoverage: _o, volumeCoverage: _v, ...marketSinCobertura } = input.market;
      const dto = await evaluate({ ...input, market: marketSinCobertura });
      expect(dto.status).toBe('UNAVAILABLE');
      expect(ev(dto, 'PCR_OI.coverage')).toBe('NOT_DECLARED');
      expect(ev(dto, 'INS-08.oiCoverage')).toBe('NOT_PROVIDED');
    });

    // Hallazgos del verify. Los tres son de exactitud de lo que se declara al usuario, no de veredicto.
    it('la cobertura declarada debe corresponder a los strikes entregados', async () => {
      const res = await run(wide(), chainActive, 220);
      const input = (res as any).payload.institutionalInput;
      // Declarar más utilizables de los que viajan inflaría la cobertura aparente sin que ningún otro límite lo note.
      const dto = await evaluate({ ...input, market: { ...input.market, strikes: input.market.strikes.slice(0, 4) } });
      expect(dto.status).toBe('UNAVAILABLE');
      expect(ev(dto, 'INS-01.issue.market.oiCoverage.usableStrikes')).toBe('INVALID_DATA');
    });

    it('no anuncia la cobertura de una métrica que no se calculó', async () => {
      const res = await run(wide(undefined, () => ({})), chainActive, 220); // ninguna barra de volumen
      const input = (res as any).payload.institutionalInput;
      expect(input.market.volumeCoverage).toEqual({ publishedContracts: 0, totalContracts: 18 });
      const dto = await evaluate(input);
      expect(dto.limitations.some((l) => l.includes('El PCR de volumen corresponde a'))).toBe(false);
      // Cobertura cero sin agregado es coherente, no un snapshot roto: el motivo lo distingue.
      expect(ev(dto, 'PCR_VOLUME.coverage')).toBe('0/18');
      expect(dto.evidence.find((e) => e.metric === 'PCR_VOLUME.coverage')?.interpretation).toContain('Ningún contrato del vencimiento publica volumen');
    });

    it('recuentos de cobertura incoherentes se rechazan en la validación de entrada', async () => {
      const res = await run(wide(), chainActive, 220);
      const input = (res as any).payload.institutionalInput;
      const dto = await evaluate({ ...input, market: { ...input.market, oiCoverage: { ...input.market.oiCoverage, usableStrikes: 99 } } });
      expect(dto.status).toBe('UNAVAILABLE');
      expect(dto.evidence.some((e) => e.metric.startsWith('INS-01.issue.'))).toBe(true);
    });
  });

  it('sin cotización fechada por la fuente no se inventa quoteAsOf; con menos de 20 sesiones la línea base se envía con su cobertura declarada (INS-11)', async () => {
    const noQuote = await run(chainRouter({ snapshot: { snapshots: {}, next_page_token: null } }));
    expect(noQuote.status === 'OK' && (noQuote.payload.institutionalInput as any).market.quoteAsOf).toBeUndefined();
    const shortHist = await run(chainRouter({ hist: tradierDays(7) }));
    const cv = shortHist.status === 'OK' ? (shortHist.payload.institutionalInput as any).contractVolume : undefined;
    // Antes de INS-11 el feed descartaba este historial y no enviaba línea base alguna.
    expect(cv).toBeDefined();
    expect(cv.sessionCount).toBe(7);
    expect(cv.sessionCoverage).toEqual({ publishedSessions: 7, requestedSessions: 20, firstSessionDate: '2026-10-01', lastSessionDate: '2026-10-07' });
  });

  // INS-14: el volumen de la cadena procede de UNA SOLA sesión publicada —la de mayor cobertura, a igualdad la más
  // reciente—, no del día del corte.
  const MADRUGADA = new Date('2026-11-12T05:30:00Z'); // 00:30 ET del 12: ya es otro día de mercado y aún no abre
  const barsEn = (fechas: Record<string, string>) => (symbols: string[]) =>
    Object.fromEntries(symbols.flatMap((sy, i) => (fechas[sy] ? [[sy, [{ t: `${fechas[sy]}T05:00:00Z`, v: 10 + i }]]] : [])));
  const cadena = (r: ReturnType<typeof chainRouter>, now: Date) =>
    service(chainActive, r.fetcher, () => now).institucional('AAPL', EXP, occ('P', 220), 221.5, DS);

  it('INS-14-A antes de la apertura el agregado usa las barras de la última sesión cerrada, declarándola', async () => {
    const res = await cadena(chainRouter(), MADRUGADA);
    expect(res.status).toBe('OK');
    if (res.status !== 'OK') return;
    const market = (res.payload.institutionalInput as any).market;
    // Antes de INS-14 el corte exigía barras del 2026-11-12, que no existen: la cobertura habría sido 0/6.
    expect(market.volumeCoverage).toEqual({ publishedContracts: 6, totalContracts: 6, sessionDate: TODAY });
    expect(market.currentTotalVolume).toBeGreaterThan(0);
  });

  it('INS-14-B recién abierta la sesión gana la anterior, que tiene más cobertura; la en curso la releva al superarla', async () => {
    const todos = [occ('C', 210), occ('P', 210), occ('C', 220), occ('P', 220), occ('C', 230), occ('P', 230)];
    // Recién abierto: 5 contratos con barra de ayer y solo 1 de hoy. Quedarse con la más reciente hundía la
    // cobertura a 1/6, por debajo del mínimo, y devolvía el core a UNAVAILABLE justo después de abrir.
    const abriendo = Object.fromEntries(todos.map((sy, i) => [sy, i < 5 ? '2026-11-10' : TODAY]));
    const r1 = await cadena(chainRouter({ bars: barsEn(abriendo) }), NOW);
    expect(r1.status).toBe('OK');
    if (r1.status !== 'OK') return;
    expect((r1.payload.institutionalInput as any).market.volumeCoverage).toEqual({ publishedContracts: 5, totalContracts: 6, sessionDate: '2026-11-10' });

    // Avanzada la sesión: 5 contratos de hoy frente a 4 de ayer. La en curso pasa a alimentar el agregado.
    const avanzada = Object.fromEntries(todos.map((sy, i) => [sy, i < 1 ? '2026-11-10' : TODAY]));
    const r2 = await cadena(chainRouter({ bars: barsEn(avanzada) }), NOW);
    expect(r2.status).toBe('OK');
    if (r2.status !== 'OK') return;
    expect((r2.payload.institutionalInput as any).market.volumeCoverage.sessionDate).toBe(TODAY);
  });

  it('INS-14-B a igualdad de cobertura gana la sesión más reciente', async () => {
    const todos = [occ('C', 210), occ('P', 210), occ('C', 220), occ('P', 220), occ('C', 230), occ('P', 230)];
    const empate = Object.fromEntries(todos.map((sy, i) => [sy, i < 3 ? '2026-11-10' : TODAY]));
    const res = await cadena(chainRouter({ bars: barsEn(empate) }), NOW);
    expect(res.status).toBe('OK');
    if (res.status !== 'OK') return;
    expect((res.payload.institutionalInput as any).market.volumeCoverage).toEqual({ publishedContracts: 3, totalContracts: 6, sessionDate: TODAY });
  });

  it('INS-14-D no se mezclan barras de sesiones distintas: solo cuentan las de la sesión declarada', async () => {
    const todos = [occ('C', 210), occ('P', 210), occ('C', 220), occ('P', 220), occ('C', 230), occ('P', 230)];
    const mezcla = Object.fromEntries(todos.map((sy, i) => [sy, i < 4 ? '2026-11-10' : TODAY]));
    const res = await cadena(chainRouter({ bars: barsEn(mezcla) }), NOW);
    expect(res.status).toBe('OK');
    if (res.status !== 'OK') return;
    const cov = (res.payload.institutionalInput as any).market.volumeCoverage;
    // Gana la sesión de mayor cobertura (4 de ayer frente a 2 de hoy) y los dos de hoy quedan fuera del agregado:
    // lo que esta prueba fija es que NO se suman barras de dos sesiones distintas, gane la que gane.
    expect(cov).toEqual({ publishedContracts: 4, totalContracts: 6, sessionDate: '2026-11-10' });
  });

  it('INS-14-C sin barras en ninguna sesión la cobertura es cero y no se entrega agregado', async () => {
    const res = await cadena(chainRouter({ bars: () => ({
      [occ('P', 220)]: [
        { t: '2026-10-01T05:00:00Z', v: 10 },
        { t: '2026-11-12T05:00:00Z', v: 10 },
        { t: `${TODAY}T05:00:00Z`, v: -1 },
        { t: 'not-a-date', v: 10 },
      ],
      [occ('P', 999)]: [{ t: `${TODAY}T05:00:00Z`, v: 10 }],
    }) }), NOW);
    expect(res.status).toBe('OK');
    if (res.status !== 'OK') return;
    const market = (res.payload.institutionalInput as any).market;
    expect(market.volumeCoverage).toEqual({ publishedContracts: 0, totalContracts: 6 });
    expect(market.volumeCoverage.sessionDate).toBeUndefined();
    expect(market.currentTotalVolume).toBeUndefined(); // la ausencia de barra NO es volumen cero
  });

  it('INS-14-E si la sesión del volumen es anterior a la de referencia, el core lo declara como limitación', async () => {
    const res = await cadena(chainRouter(), MADRUGADA);
    expect(res.status).toBe('OK');
    if (res.status !== 'OK') return;
    const input = res.payload.institutionalInput as any;
    // Corte en sesión del 12: la referencia es el 12 y el volumen es del 11.
    const dto = await institucionalCore.evaluate({
      symbol: 'AAPL', strategy: 'CASH_SECURED_PUT', timeframe: '1Day',
      asOf: '2026-11-12T20:00:00Z', evaluatedAt: '2026-11-12T20:00:00Z',
      institutionalInput: { ...input, policy: { ...ACADEMIC_POLICY_C05.institucional } },
    } as never);
    expect(ev(dto, 'INS-14.volumeSession')).toBe(TODAY);
    expect(ev(dto, 'INS-13.referenceSession')).toBe('2026-11-12');
    expect(dto.limitations.join(' ')).toContain('procede de la sesión 2026-11-11, anterior a la sesión de referencia 2026-11-12');
  });

  it('INS-14-F Yahoo (alternativa configurable, no verificada): lee OI/volumen pero NO inventa fechas ni sesión; con política por fuente el core es UNAVAILABLE', async () => {
    const side = (k: number, oi: number | undefined, volume?: number) => ({ strike: k, contractSymbol: `AAPL261120X${k}`, ...(oi !== undefined ? { openInterest: oi } : {}), ...(volume !== undefined ? { volume } : {}) });
    const body = (oi210?: number) => ({ optionChain: { result: [{ options: [{ calls: [side(210, oi210, 3), side(220, 20, 7), side(230, 30, 1)], puts: [side(210, 11, 2), side(220, 21, 9), side(230, 31, 4)] }] }] } });
    const yahoo: Active = { ...FULL, OPTION_CHAIN: { code: 'YAHOO_FINANCE' } };
    const make = (b: unknown) => new CoreFeedService({ providers: catalog(yahoo), fetcher: (async (url: string) => (String(url).includes('finance/options') ? json(b) : json({ history: { day: histDays } }))) as never, now: () => NOW, yahooSession: async () => ({ cookie: 'c', crumb: 'k' }) });
    const res = await make(body(10)).institucional('AAPL', EXP, occ('P', 220), 220, DS);
    expect(res.status).toBe('OK');
    if (res.status !== 'OK') return;
    const input = res.payload.institutionalInput as any;
    expect(input.market).toMatchObject({ putOpenInterest: 63, callOpenInterest: 60, putVolume: 15, callVolume: 11 });
    expect(input.market.openInterestDate).toBeUndefined();
    expect(input.market.quoteAsOf).toBeUndefined();
    // INS-14-F: Yahoo publica volumen por contrato SIN fecha de sesión. No hay barras fechadas que agrupar, así que
    // la cobertura no declara sesión y la evidencia la presenta como no provista, sin inventarla ni atribuirle la del corte.
    expect(input.market.volumeCoverage.sessionDate).toBeUndefined();
    const dto = await institucionalCore.evaluate({ symbol: 'AAPL', strategy: 'CASH_SECURED_PUT', timeframe: '1Day', asOf: NOW.toISOString(), evaluatedAt: NOW.toISOString(),
      institutionalInput: { ...input, policy: { ...ACADEMIC_POLICY_C05.institucional } } } as never);
    expect(dto.status).toBe('UNAVAILABLE');
    expect(ev(dto, 'INS-01.issue.market.openInterestDate')).toBe('MISSING_DATA');
    expect(ev(dto, 'INS-14.volumeSession')).toBe('NOT_PROVIDED');
    expect(await make(body(undefined)).institucional('AAPL', EXP, occ('P', 220), 220, DS)).toMatchObject({ reasonCode: 'DATA_INCOMPLETE' });
    expect(await service(yahoo, chainRouter().fetcher).institucional('AAPL', EXP, occ('P', 220), 220, DS)).toMatchObject({ reasonCode: 'PROVIDER_NOT_SUPPORTED' });
  });

  it('Tradier: usa solo las 20 sesiones ANTERIORES, promedio del contrato y razón con el volumen de hoy', async () => {
    const days = [...tradierDays(22), { date: '2026-11-11', volume: 600 }];
    const { fetcher, calls } = router({ 'markets/history': () => json({ history: { day: days } }) });
    const r = await service(FULL, fetcher).optionVolumeHistory(OCC, NOW.toISOString(), DS);
    expect(r.status).toBe('OK');
    if (r.status !== 'OK') return;
    const p = r.payload as any;
    expect(p.scope).toBe('PER_CONTRACT');
    expect(p.sessions).toHaveLength(20);
    expect(p.sessions.at(-1).date < '2026-11-11').toBe(true);
    expect(p.avgDailyVolume20D).toBeCloseTo(p.sessions.reduce((a: number, b: { volume: number }) => a + b.volume, 0) / 20);
    expect(p.currentVolume).toBe(600);
    expect(p.ratio).toBeCloseTo(600 / p.avgDailyVolume20D);
    expect(calls[0]!.url).toContain(`symbol=${OCC}`);
    expect(calls[0]!.headers.Authorization).toBe('Bearer SYNTH_TRD');
  });

  it('Alpaca (proveedor activo alterno elegido en el catálogo): barras diarias del contrato', async () => {
    const bars = tradierDays(21).map((d) => ({ t: `${d.date}T04:00:00Z`, v: d.volume }));
    const { fetcher, calls } = router({ 'options/bars': () => json({ bars: { [OCC]: bars } }) });
    const active: Active = { ...FULL, OPTION_VOLUME_HISTORY: { code: 'ALPACA', apiKey: 'SYNTH_K', secretKey: 'SYNTH_S' } };
    const r = await service(active, fetcher).optionVolumeHistory(OCC, NOW.toISOString(), DS);
    expect(r).toMatchObject({ status: 'OK', source: 'ALPACA', payload: { currentVolume: null, ratio: null } });
    expect(calls[0]!.headers['APCA-API-KEY-ID']).toBe('SYNTH_K');
  });

  it('Alpaca Basic: corte actual sin `end`; corte histórico explícito conserva `end` y nunca usa barras posteriores al corte', async () => {
    const active: Active = { ...FULL, OPTION_VOLUME_HISTORY: { code: 'ALPACA', apiKey: 'SYNTH_K', secretKey: 'SYNTH_S' } };
    // Doble Basic: rechaza (403) cualquier `end`; sin `end` responde con barras, incluida una posterior al corte histórico.
    const basic = () => { const calls: string[] = []; const fetcher = (async (url: string) => { calls.push(url); if (new URL(url).searchParams.has('end')) return json({ message: 'subscription does not permit querying recent SIP data' }, 403);
      return json({ bars: { [OCC]: [...tradierDays(21).map((d) => ({ t: `${d.date}T04:00:00Z`, v: d.volume })), { t: '2026-11-12T05:00:00Z', v: 999 }] } }); }) as never; return { fetcher, calls }; };
    const cur = basic(); const ok = await service(active, cur.fetcher).optionVolumeHistory(OCC, NOW.toISOString(), DS);
    expect(new URL(cur.calls[0]!).searchParams.has('end')).toBe(false);
    expect(ok).toMatchObject({ status: 'OK', payload: { currentVolume: null } }); // la barra del 12 (posterior al corte) no se usa
    const hist = basic(); const past = await service(active, hist.fetcher).optionVolumeHistory(OCC, '2026-11-05T15:00:00Z', DS);
    expect(new URL(hist.calls[0]!).searchParams.get('end')).toBe('2026-11-05');
    expect(past).toMatchObject({ status: 'UNAVAILABLE', reasonCode: 'PROVIDER_REJECTED' }); // el 403 no se reinterpreta ni se reintenta sin `end`
    expect(hist.calls.length).toBe(1);
  });

  it('historial parcial se entrega con cobertura y la media NO se diluye con ceros (INS-11); sin ninguna sesión, proveedor sin configurar o rechazado: UNAVAILABLE', async () => {
    const few = router({ 'markets/history': () => json({ history: { day: tradierDays(12) } }) });
    const r = await service(FULL, few.fetcher).optionVolumeHistory(OCC, NOW.toISOString(), DS);
    expect(r).toMatchObject({ status: 'OK' });
    expect(r.status === 'OK' && r.payload.sessionCoverage).toEqual({ publishedSessions: 12, requestedSessions: 20, firstSessionDate: '2026-10-01', lastSessionDate: '2026-10-12' });
    // tradierDays(12) da volúmenes 100..111: la media sobre 12 sesiones es 105,5. Dividir entre 20 daría 63,3,
    // que es exactamente el relleno con ceros que INS-11 prohíbe.
    expect(r.status === 'OK' && r.payload.avgDailyVolume20D).toBeCloseTo(105.5, 10);
    const none = router({ 'markets/history': () => json({ history: { day: [] } }) });
    const empty = await service(FULL, none.fetcher).optionVolumeHistory(OCC, NOW.toISOString(), DS);
    expect(empty).toMatchObject({ status: 'UNAVAILABLE', reasonCode: 'DATA_INCOMPLETE' });
    expect(empty.status === 'UNAVAILABLE' && empty.message).toContain('ninguna de las 20');
    expect(await service({}).optionVolumeHistory(OCC, NOW.toISOString(), DS)).toMatchObject({ reasonCode: 'PROVIDER_NOT_CONFIGURED' });
    expect(await service(FULL, router({ 'markets/history': () => json({}, 401) }).fetcher).optionVolumeHistory(OCC, NOW.toISOString(), DS)).toMatchObject({ reasonCode: 'PROVIDER_REJECTED' });
    expect(await service(FULL).optionVolumeHistory('AAPL', NOW.toISOString(), DS)).toMatchObject({ reasonCode: 'INVALID_REQUEST' });
  });
});

describe('NOTICIAS (NEWS + earnings de CORPORATE_ACTIONS, vía catálogo)', () => {
  const news = { news: [{ id: 1, headline: 'Apple beats estimates', summary: 'x', created_at: '2026-11-11T10:00:00Z', symbols: ['AAPL'], url: 'https://example.com/a' }, { headline: 'sin id' }] };
  const earnings = { earningsCalendar: [{ date: '2026-11-18', hour: 'amc', symbol: 'AAPL' }] };
  const params = { lookbackHours: 72, freshnessLimitSeconds: 86_400 };

  it('arma el input del core: fuentes con estado, artículos válidos y earnings programados; el core real lo acepta', async () => {
    const { fetcher } = router({ 'v1beta1/news': () => json(news), 'calendar/earnings': () => json(earnings) });
    const feed = await service(FULL, fetcher).noticias('AAPL', '2026-11-20', params, DS);
    expect(feed.status).toBe('OK');
    if (feed.status !== 'OK') return;
    const p = feed.payload as any;
    expect(p.articles).toHaveLength(1);
    expect(p.sources).toEqual([{ source: 'ALPACA', status: 'OK', observedAt: NOW.toISOString() }, { source: 'FINNHUB', status: 'OK', observedAt: NOW.toISOString() }]);
    expect(p.earnings).toMatchObject({ status: 'SCHEDULED', dates: [{ date: '2026-11-18', timing: 'AMC' }], coverageEnd: '2026-11-20' });
    const result = await noticiasPlugin.evaluate({ symbol: 'AAPL', strategy: 'CASH_SECURED_PUT', asOf: NOW.toISOString(), evaluatedAt: NOW.toISOString(), ...feed.payload } as never);
    expect(result.status).not.toBe('UNAVAILABLE');
  });

  it('una fuente caída se declara UNAVAILABLE; capacidades sin proveedor no aportan; sin ninguna fuente → UNAVAILABLE', async () => {
    const { fetcher } = router({ 'v1beta1/news': () => json({}, 403), 'calendar/earnings': () => json({ earningsCalendar: [] }) });
    const feed = await service(FULL, fetcher).noticias('AAPL', '2026-11-20', params, DS);
    expect(feed.status).toBe('OK');
    const p = (feed as any).payload;
    expect(p.sources[0]).toMatchObject({ source: 'ALPACA', status: 'UNAVAILABLE', errorCode: 'PROVIDER_REJECTED' });
    expect(p.articles).toEqual([]);
    expect(p.earnings).toMatchObject({ status: 'UNKNOWN', dates: [] }); // calendario vacío ≠ ausencia certificada
    const down = router({ 'v1beta1/news': () => json({}, 500), 'calendar/earnings': () => json({}, 500) });
    expect(await service(FULL, down.fetcher).noticias('AAPL', '2026-11-20', params, DS)).toMatchObject({ status: 'UNAVAILABLE' });
    expect(await service({}).noticias('AAPL', '2026-11-20', params, DS)).toMatchObject({ status: 'UNAVAILABLE', reasonCode: 'CREDENTIALS_MISSING' });
    // RSS aún no tiene adaptador: elegirlo como NEWS no cae silenciosamente a Alpaca.
    const rss = await service({ ...FULL, NEWS: { code: 'RSS' } }, router({ 'calendar/earnings': () => json(earnings) }).fetcher).noticias('AAPL', '2026-11-20', params, DS);
    // Se declara con el proveedor REAL que nombra el catálogo (RSS es una fuente admitida por el contrato), no con el nombre de la capacidad.
    expect((rss as any).payload.sources[0]).toMatchObject({ source: 'RSS', status: 'UNAVAILABLE', errorCode: 'PROVIDER_NOT_SUPPORTED' });
  });
});

describe('NOTICIAS: normalización de las fuentes declaradas (contrato del core)', () => {
  const params = { lookbackHours: 72, freshnessLimitSeconds: 86_400 };
  const coverage = { maxHorizonDays: 120, probeLookbackDays: 400 };
  const evaluate = (feed: any) => noticiasPlugin.evaluate({ symbol: 'AAPL', strategy: 'CASH_SECURED_PUT', asOf: NOW.toISOString(), evaluatedAt: NOW.toISOString(), ...feed.payload } as never);
  const sourcesOf = (feed: any) => feed.payload.sources.map((x: any) => x.source);
  const news = router({ 'v1beta1/news': () => json({ news: [{ id: 1, headline: 'AAPL corporate update', created_at: '2026-11-11T12:00:00Z', symbols: ['AAPL'] }] }) });

  it('caso real (MongoDB): CORPORATE_ACTIONS = FMP sin credencial → se declara FMP UNAVAILABLE, el core NO lo rechaza y la fuente del calendario es FMP', async () => {
    const feed: any = await service({ NEWS: FULL.NEWS, CORPORATE_ACTIONS: { code: 'FMP' } } as any, news.fetcher).noticias('AAPL', '2026-12-18', { ...params, earningsCoverage: coverage } as never, DS);
    expect(feed.status).toBe('OK');
    expect(feed.payload.sources).toMatchObject([{ source: 'ALPACA', status: 'OK' }, { source: 'FMP', status: 'UNAVAILABLE', errorCode: 'CREDENTIALS_MISSING' }]);
    expect(feed.payload.earnings).toMatchObject({ status: 'UNKNOWN', source: 'FMP', reason: 'COVERAGE_UNPROVEN' });
    const result = await evaluate(feed); // antes: INVALID_DATA «sources.1.source: Fuente no admitida»
    expect(result.status).toBe('UNAVAILABLE');
    expect(result.explanation).toContain('No se puede certificar la ausencia de earnings');
    expect(result.explanation).not.toContain('INVALID_DATA');
  });

  it('ningún nombre de capacidad llega como fuente: sin proveedor se registra una brecha explícita y el resto se evalúa', async () => {
    const noCorp: any = await service({ NEWS: FULL.NEWS } as any, news.fetcher).noticias('AAPL', '2026-12-18', { ...params, earningsCoverage: coverage } as never, DS);
    expect(sourcesOf(noCorp)).toEqual(['ALPACA']);
    expect(noCorp.payload.capabilityGaps).toEqual([{ capability: 'CORPORATE_ACTIONS', errorCode: 'PROVIDER_NOT_CONFIGURED' }]);
    expect(noCorp.payload.earnings.source).toBe('NONE'); // no se consultó ningún proveedor de calendario
    expect((await evaluate(noCorp)).status).toBe('UNAVAILABLE'); // sin calendario no se certifica la ausencia de earnings
    const unsupported: any = await service({ ...FULL, CORPORATE_ACTIONS: { code: 'YAHOO_FINANCE' } } as any, news.fetcher).noticias('AAPL', '2026-12-18', { ...params, earningsCoverage: coverage } as never, DS);
    expect(sourcesOf(unsupported)).toEqual(['ALPACA']); // un proveedor no admitido por el contrato no se declara como fuente
    expect(unsupported.payload.capabilityGaps).toMatchObject([{ capability: 'CORPORATE_ACTIONS', errorCode: 'PROVIDER_NOT_SUPPORTED', providerCode: 'YAHOO_FINANCE' }]);
    await evaluate(unsupported); // no lanza NoticiasInputError
  });

  it('con el calendario de FMP disponible el core evalúa normalmente (FAIL/PASS por sentimiento y reglas), nunca INVALID_DATA', async () => {
    const r = router({ 'v1beta1/news': () => json({ news: [{ id: 1, headline: 'AAPL corporate update', created_at: '2026-11-11T12:00:00Z', symbols: ['AAPL'] }] }),
      'earning_calendar': () => json([{ date: '2026-10-29', symbol: 'AAPL', time: 'amc' }]) });
    const feed: any = await service({ NEWS: FULL.NEWS, CORPORATE_ACTIONS: { code: 'FMP', apiKey: 'FMP_KEY' } } as any, r.fetcher).noticias('AAPL', '2026-12-18', { ...params, earningsCoverage: coverage } as never, DS);
    expect(feed.payload.sources).toMatchObject([{ source: 'ALPACA', status: 'OK' }, { source: 'FMP', status: 'OK' }]);
    expect(feed.payload.earnings).toMatchObject({ status: 'NONE_SCHEDULED', source: 'FMP' });
    const result = await evaluate(feed);
    expect(['PASS', 'FAIL']).toContain(result.status);
    expect(result.explanation).not.toContain('INVALID_DATA');
  });
});

describe('NOTICIAS: calendario de earnings (cobertura no garantizada)', () => {
  const run = async (cal: unknown) => ((await service(FULL, router({ 'v1beta1/news': () => json({ news: [] }), 'calendar/earnings': () => json({ earningsCalendar: cal }) }).fetcher).noticias('AAPL', '2026-11-20', { lookbackHours: 72, freshnessLimitSeconds: 86_400 }, DS)) as any).payload.earnings;
  // Sin política de cobertura explícita el llamador no obtiene certificación: el motivo lo dice (REQ-MFU-06, tarea 1.3).
  it('vacío → UNKNOWN; eventos válidos → SCHEDULED; fechas inválidas no se inventan (solo inválidas → UNKNOWN; mezcla → solo las válidas)', async () => {
    expect(await run([])).toEqual({ status: 'UNKNOWN', dates: [], source: 'FINNHUB', observedAt: NOW.toISOString(), reason: 'COVERAGE_POLICY_MISSING' });
    expect(await run([{ date: '2026-11-18', hour: 'amc' }])).toMatchObject({ status: 'SCHEDULED', dates: [{ date: '2026-11-18', timing: 'AMC' }], coverageEnd: '2026-11-20' });
    expect(await run([{ date: 'no-es-fecha' }, { date: '2026-13-45' }, { hour: 'bmo' }, null])).toMatchObject({ status: 'UNKNOWN', dates: [] });
    expect(await run([{ date: 'x' }, { date: '2026-11-19', hour: 'bmo' }])).toMatchObject({ status: 'SCHEDULED', dates: [{ date: '2026-11-19', timing: 'BMO' }] });
  });

  // El veto depende de la VENTANA DEL CONTRATO, no de que el proveedor devuelva alguna fecha: una fecha anterior al
  // corte no es un earnings programado en la vida del contrato, y sin política no se certifica su ausencia.
  it('distingue dentro y fuera de la ventana del contrato', async () => {
    expect(await run([{ date: '2026-11-11', hour: 'bmo' }])).toMatchObject({ status: 'SCHEDULED', dates: [{ date: '2026-11-11', timing: 'BMO' }] }); // frontera inicial inclusiva
    expect(await run([{ date: '2026-11-20', hour: 'amc' }])).toMatchObject({ status: 'SCHEDULED', dates: [{ date: '2026-11-20', timing: 'AMC' }] }); // frontera final inclusiva
    expect(await run([{ date: '2026-08-01', hour: 'amc' }])).toMatchObject({ status: 'UNKNOWN', dates: [], reason: 'COVERAGE_POLICY_MISSING' });
    expect(await run([{ date: '2026-12-01', hour: 'amc' }])).toMatchObject({ status: 'UNKNOWN', dates: [], reason: 'COVERAGE_POLICY_MISSING' }); // posterior al vencimiento
  });
});

// REQ-MFU-06 a 10. La política la fija el llamador; el servicio no tiene valores propios. Corte NOW = 2026-11-11,
// de modo que la frontera inclusiva de 120 días cae en 2027-03-11 y la ventana de prueba arranca en 2025-10-07.
describe('NOTICIAS: ausencia certificada de earnings con cobertura probada', () => {
  const COVERAGE = { maxHorizonDays: 120, probeLookbackDays: 400 } as const;
  const params = (policy: unknown = COVERAGE) => ({ lookbackHours: 72, freshnessLimitSeconds: 86_400, ...(policy === undefined ? {} : { earningsCoverage: policy }) });
  const feedOf = async (cal: unknown, expiration = '2026-11-20', policy: unknown = COVERAGE, calStatus = 200) => {
    const { fetcher, calls } = router({ 'v1beta1/news': () => json({ news: [] }), 'calendar/earnings': () => json({ earningsCalendar: cal }, calStatus) });
    const feed = await service(FULL, fetcher).noticias('AAPL', expiration, params(policy) as never, DS);
    return { payload: (feed as any).payload, calls };
  };
  const run = async (...args: Parameters<typeof feedOf>) => (await feedOf(...args)).payload.earnings;

  it('certifica la ausencia con cobertura probada y dentro del horizonte', async () => {
    // Ninguna fecha en ventana, una fecha válida fuera que prueba que el proveedor cubre el símbolo.
    expect(await run([{ date: '2026-08-01', hour: 'amc' }])).toEqual({
      status: 'NONE_SCHEDULED', dates: [], source: 'FINNHUB', observedAt: NOW.toISOString(),
      coverageEnd: '2026-11-20', coverageProvenBy: '2026-08-01',
    });
    // La prueba reportada es la fecha válida más reciente fuera de la ventana.
    expect(await run([{ date: '2026-02-01' }, { date: '2026-08-01' }, { date: '2026-05-01' }]))
      .toMatchObject({ status: 'NONE_SCHEDULED', coverageProvenBy: '2026-08-01' });
  });

  it('sin cobertura probada conserva UNKNOWN con COVERAGE_UNPROVEN', async () => {
    expect(await run([])).toEqual({ status: 'UNKNOWN', dates: [], source: 'FINNHUB', observedAt: NOW.toISOString(), reason: 'COVERAGE_UNPROVEN' });
    // Fechas inválidas no prueban cobertura: se descartan antes de contar.
    expect(await run([{ date: 'no-es-fecha' }, { date: '2026-13-45' }, { hour: 'bmo' }, null]))
      .toMatchObject({ status: 'UNKNOWN', dates: [], reason: 'COVERAGE_UNPROVEN' });
    expect(await run([])).not.toHaveProperty('coverageEnd');
  });

  it('aplica el horizonte máximo de forma inclusiva', async () => {
    const proof = [{ date: '2026-08-01', hour: 'amc' }];
    expect(await run(proof, '2027-03-11')).toMatchObject({ status: 'NONE_SCHEDULED', coverageEnd: '2027-03-11' }); // exactamente 120 días
    expect(await run(proof, '2027-03-12')).toMatchObject({ status: 'UNKNOWN', dates: [], reason: 'HORIZON_EXCEEDED' }); // 121 días
    expect(await run(proof, '2027-03-12')).not.toHaveProperty('coverageEnd');
  });

  // Hallazgo de la verificación: una distancia negativa no excede el horizonte, así que la primera versión
  // certificaba la ausencia con un `coverageEnd` ya transcurrido. Falla cerrada antes de mirar el horizonte.
  it('no certifica una ausencia cuando el vencimiento ya transcurrió', async () => {
    expect(await run([{ date: '2026-08-01', hour: 'amc' }], '2020-01-01')).toEqual({
      status: 'UNKNOWN', dates: [], source: 'FINNHUB', observedAt: NOW.toISOString(), reason: 'EXPIRATION_ELAPSED',
    });
  });

  it('el veto por earnings en ventana tiene prioridad sobre horizonte y cobertura', async () => {
    // Vencimiento mucho más allá del horizonte, con una fecha dentro de la ventana: el riesgo no se oculta.
    expect(await run([{ date: '2027-02-02', hour: 'amc' }], '2027-12-17')).toMatchObject({
      status: 'SCHEDULED', dates: [{ date: '2027-02-02', timing: 'AMC' }], coverageEnd: '2027-12-17',
    });
    // Fechas dentro y fuera: solo las de la ventana viajan en `dates` (el esquema del core las exige así).
    expect(await run([{ date: '2026-08-01' }, { date: '2026-11-18', hour: 'bmo' }])).toMatchObject({
      status: 'SCHEDULED', dates: [{ date: '2026-11-18', timing: 'BMO' }],
    });
  });

  it('ningún fallo del proveedor certifica ausencia', async () => {
    const rejected = await feedOf([{ date: '2026-08-01' }], '2026-11-20', COVERAGE, 403);
    expect(rejected.payload.earnings).toMatchObject({ status: 'UNKNOWN', dates: [], reason: 'COVERAGE_UNPROVEN' });
    expect(rejected.payload.earnings).not.toHaveProperty('coverageEnd');
    expect(rejected.payload.sources).toContainEqual({ source: 'FINNHUB', status: 'UNAVAILABLE', observedAt: NOW.toISOString(), errorCode: 'PROVIDER_REJECTED' });
    // Límite de solicitudes: se registra el motivo y no se deduce ausencia.
    const limited = await feedOf([{ date: '2026-08-01' }], '2026-11-20', COVERAGE, 429);
    expect(limited.payload.earnings).toMatchObject({ status: 'UNKNOWN', reason: 'COVERAGE_UNPROVEN' });
    expect(limited.payload.sources).toContainEqual({ source: 'FINNHUB', status: 'UNAVAILABLE', observedAt: NOW.toISOString(), errorCode: 'RATE_LIMITED' });
    // Credencial ausente: no se emite consulta alguna.
    const noKey = await service({ ...FULL, CORPORATE_ACTIONS: { code: 'FINNHUB' } }, router({ 'v1beta1/news': () => json({ news: [] }) }).fetcher)
      .noticias('AAPL', '2026-11-20', params() as never, DS);
    expect((noKey as any).payload.earnings).toMatchObject({ status: 'UNKNOWN', reason: 'COVERAGE_UNPROVEN' });
    expect((noKey as any).payload.sources).toContainEqual({ source: 'FINNHUB', status: 'UNAVAILABLE', observedAt: NOW.toISOString(), errorCode: 'CREDENTIALS_MISSING' });
  });

  // Bloqueo de cuota VIGENTE: la solicitud no se emite (P-9). Distinto del 429, que sí llega al proveedor.
  it('con la cuota bloqueada no emite la consulta ni deduce ausencia', async () => {
    const quota = new QuotaRegistry();
    quota.registrar429(quotaKey('finnhub.io', 'SYNTH_FIN'), false, undefined, NOW.getTime());
    const { fetcher, calls } = router({ 'v1beta1/news': () => json({ news: [] }), 'calendar/earnings': () => json({ earningsCalendar: [{ date: '2026-08-01' }] }) });
    const feed = await new CoreFeedService({ providers: catalog(FULL), fetcher, now: () => NOW, quota })
      .noticias('AAPL', '2026-11-20', params() as never, DS);
    const p = (feed as any).payload;
    expect(calls.filter((c) => c.url.includes('calendar/earnings'))).toHaveLength(0);
    expect(p.earnings).toMatchObject({ status: 'UNKNOWN', dates: [], reason: 'COVERAGE_UNPROVEN' });
    expect(p.earnings).not.toHaveProperty('coverageEnd');
    expect(p.sources).toContainEqual({ source: 'FINNHUB', status: 'UNAVAILABLE', observedAt: NOW.toISOString(), errorCode: 'PROVIDER_QUOTA_EXHAUSTED' });
  });

  it('consulta el calendario una sola vez por evaluación, con la ventana ampliada hacia atrás', async () => {
    const { calls } = await feedOf([{ date: '2026-08-01' }]);
    const calendar = calls.filter((c) => c.url.includes('calendar/earnings'));
    expect(calendar).toHaveLength(1);
    expect(calendar[0]!.url).toContain('from=2025-10-07'); // 400 días antes del corte
    expect(calendar[0]!.url).toContain('to=2026-11-20');
  });

  it('el core real certifica la ausencia y permite PASS; sin certificar sigue UNAVAILABLE', async () => {
    const evaluate = async (cal: unknown, expiration = '2026-11-20') => {
      const { payload } = await feedOf(cal, expiration);
      return noticiasPlugin.evaluate({ symbol: 'AAPL', strategy: 'CASH_SECURED_PUT', asOf: NOW.toISOString(), evaluatedAt: NOW.toISOString(), ...payload } as never);
    };
    const certified = await evaluate([{ date: '2026-08-01', hour: 'amc' }]);
    expect(certified.status).toBe('PASS');
    expect(await evaluate([]).then((r) => r.status)).toBe('UNAVAILABLE'); // COVERAGE_UNPROVEN
    expect(await evaluate([{ date: '2026-08-01' }], '2027-03-12').then((r) => r.status)).toBe('UNAVAILABLE'); // HORIZON_EXCEEDED
    expect(await evaluate([{ date: '2026-11-18', hour: 'amc' }]).then((r) => r.status)).toBe('FAIL'); // veto por earnings en ventana
  });
});

describe('GET /core-feeds/:symbol', () => {
  it('es de solo lectura, global (ignora credenciales de cuentas), respeta el almacén y valida la petición', async () => {
    const { fetcher, calls } = router({ 'stock/metric': () => json({ metric }), 'v1beta1/news': () => json({ news: [] }), 'calendar/earnings': () => json({ earningsCalendar: [] }) });
    const seen: string[] = [];
    const port: FeedProviderPort = { resolve: async (c, ds) => { seen.push(`${c}:${ds}`); return catalog(FULL).resolve(c, ds); } };
    const app = express();
    app.get('/core-feeds/:symbol', new CoreFeedController(new CoreFeedService({ providers: port, fetcher, now: () => NOW })).getFeeds);
    expect((await request(app).get('/core-feeds/123_INVALID')).status).toBe(400);
    expect((await request(app).get('/core-feeds/AAPL?expiration=INVALID_DATE')).status).toBe(400);
    const ok = await request(app).get('/core-feeds/aapl?expiration=2026-11-20').set('x-datastore-mode', 'MONGODB').set('APCA-API-KEY-ID', 'USUARIO_NO_DEBE_USARSE').set('x-user-email', 'a@x.com');
    expect(ok.status).toBe(200);
    expect(ok.body.data.FUNDAMENTAL.status).toBe('OK');
    expect(ok.body.data.INSTITUCIONAL.status).toBe('UNAVAILABLE');
    expect(ok.body.data.OPTION_VOLUME_HISTORY).toBeNull(); // sin contrato indicado no se consulta
    // La política de cobertura de earnings viaja en `parameters` para que la UI declare bajo qué política se
    // certificó una ausencia (REQ-MFU-06/07). Es parámetro del modelo, no dato del proveedor.
    expect(ok.body.data.parameters).toEqual({
      lookbackHours: 72,
      freshnessLimitSeconds: 86_400,
      earningsCoverage: {
        policyId: 'SIXSEVEN-NWS-CALENDAR-COVERAGE-EXPERIMENTAL',
        version: '1.0.0',
        approvalRef: 'SIXSEVEN-NWS-CALENDAR-COVERAGE-EXPERIMENTAL-1.0.0 (no es una política financiera aprobada)',
        maxHorizonDays: 120,
        probeLookbackDays: 400,
      },
    });
    expect(seen.every((s) => s.endsWith(':MONGODB'))).toBe(true);
    expect(JSON.stringify(calls)).not.toContain('USUARIO_NO_DEBE_USARSE');
  });

  it('S-2: ?contract=...&spot=... sin expiration devuelve INSTITUCIONAL UNAVAILABLE con reasonCode INVALID_REQUEST', async () => {
    const { fetcher } = router({ 'stock/metric': () => json({ metric }), 'v1beta1/news': () => json({ news: [] }), 'calendar/earnings': () => json({ earningsCalendar: [] }) });
    const svc = new CoreFeedService({ providers: catalog(FULL), fetcher, now: () => NOW });
    const spyInst = vi.spyOn(svc, 'institucional');
    const spyNotReq = vi.spyOn(svc, 'institucionalNotRequested');
    const app = express();
    app.get('/core-feeds/:symbol', new CoreFeedController(svc).getFeeds);

    const res = await request(app).get('/core-feeds/AAPL?contract=AAPL260116C00200000&spot=220');
    expect(res.status).toBe(200);
    expect(spyInst).not.toHaveBeenCalled();
    expect(spyNotReq).toHaveBeenCalled();
    expect(res.body.data.INSTITUCIONAL).toMatchObject({
      status: 'UNAVAILABLE',
      reasonCode: 'INVALID_REQUEST',
    });
    expect(res.body.data.OPTION_VOLUME_HISTORY).toBeNull();
  });
});

describe('FUNDAMENTAL: fechas de obtención, publicación y período (política académica)', () => {
  const filings = [
    { form: '8-K', filedDate: '2026-11-05 00:00:00' },
    { form: '10-Q', filedDate: '2026-10-30 00:00:00', acceptedDate: '2026-10-30 17:00:00' },
    { form: '10-Q', filedDate: '2026-07-31 00:00:00' },
  ];
  const series = { quarterly: { currentRatio: [{ period: '2026-09-26', v: 0.9 }, { period: '2026-06-27', v: 1 }] } };

  it('publishedAt sale del último 10-Q/10-K presentado (no de la consulta); periodEnd de la serie trimestral; ambos distintos de observedAt', async () => {
    const { fetcher } = router({ 'stock/metric': () => json({ metric, series }), 'stock/filings': () => json(filings) });
    const r = await service(FULL, fetcher).fundamental('AAPL', DS);
    expect(r.status).toBe('OK');
    if (r.status !== 'OK') return;
    const input = r.payload.fundamentalInput as any;
    expect(input).toMatchObject({ observedAt: NOW.toISOString(), publishedAt: '2026-10-30T00:00:00.000Z', periodEnd: '2026-09-26' });
    const dto = await fundamentalCore.evaluate({ symbol: 'AAPL', strategy: 'CASH_SECURED_PUT', timeframe: '1Day', asOf: NOW.toISOString(), evaluatedAt: NOW.toISOString(),
      fundamentalInput: { ...input, policy: { ...ACADEMIC_POLICY_C05.fundamental } } } as never);
    expect(dto.evidence.find((e) => e.metric === 'FND-01.publishedAt')?.observedValue).toBe('2026-10-30T00:00:00.000Z');
    expect(dto.evidence.some((e) => e.metric.startsWith('FND-01.issue.'))).toBe(false);
  });

  it('sin fecha de publicación fiable NO se inventa: la métrica llega y el core declara la frescura UNAVAILABLE', async () => {
    for (const handler of [() => json([{ form: '8-K', filedDate: '2026-11-05 00:00:00' }]), () => json({}, 500)]) {
      const { fetcher } = router({ 'stock/metric': () => json({ metric, series }), 'stock/filings': handler });
      const r = await service(FULL, fetcher).fundamental('AAPL', DS);
      expect(r.status).toBe('OK');
      if (r.status !== 'OK') continue;
      const input = r.payload.fundamentalInput as any;
      expect(input.publishedAt).toBeUndefined();
      const dto = await fundamentalCore.evaluate({ symbol: 'AAPL', strategy: 'CASH_SECURED_PUT', timeframe: '1Day', asOf: NOW.toISOString(), evaluatedAt: NOW.toISOString(),
        fundamentalInput: { ...input, policy: { ...ACADEMIC_POLICY_C05.fundamental } } } as never);
      expect(dto.status).toBe('UNAVAILABLE');
      expect(dto.evidence.find((e) => e.metric === 'FND-01.issue.publishedAt')?.observedValue).toBe('MISSING_DATA');
    }
  });

  it('SEC EDGAR provee métricas fundamentales cuando es el proveedor activo de FUNDAMENTALS', async () => {
    const fakeSubmissions = {
      filings: {
        recent: {
          form: ['10-Q'],
          filingDate: ['2026-10-30'],
          reportDate: ['2026-09-30'], accessionNumber: ['0000320193-26-000001'], acceptanceDateTime: ['2026-10-30T21:00:00.000Z'],
        },
      },
    };
    const fakeCompanyFacts = {
      facts: {
        'us-gaap': {
          EarningsPerShareDiluted: { units: { 'USD/shares': [{ start: '2026-07-01', end: '2026-09-30', val: 1.5, accn: '0000320193-26-000001', filed: '2026-10-30', form: '10-Q' }] } },
          Revenues: { units: { USD: [{ start: '2026-07-01', end: '2026-09-30', val: 100000, accn: '0000320193-26-000001', filed: '2026-10-30', form: '10-Q' }, { start: '2025-07-01', end: '2025-09-30', val: 90000, accn: '0000320193-26-000001', filed: '2026-10-30', form: '10-Q' }] } },
          OperatingIncomeLoss: { units: { USD: [{ start: '2026-07-01', end: '2026-09-30', val: 25000, accn: '0000320193-26-000001', filed: '2026-10-30', form: '10-Q' }] } },
          AssetsCurrent: { units: { USD: [{ end: '2026-09-30', val: 50000, accn: '0000320193-26-000001', filed: '2026-10-30', form: '10-Q' }] } },
          LiabilitiesCurrent: { units: { USD: [{ end: '2026-09-30', val: 25000, accn: '0000320193-26-000001', filed: '2026-10-30', form: '10-Q' }] } },
          InventoryNet: { units: { USD: [{ end: '2026-09-30', val: 0, accn: '0000320193-26-000001', filed: '2026-10-30', form: '10-Q' }] } },
          DebtCurrent: { units: { USD: [{ end: '2026-09-30', val: 0, accn: '0000320193-26-000001', filed: '2026-10-30', form: '10-Q' }] } },
          StockholdersEquity: { units: { USD: [{ end: '2026-09-30', val: 20000, accn: '0000320193-26-000001', filed: '2026-10-30', form: '10-Q' }] } },
          LongTermDebtNoncurrent: { units: { USD: [{ end: '2026-09-30', val: 10000, accn: '0000320193-26-000001', filed: '2026-10-30', form: '10-Q' }] } },
        },
      },
    };
    const { fetcher } = router({
      'submissions': () => json(fakeSubmissions),
      'companyfacts': () => json(fakeCompanyFacts),
      'company_tickers': () => json({ '0': { cik_str: 320193, ticker: 'AAPL', title: 'Apple Inc.' } }),
    });

    const activeSec = {
      FUNDAMENTALS: { code: 'SEC_EDGAR', contact: 'authorized@compliance.org', operatorAuthorized: true },
    };
    const r = await service(activeSec as any, fetcher).fundamental('AAPL', DS);
    expect(r.status).toBe('OK');
    if (r.status === 'OK') {
      expect(r.source).toBe('SEC_EDGAR');
      expect((r.payload as any).fundamentalInput.source).toBe('SEC_EDGAR');
      expect((r.payload as any).fundamentalInput.metrics.eps).toBe(1.5);
    }
  });

  it('Finnhub provee noticias cuando es el proveedor activo de NEWS', async () => {
    const fakeNews = [
      { id: 999, headline: 'Finnhub Live News', datetime: 1731859200, summary: 'Summary text', url: 'https://finnhub.io/news/999' },
    ];
    const { fetcher } = router({
      'company-news': () => json(fakeNews),
      'earnings': () => json({ earningsCalendar: [] }),
    });

    const activeNews = {
      NEWS: { code: 'FINNHUB', apiKey: 'FINNHUB_KEY' },
      CORPORATE_ACTIONS: { code: 'FINNHUB', apiKey: 'FINNHUB_KEY' },
    };
    const r = await service(activeNews as any, fetcher).noticias('AAPL', '2026-11-20', { lookbackHours: 24, freshnessLimitSeconds: 3600 }, DS);
    expect(r.status).toBe('OK');
    if (r.status === 'OK') {
      const articles = (r.payload as any).articles as any[];
      expect(articles.length).toBeGreaterThan(0);
      expect(articles[0].source).toBe('FINNHUB');
      expect(articles[0].headline).toBe('Finnhub Live News');
    }
  });

  it('Alpha Vantage provee fundamentales cuando es el proveedor activo de FUNDAMENTALS', async () => {
    const fakeOverview = {
      Symbol: 'AAPL',
      PERatio: '30.5',
      PEGRatio: '1.9',
      EPS: '6.40',
      MarketCapitalization: '3400000000000',
    };
    const { fetcher } = router({
      'function=OVERVIEW': () => json(fakeOverview),
    });
    const activeAv = {
      FUNDAMENTALS: { code: 'ALPHA_VANTAGE', apiKey: 'AV_KEY' },
    };
    const r = await service(activeAv as any, fetcher).fundamental('AAPL', DS);
    expect(r.status).toBe('OK');
    if (r.status === 'OK') {
      expect(r.source).toBe('ALPHA_VANTAGE');
      expect((r.payload as any).fundamentalInput.metrics.peRatio).toBe(30.5);
    }
  });

  it('FMP provee fundamentales cuando es el proveedor activo de FUNDAMENTALS', async () => {
    const fakeProfile = [{ symbol: 'AAPL', companyName: 'Apple Inc.', sector: 'Technology' }];
    const fakeMetrics = [{ peRatioTTM: 32.1, debtToEquityTTM: 1.7 }];
    const { fetcher } = router({
      'profile': () => json(fakeProfile),
      'key-metrics-ttm': () => json(fakeMetrics),
    });
    const activeFmp = {
      FUNDAMENTALS: { code: 'FMP', apiKey: 'FMP_KEY' },
    };
    const r = await service(activeFmp as any, fetcher).fundamental('AAPL', DS);
    expect(r.status).toBe('OK');
    if (r.status === 'OK') {
      expect(r.source).toBe('FMP');
      expect((r.payload as any).fundamentalInput.metrics.peRatio).toBe(32.1);
      expect((r.payload as any).fundamentalInput.metrics.debtToEquity).toBe(1.7);
    }
  });

  it('FMP provee eventos corporativos (earnings calendar) cuando es el proveedor activo', async () => {
    const fakeEarnings = [
      { date: '2026-11-25', symbol: 'AAPL', time: 'amc', epsEstimated: 2.1 },
    ];
    const { fetcher } = router({
      'news': () => json([]),
      'earning_calendar': () => json(fakeEarnings),
    });
    const active = {
      NEWS: { code: 'ALPACA', apiKey: 'KEY', secretKey: 'SECRET' },
      CORPORATE_ACTIONS: { code: 'FMP', apiKey: 'FMP_KEY' },
    };
    const r = await service(active as any, fetcher).noticias('AAPL', '2026-11-28', { lookbackHours: 24, freshnessLimitSeconds: 3600 }, DS);
    expect(r.status).toBe('OK');
    if (r.status === 'OK') {
      expect(r.source).toContain('FMP');
      expect((r.payload as any).earnings.status).toBe('SCHEDULED');
      expect((r.payload as any).earnings.dates[0].date).toBe('2026-11-25');
    }
  });
});
