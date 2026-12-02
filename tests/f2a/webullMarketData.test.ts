import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import express from 'express';
import request from 'supertest';
import { CspMarketService, MarketUnavailableError } from '../../projects/rest-api/options_api/src/services/f2a/cspMarketService.js';
import { CspMarketController } from '../../projects/rest-api/options_api/src/controllers/f2a/cspMarketController.js';
import { createMarketRouter } from '../../projects/rest-api/options_api/src/routes/f2a/marketRouter.js';
import { InMemoryF2ARepository } from '../../projects/rest-api/options_api/src/repositories/f2a/inMemoryF2aRepository.js';
import { DualDatabaseManager } from '../../projects/rest-api/options_api/src/persistence/dualDatabaseManager.js';
import { getRuntimeSettings, parseConfiguration } from '../../projects/rest-api/options_api/src/config/configuration.js';
import { UNCONFIGURED_SHARED_PERSISTENCE } from '../../projects/rest-api/options_api/src/services/f2a/sharedPersistencePort.js';
import { WebullSandboxService } from '../../projects/rest-api/options_api/src/adapters/brokers/webull/webullSandboxService.js';
import { PROCESS_QUOTA } from '../../projects/rest-api/options_api/src/services/f2a/providerQuota.js';

// Fase 6C.2 D2–D5, VERIFY: el adaptador de datos de mercado de Webull no inventa datos ni consulta a otro proveedor.
// DOBLES: `fetch` simulado y credenciales sintéticas; ninguna solicitud real.

const DS = 'POSTGRES_SUPABASE' as const;
const RANGE = { from: '2026-12-12', to: '2026-12-29' };
const WEBULL_HOST = 'api.sandbox.webull.com';
const ENV = { WEBULL_APP_KEY: 'SYNTH_WEBULL_KEY', WEBULL_APP_SECRET: 'SYNTH_WEBULL_SECRET' };
/** Clave de demostración que el adaptador usaba por defecto: ya no tiene ningún tratamiento especial. */
const LEGACY_DEMO_KEY = '1009819148593139712';

function configure(env: Record<string, string> = ENV) {
  const settings = getRuntimeSettings(parseConfiguration({ ALPACA_API_KEY_ID: 'SYNTH_KEY', ALPACA_API_SECRET_KEY: 'SYNTH_SECRET', ...env }));
  DualDatabaseManager.configure(settings);
  WebullSandboxService.configure(settings);
  return settings;
}
const createCredsRepo = (env: Record<string, string> = ENV) => ({
  async getGeneralMarketCredentials(code: string) {
    if (code === 'WEBULL') {
      return {
        apiKey: env.WEBULL_APP_KEY,
        secretKey: env.WEBULL_APP_SECRET,
      };
    }
    if (code === 'ALPACA') {
      return {
        apiKey: env.ALPACA_API_KEY_ID ?? 'SYNTH_KEY',
        secretKey: env.ALPACA_API_SECRET_KEY ?? 'SYNTH_SECRET',
      };
    }
    return {};
  },
  async updateProviderCredentials() {
    return { success: true, message: 'ok' };
  },
});
const service = (env?: Record<string, string>) =>
  new CspMarketService(
    new InMemoryF2ARepository(),
    configure(env),
    UNCONFIGURED_SHARED_PERSISTENCE,
    () => new Date(),
    createCredsRepo(env ?? ENV)
  );

type Handler = (url: string, n: number) => Response | Promise<Response>;
function stubFetch(handler: Handler) {
  const calls: string[] = [];
  vi.stubGlobal('fetch', vi.fn(async (url: string) => { calls.push(String(url)); return handler(String(url), calls.length); }));
  return calls;
}
const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status });
const contract = (exp: string, strike: number, direction: 'CALL' | 'PUT') => ({
  symbol: `AAPL${exp.slice(2).replaceAll('-', '')}${direction === 'CALL' ? 'C' : 'P'}${String(strike * 1000).padStart(8, '0')}`,
  strikePrice: String(strike), direction, expireDate: exp, bid: '1.4', ask: '1.5', impliedVolatility: '0.3', delta: direction === 'CALL' ? '0.3' : '-0.3',
});
const failure = async (p: Promise<unknown>): Promise<any> => {
  const err = await p.then(() => null, (e) => e);
  expect(err, 'se esperaba un rechazo explícito, no datos').not.toBeNull();
  return err;
};
const onlyWebull = (calls: string[]) => calls.every((u) => new URL(u).host === WEBULL_HOST);

