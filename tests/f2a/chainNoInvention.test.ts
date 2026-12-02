import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  mapAlpacaSnapshot, mapWebullContract, mapYahooContract, observedBidAsk, pairStrikes,
} from '../../projects/rest-api/options_api/src/services/f2a/chainMapping.js';
import { CspMarketService } from '../../projects/rest-api/options_api/src/services/f2a/cspMarketService.js';
import { InMemoryF2ARepository } from '../../projects/rest-api/options_api/src/repositories/f2a/inMemoryF2aRepository.js';
import { DualDatabaseManager } from '../../projects/rest-api/options_api/src/persistence/dualDatabaseManager.js';
import { getRuntimeSettings, parseConfiguration } from '../../projects/rest-api/options_api/src/config/configuration.js';

// DOBLES: fetch simulado; ningún proveedor real. Verifica que lo ausente no se convierte en cifras supuestas.
describe('mapeo de cotizaciones observadas', () => {
  it('bid/ask: solo valores publicados y coherentes', () => {
    expect(observedBidAsk(1.5, 1.6)).toEqual({ bidCents: 150, askCents: 160, midCents: 155 });
    expect(observedBidAsk(0, 0.05)).toMatchObject({ bidCents: 0, askCents: 5 });
    for (const [b, a] of [[undefined, 1], [1, undefined], [1, 0], [2, 1], ['x', 1], [null, null]] as const) expect(observedBidAsk(b, a)).toBeNull();
  });

  it('Alpaca: sin latestQuote no hay contrato; IV y delta ausentes son null (no 0.28 ni 0.5)', () => {
    const occ = 'AAPL261120C00225000';
    expect(mapAlpacaSnapshot(occ, { dailyBar: { c: 3.2 } }, 'AAPL')).toBeNull(); // antes: bid = cierre diario o 1.0
    const q = mapAlpacaSnapshot(occ, { latestQuote: { bp: 3.1, ap: 3.3 } }, 'AAPL')!;
    expect(q).toMatchObject({ strikeCents: 22500, expirationDate: '2026-11-20', optionType: 'CALL', bidCents: 310, askCents: 330, impliedVolatility: null, delta: null });
    const full = mapAlpacaSnapshot(occ, { latestQuote: { bp: 3.1, ap: 3.3 }, impliedVolatility: 0.3412, greeks: { delta: 0.4123 } }, 'AAPL')!;
    expect(full).toMatchObject({ impliedVolatility: 0.3412, delta: 0.4123 });
    expect(mapAlpacaSnapshot('NO-OCC', { latestQuote: { bp: 1, ap: 2 } }, 'AAPL')).toBeNull();
  });

  it('Yahoo y Webull: sin bid/ask no hay contrato, y no se deduce delta del estado ITM', () => {
    expect(mapYahooContract({ contractSymbol: 'X', strike: 100, expiration: 1_795_000_000, lastPrice: 2, inTheMoney: true }, 'X', 'CALL')).toBeNull();
    const y = mapYahooContract({ contractSymbol: 'X', strike: 100, expiration: 1_795_000_000, bid: 1, ask: 1.2, inTheMoney: true }, 'X', 'CALL')!;
    expect(y.delta).toBeNull();
    expect(y.impliedVolatility).toBeNull();
    // Canonical OCC and provider field names: absence of bid/ask is the only missing requirement.
    const webull = { symbol: 'AAPL261120P00100000', strike_price: '100', option_type: 'PUT', expiration_date: '2026-11-20' };
    expect(mapWebullContract({ ...webull, close: '1.5' }, 'AAPL')).toBeNull();
    expect(mapWebullContract({ ...webull, bid: '1.4', ask: '1.5', delta: '-0.4' }, 'AAPL')).toMatchObject({ delta: -0.4, impliedVolatility: null, quoteObservedAt: null });
  });

  it('Webull: OCC coherente, IV y timestamp publicados; identidades contradictorias se rechazan', () => {
    const at = '2026-11-19T15:30:00.000Z';
    const row = { symbol: 'AAPL261218P00100000', strike_price: '100', option_type: 'PUT',
      expiration_date: '2026-12-18', bid: '1.4', ask: '1.5', delta: '-0.4', imp_vol: '0.321', quote_time: String(Date.parse(at)) };
    expect(mapWebullContract(row, 'AAPL')).toMatchObject({ symbol: row.symbol, strikeCents: 10000,
      expirationDate: '2026-12-18', optionType: 'PUT', delta: -0.4, impliedVolatility: 0.321, quoteObservedAt: at });
    expect(mapWebullContract({ ...row, symbol: 'S' }, 'AAPL')).toBeNull();
    expect(mapWebullContract({ ...row, strike_price: '101' }, 'AAPL')).toBeNull();
    expect(mapWebullContract({ ...row, option_type: 'CALL' }, 'AAPL')).toBeNull();
    expect(mapWebullContract(row, 'MSFT')).toBeNull();
    expect(mapWebullContract({ ...row, quote_time: undefined }, 'AAPL')?.quoteObservedAt).toBeNull();
  });

  it('una pata ausente no se rellena con cotizaciones de relleno: el strike se omite', () => {
    const call = mapAlpacaSnapshot('AAPL261120C00225000', { latestQuote: { bp: 1, ap: 1.1 } }, 'AAPL')!;
    const put = mapAlpacaSnapshot('AAPL261120P00225000', { latestQuote: { bp: 2, ap: 2.1 } }, 'AAPL')!;
    const lonely = mapAlpacaSnapshot('AAPL261120C00230000', { latestQuote: { bp: 1, ap: 1.1 } }, 'AAPL')!;
    expect(pairStrikes([call, put, lonely]).map((r) => r.strikeCents)).toEqual([22500]);
  });
});

function service() {
  const settings = getRuntimeSettings(parseConfiguration({ ALPACA_API_KEY_ID: 'SYNTH_KEY', ALPACA_API_SECRET_KEY: 'SYNTH_SECRET' }));
  DualDatabaseManager.configure(settings);
  const credsRepo = {
    async getGeneralMarketCredentials(code: string) {
      if (code === 'ALPACA') {
        return { apiKey: 'SYNTH_KEY', secretKey: 'SYNTH_SECRET' };
      }
      return {};
    },
    async updateProviderCredentials() {
      return { success: true, message: 'ok' };
    },
  };
  return new CspMarketService(new InMemoryF2ARepository(), settings, undefined, undefined, credsRepo);
}
const alpacaSnapshots = (snapshots: Record<string, unknown>) =>
  vi.fn(async () => new Response(JSON.stringify({ snapshots }), { status: 200 }));

describe('CspMarketService sin datos inventados', () => {
  afterEach(() => vi.unstubAllGlobals());

  it('Alpaca: vencimientos observados en los contratos recibidos; el calendario calculado va aparte como referencia educativa', async () => {
    vi.stubGlobal('fetch', alpacaSnapshots({
      AAPL261120C00225000: { latestQuote: { bp: 3, ap: 3.1 } }, AAPL261120P00225000: { latestQuote: { bp: 2, ap: 2.1 } },
      AAPL261127C00225000: { latestQuote: { bp: 3, ap: 3.1 } }, AAPL261127P00225000: { latestQuote: { bp: 2, ap: 2.1 } },
      AAPL261127C00230000: { dailyBar: { c: 9 } }, // sin cotización: no existe en la salida
    }));
    const out = await service().getOptionChain('AAPL', 22423, true, 'ALPACA', 'POSTGRES_SUPABASE');
    expect(out.source).toBe('ALPACA_LIVE_FEED');
    expect(out.expirations).toEqual(['2026-11-20', '2026-11-27']);
    expect(out.expirationsSource).toBe('PROVIDER_PUBLISHED');
    expect(out.strikes.map((r) => r.strikeCents)).toEqual([22500, 22500]); // por vencimiento, dos filas del mismo strike
    expect(JSON.stringify(out.strikes)).not.toMatch(/0\.28|0\.265|0\.275/); // sin IV por defecto
    expect(out.strikes[0]!.call.impliedVolatility).toBeNull();
    // El calendario calculado no se mezcla con los vencimientos publicados.
    expect(out.educationalCalendar!.length).toBeGreaterThan(0);
    expect(out.expirations).not.toEqual(out.educationalCalendar);
  });

  it('Alpaca sin ninguna cotización utilizable: error explícito, no filas supuestas', async () => {
    vi.stubGlobal('fetch', alpacaSnapshots({ AAPL261120C00225000: { dailyBar: { c: 3 } } }));
    await expect(service().getOptionChain('AAPL', 22423, true, 'ALPACA', 'POSTGRES_SUPABASE')).rejects.toThrow(/no publicó contratos con bid\/ask/);
  });

  it('Yahoo bloqueado (401): ya no devuelve una cadena fabricada con precios fijos', async () => {
    vi.stubGlobal('fetch', vi.fn(async () => new Response('blocked', { status: 401 })));
    await expect(service().getOptionChain('TSLA', 22423, true, 'YAHOO_FINANCE', 'POSTGRES_SUPABASE')).rejects.toThrow();
    await expect(service().getSpotQuote('TSLA', true, 'YAHOO_FINANCE', 'POSTGRES_SUPABASE')).rejects.toThrow(/Sin fallback silencioso/);
  });

  it('proveedor desconocido en modo LIVE: error; el modelo educativo solo se sirve si se pide (no live) y se rotula', async () => {
    const s = service();
    await expect(s.getOptionChain('AAPL', 22423, true, 'NOPE', 'POSTGRES_SUPABASE')).rejects.toThrow(/no soportado/);
    await expect(s.getSpotQuote('AAPL', true, 'NOPE', 'POSTGRES_SUPABASE')).rejects.toThrow(/no soportado/);
    const model = await s.getOptionChain('AAPL', 22423, false, 'ALPACA', 'POSTGRES_SUPABASE');
    expect(model.source).toBe('BENCHMARK_MODEL');
    expect(model.expirationsSource).toBe('EDUCATIONAL_MODEL');
  });

  it('cotización spot Alpaca sin latestQuote: bid/ask null, no spot±5 centavos', async () => {
    vi.stubGlobal('fetch', vi.fn(async () => new Response(JSON.stringify({ latestTrade: { p: 224.23, t: '2026-11-11T15:00:00Z' } }), { status: 200 })));
    const q = await service().getSpotQuote('AAPL', true, 'ALPACA', 'POSTGRES_SUPABASE');
    expect(q).toMatchObject({ spotPriceCents: 22423, bidCents: null, askCents: null });
  });
});