beforeEach(() => { PROCESS_QUOTA.limpiar(); });
afterEach(() => { vi.unstubAllGlobals(); vi.restoreAllMocks(); });

describe('adaptador de Webull — un rechazo o un error es indisponibilidad explícita, sin respaldo ni datos inventados', () => {
  const REJECTIONS: Array<[string, () => Response | never, string]> = [
    ['401', () => json({}, 401), 'PROVIDER_REJECTED'],
    ['403', () => json({}, 403), 'PROVIDER_REJECTED'],
    ['429', () => json({}, 429), 'RATE_LIMITED'],
    ['500', () => json({}, 500), 'PROVIDER_UNREACHABLE'],
    ['503', () => json({}, 503), 'PROVIDER_UNREACHABLE'],
    ['red caída', () => { throw new TypeError('fetch failed'); }, 'PROVIDER_UNREACHABLE'],
  ];

  for (const [label, respond, reasonCode] of REJECTIONS) {
    it(`cadena, ${label}: rechaza con ${reasonCode}, una sola solicitud, solo a Webull; ni Yahoo ni strikes de ejemplo`, async () => {
      const calls = stubFetch(respond as Handler);
      configure();
      const err = await failure(WebullSandboxService.getInstance().getOptionChain('AAPL', 'SYNTH_WEBULL_KEY', 'SYNTH_WEBULL_SECRET'));
      expect(err.reasonCode).toBe(reasonCode);
      expect(calls).toHaveLength(1);
      expect(onlyWebull(calls)).toBe(true);
    });

    it(`spot, ${label}: rechaza con ${reasonCode}, una sola solicitud, solo a Webull; ni Yahoo ni precio de tabla`, async () => {
      const calls = stubFetch(respond as Handler);
      configure();
      const err = await failure(WebullSandboxService.getInstance().getSpotQuote('AAPL', 'SYNTH_WEBULL_KEY', 'SYNTH_WEBULL_SECRET'));
      expect(err.reasonCode).toBe(reasonCode);
      expect(calls).toHaveLength(1);
      expect(onlyWebull(calls)).toBe(true);
    });

    it(`cadena por el servicio, ${label}: no disponible con ${reasonCode} y proveedor WEBULL`, async () => {
      const calls = stubFetch(respond as Handler);
      const err = await failure(service().getOptionChain('AAPL', 22400, true, 'WEBULL', DS, undefined, undefined, RANGE));
      expect(err).toBeInstanceOf(MarketUnavailableError);
      expect(err).toMatchObject({ reasonCode, provider: 'WEBULL' });
      expect(onlyWebull(calls)).toBe(true);
    });
  }

  it('la clave de demostración del adaptador ya no activa datos de ejemplo: un 401 con ella es un rechazo', async () => {
    const calls = stubFetch(() => json({}, 401));
    configure();
    const err = await failure(WebullSandboxService.getInstance().getOptionChain('AAPL', LEGACY_DEMO_KEY, 'cualquier-secreto'));
    expect(err.reasonCode).toBe('PROVIDER_REJECTED');
    expect(calls).toHaveLength(1);
    const demo = await failure(WebullSandboxService.getInstance().getSpotQuote('AAPL', 'demo-123', 'cualquier-secreto'));
    expect(demo.reasonCode).toBe('PROVIDER_REJECTED');
  });

  it('sin credenciales no hay clave ni secreto por defecto: CREDENTIALS_MISSING sin ninguna solicitud', async () => {
    const calls = stubFetch(() => json([contract('2026-12-18', 100, 'CALL')]));
    configure({});
    const adapter = WebullSandboxService.getInstance();
    expect((await failure(adapter.getOptionChain('AAPL'))).reasonCode).toBe('CREDENTIALS_MISSING');
    expect((await failure(adapter.getSpotQuote('AAPL'))).reasonCode).toBe('CREDENTIALS_MISSING');
    expect(calls).toHaveLength(0);
  });

  it('cadena con HTTP 200 incompleto (cuerpo que no es una lista de contratos): DATA_INCOMPLETE, sin lista vacía ni contratos', async () => {
    for (const body of [{}, { data: 'x' }, { data: { a: 1 } }, 'texto', null]) {
      stubFetch(() => json(body));
      configure();
      const err = await failure(WebullSandboxService.getInstance().getOptionChain('AAPL', 'SYNTH_WEBULL_KEY', 'SYNTH_WEBULL_SECRET'));
      expect(err.reasonCode, JSON.stringify(body)).toBe('DATA_INCOMPLETE');
    }
  });

  it('cadena con HTTP 200 válido: entrega los contratos tal como los publicó Webull', async () => {
    const published = [contract('2026-12-18', 100, 'CALL'), contract('2026-12-18', 100, 'PUT')];
    for (const body of [published, { data: published }]) {
      stubFetch(() => json(body));
      configure();
      expect(await WebullSandboxService.getInstance().getOptionChain('AAPL', 'SYNTH_WEBULL_KEY', 'SYNTH_WEBULL_SECRET')).toEqual(published);
    }
  });

  it('spot con HTTP 200 incompleto: sin precio utilizable no hay precio predeterminado (antes 580.50)', async () => {
    for (const body of [{}, [], { data: [] }, { price: 'no-es-un-numero' }, { price: '0' }, { price: '-3' }]) {
      stubFetch(() => json(body));
      configure();
      const err = await failure(WebullSandboxService.getInstance().getSpotQuote('AAPL', 'SYNTH_WEBULL_KEY', 'SYNTH_WEBULL_SECRET'));
      expect(err.reasonCode, JSON.stringify(body)).toBe('DATA_INCOMPLETE');
    }
  });

  it('spot con solo precio: bid, ask y fecha permanecen ausentes (antes ±5 centavos y la hora del equipo)', async () => {
    stubFetch(() => json({ price: '224.23' }));
    configure();
    const quote = await WebullSandboxService.getInstance().getSpotQuote('AAPL', 'SYNTH_WEBULL_KEY', 'SYNTH_WEBULL_SECRET');
    expect(quote.spotPriceCents).toBe(22423);
    expect(quote.bidCents).toBeNull();
    expect(quote.askCents).toBeNull();
    expect(quote.timestamp).toBeNull();
  });

  it('spot con bid y ask publicados: se conservan; uno solo o incoherente queda ausente', async () => {
    configure();
    stubFetch(() => json({ price: '224.23', bid: '224.20', ask: '224.26' }));
    expect(await WebullSandboxService.getInstance().getSpotQuote('AAPL', 'SYNTH_WEBULL_KEY', 'SYNTH_WEBULL_SECRET')).toMatchObject({ bidCents: 22420, askCents: 22426 });
    stubFetch(() => json({ price: '224.23', bid: '224.20' }));
    expect(await WebullSandboxService.getInstance().getSpotQuote('AAPL', 'SYNTH_WEBULL_KEY', 'SYNTH_WEBULL_SECRET')).toMatchObject({ bidCents: null, askCents: null });
    stubFetch(() => json({ price: '224.23', bid: '230', ask: '224' }));
    expect(await WebullSandboxService.getInstance().getSpotQuote('AAPL', 'SYNTH_WEBULL_KEY', 'SYNTH_WEBULL_SECRET')).toMatchObject({ bidCents: null, askCents: null });
  });

  it('el mensaje de error no incluye el cuerpo de la respuesta ni las credenciales', async () => {
    stubFetch(() => new Response('detalle interno con SYNTH_WEBULL_SECRET y https://secret.internal/x', { status: 500 }));
    configure();
    const errors = [
      await failure(WebullSandboxService.getInstance().getOptionChain('AAPL', 'SYNTH_WEBULL_KEY', 'SYNTH_WEBULL_SECRET')),
      await failure(WebullSandboxService.getInstance().getSpotQuote('AAPL', 'SYNTH_WEBULL_KEY', 'SYNTH_WEBULL_SECRET')),
    ];
    const text = JSON.stringify(errors.map((e) => e.message));
    for (const secret of ['SYNTH_WEBULL_SECRET', 'SYNTH_WEBULL_KEY', 'secret.internal', 'detalle interno']) expect(text).not.toContain(secret);
  });
});

describe('MDS-04 — OPTION_CHAIN = ALPACA, OPTION_CHAIN = WEBULL y sin preferencia (dobles; la activación real es una puerta operativa)', () => {
  const caps = (active: string) => [{
    capability: 'OPTION_CHAIN', categoryName: '', activeProviderCode: active, activeProviderName: active,
    supportedProviders: [{ code: 'ALPACA', displayName: 'Alpaca' }, { code: 'WEBULL', displayName: 'Webull' }],
  }];
  const chain = async (active: string, respond: Handler) => {
    const calls = stubFetch(respond);
    const svc = service();
    vi.spyOn(svc, 'getMarketCapabilities').mockResolvedValue(caps(active) as never);
    const app = express();
    app.use('/market', createMarketRouter(new CspMarketController(svc, 'production')));
    const res = await request(app).get(`/market/chain/AAPL?live=true&expirationFrom=${RANGE.from}&expirationTo=${RANGE.to}`);
    return { res, calls };
  };
  const alpacaPayload = { snapshots: {
    AAPL261218C00100000: { latestQuote: { bp: 2, ap: 2.2, t: '2026-11-13T19:59:00Z' }, impliedVolatility: 0.3, greeks: { delta: 0.3 } },
    AAPL261218P00100000: { latestQuote: { bp: 2, ap: 2.2, t: '2026-11-13T19:59:00Z' }, impliedVolatility: 0.3, greeks: { delta: -0.3 } },
  } };

  it('OPTION_CHAIN = ALPACA: usa Alpaca Market Data y la respuesta identifica ALPACA', async () => {
    const { res, calls } = await chain('ALPACA', () => json(alpacaPayload));
    expect(res.status).toBe(200);
    expect(res.body.provider).toBe('ALPACA');
    expect(calls.length).toBeGreaterThan(0);
    expect(calls.every((u) => new URL(u).host === 'data.alpaca.markets')).toBe(true);
  });

  it('OPTION_CHAIN = WEBULL: usa Webull y la respuesta identifica WEBULL; nada se pide a Alpaca ni a Yahoo', async () => {
    const { res, calls } = await chain('WEBULL', () => json([contract('2026-12-18', 100, 'CALL'), contract('2026-12-18', 100, 'PUT')]));
    expect(res.status).toBe(200);
    expect(res.body.provider).toBe('WEBULL');
    expect(res.body.coverage.status).toBe('UNKNOWN');
    expect(calls).toHaveLength(1);
    expect(onlyWebull(calls)).toBe(true);
  });

  it('OPTION_CHAIN = WEBULL con contratos faltantes en snapshots: rechaza con DATA_INCOMPLETE por cobertura incompleta', async () => {
    // 1er fetch: lista de contratos devuelve 2 símbolos sin cotizaciones (requiere snapshots)
    // 2do fetch: snapshots solo devuelve 1 símbolo (falta el PUT)
    const symCall = 'AAPL261218C00100000';
    const symPut = 'AAPL261218P00100000';
    const { res } = await chain('WEBULL', (url) => {
      if (url.includes('/contracts/list')) {
        return json([
          { symbol: symCall, strike_price: 100, expiration_date: '2026-12-18', option_type: 'CALL' },
          { symbol: symPut, strike_price: 100, expiration_date: '2026-12-18', option_type: 'PUT' },
        ]);
      }
      if (url.includes('/snapshots/list')) {
        return json([{ symbol: symCall, bid: 1.4, ask: 1.5 }]); // Incompleto: falta PUT
      }
      return json([]);
    });
    expect(res.status).toBe(500);
    expect(res.body.error).toMatchObject({ reasonCode: 'DATA_INCOMPLETE', provider: 'WEBULL' });
  });

  it('OPTION_CHAIN = WEBULL con rechazo: indisponibilidad explícita con motivo; no se sustituye por Alpaca', async () => {
    const { res, calls } = await chain('WEBULL', () => json({}, 401));
    expect(res.status).toBe(500);
    expect(res.body.error).toMatchObject({ reasonCode: 'PROVIDER_REJECTED', provider: 'WEBULL' });
    expect(onlyWebull(calls)).toBe(true);
  });

  it('sin preferencia de OPTION_CHAIN: PROVIDER_NOT_CONFIGURED y ninguna solicitud; no se asume ALPACA ni WEBULL', async () => {
    const { res, calls } = await chain('', () => json(alpacaPayload));
    expect(res.status).toBe(503);
    expect(res.body.error).toMatchObject({ reasonCode: 'PROVIDER_NOT_CONFIGURED', provider: null });
    expect(calls).toHaveLength(0);
  });
});
