import { describe, expect, it, vi } from 'vitest';
import request from 'supertest';
import { createApp } from '../../projects/rest-api/options_api/src/app.js';
import { parseConfiguration } from '../../projects/rest-api/options_api/src/config/configuration.js';
import { createHealthService } from '../../projects/rest-api/options_api/src/services/healthService.js';
import { InMemoryF2ARepository } from '../../projects/rest-api/options_api/src/repositories/f2a/inMemoryF2aRepository.js';
import { OrderIntentService } from '../../projects/rest-api/options_api/src/services/f2a/orderIntentService.js';
import { OrderIntentController } from '../../projects/rest-api/options_api/src/controllers/f2a/orderIntentController.js';
import { CashService } from '../../projects/rest-api/options_api/src/services/f2a/cashService.js';
import { CashController } from '../../projects/rest-api/options_api/src/controllers/f2a/cashController.js';
import { createV2Router } from '../../projects/rest-api/options_api/src/routes/v2/index.js';
import { createIsolatedLegacyBlock } from '../../projects/rest-api/options_api/src/services/f2a/isolated/isolatedOrdersRoot.js';
import { BacktestController } from '../../projects/rest-api/options_api/src/controllers/backtestController.js';
import { BacktestService, lastClosedSessionDate } from '../../projects/rest-api/options_api/src/services/backtest/backtestService.js';
import type { HistoricalDataset } from '../../projects/packages/quant-core/src/backtesting/market.js';
import { contract, makeDataset, weekdays } from './fixtures.js';
import { alpacaProviders, fakeAlpaca, type FakeAlpacaOptions } from './fakeAlpaca.js';

const NOW = new Date('2026-11-23T22:00:00Z');
const ENTRY = '2026-07-01';
const single = { symbol: 'AAPL', strategy: 'CASH_SECURED_PUT', entryDate: ENTRY, expiration: '2026-08-20', strike: 205 } as const;
const singleDataset = () => makeDataset({ from: '2026-03-02', to: '2026-11-20', closes: { '2026-08-20': 224.23 }, contracts: [contract('PUT', 205, '2026-08-20', { [ENTRY]: 3.2 }), contract('PUT', 200, '2026-08-20', { [ENTRY]: 1.6 })] });

function service(options: Omit<FakeAlpacaOptions, 'dataset'> & { dataset: HistoricalDataset; providers?: ReturnType<typeof alpacaProviders> }) {
  const fake = fakeAlpaca(options);
  return { fake, svc: new BacktestService({ providers: options.providers ?? alpacaProviders(), fetcher: fake.fetcher, now: () => NOW, stockFeed: 'iex' }) };
}

function app(svc: BacktestService, extra: Record<string, unknown> = {}, repo = new InMemoryF2ARepository()) {
  const v2Router = createV2Router({
    orderIntentController: new OrderIntentController(new OrderIntentService(repo, repo, repo)),
    cashController: new CashController(new CashService(repo, repo)),
    backtestController: new BacktestController(svc),
    ...extra,
  });
  return createApp(parseConfiguration({}), { healthService: createHealthService(), v2Router, logger: { log: () => {} } });
}

describe('Servicio y endpoints de simulación histórica', () => {
  it('BKT-16-A /run devuelve 200 con resumen, serie, velas, marcadores, proveedor y feed', async () => {
    const { svc } = service({ dataset: singleDataset() });
    const res = await request(app(svc)).post('/api/v2/backtests/run').send(single);
    expect(res.status).toBe(200);
    expect(res.body).toMatchObject({ status: 'OK', provider: 'ALPACA', stockFeed: 'iex', summary: { exitReason: 'EXPIRED', premiumSource: 'REAL' } });
    expect(res.body.summary.totalPnl).toBeCloseTo(320, 9);
    expect(res.body.daily.length).toBeGreaterThan(30);
    expect(res.body.candles.length).toBeGreaterThan(res.body.daily.length);
    expect(res.body.limitations.length).toBeGreaterThan(0);
  });

  it('BKT-16-B solo hace lecturas a hosts de datos y al listado de contratos; no escribe ni llama a trading', async () => {
    const { svc, fake } = service({ dataset: singleDataset() });
    await svc.run(single, 'POSTGRES_SUPABASE');
    await svc.contracts({ symbol: 'AAPL', strategy: 'CASH_SECURED_PUT', entryDate: ENTRY }, 'MONGODB');
    expect(fake.calls.length).toBeGreaterThan(0);
    for (const call of fake.calls) {
      const url = new URL(call.url);
      expect(call.method).toBe('GET');
      expect(url.host === 'data.alpaca.markets' || (url.host === 'paper-api.alpaca.markets' && url.pathname === '/v2/options/contracts')).toBe(true);
    }
  });

  it('BKT-16-B ninguna ruta de simulación escribe en el repositorio ni llama a trading', async () => {
    const repo = new InMemoryF2ARepository();
    const writes: string[] = [];
    let proto: object | null = repo;
    const seen = new Set<string>();
    while (proto && proto !== Object.prototype) {
      for (const name of Object.getOwnPropertyNames(proto)) {
        if (seen.has(name) || name === 'constructor' || typeof (repo as never)[name] !== 'function') continue;
        seen.add(name);
        if (/^(save|insert|update|create|append|delete|remove|upsert|reserve|release|apply|record|set|put|add|mark|register|write)/i.test(name)) {
          vi.spyOn(repo as never, name as never).mockImplementation((() => { writes.push(name); throw new Error(`escritura inesperada: ${name}`); }) as never);
        }
      }
      proto = Object.getPrototypeOf(proto);
    }
    expect(seen.size).toBeGreaterThan(5);
    const { svc, fake } = service({ dataset: singleDataset() });
    const server = app(svc, {}, repo);
    expect((await request(server).post('/api/v2/backtests/run').send(single)).status).toBe(200);
    expect((await request(server).get('/api/v2/backtests/contracts').query({ symbol: 'AAPL', strategy: 'CASH_SECURED_PUT', entryDate: ENTRY })).status).toBe(200);
    expect((await request(server).post('/api/v2/backtests/auto').send({ symbol: 'AAPL', strategy: 'CASH_SECURED_PUT', start: '2026-07-01', end: '2026-10-30', premiumPolicy: 'ESTIMATED_ONLY', confluence: { enabled: false, cores: ['TECNICO'], weights: {}, thresholdPct: 60 } })).status).toBe(200);
    expect(writes).toEqual([]);
    expect(fake.calls.every((c) => c.method === 'GET' && !/\/(orders|positions|account)/.test(new URL(c.url).pathname))).toBe(true);
  });

  it('BKT-05-A /contracts lista contratos del día de entrada por el servicio', async () => {
    const { svc } = service({ dataset: singleDataset() });
    const res = await request(app(svc)).get('/api/v2/backtests/contracts').query({ symbol: 'AAPL', strategy: 'CASH_SECURED_PUT', entryDate: ENTRY });
    expect(res.status).toBe(200);
    expect(res.body.hasOptionHistory).toBe(true);
    expect(res.body.expirations[0].strikes.map((s: { strike: number }) => s.strike)).toEqual([200, 205]);
  });

  it('BKT-02-B los campos del presente del listado no alteran el resultado', async () => {
    const a = await service({ dataset: singleDataset() }).svc.run(single, 'POSTGRES_SUPABASE');
    const b = await service({ dataset: singleDataset(), currentFields: { open_interest: '1', close_price: '99', close_price_date: '2026-11-20', open_interest_date: '2026-11-20' } }).svc.run(single, 'POSTGRES_SUPABASE');
    expect(b).toEqual(a);
  });

  it('BKT-02-A el futuro alterado en el proveedor no cambia la prima ni los valores hasta D', async () => {
    const D = '2026-07-15';
    const base = singleDataset();
    const altered: HistoricalDataset = {
      ...base,
      underlying: base.underlying.map((b) => (b.date > D ? { ...b, close: b.close * 0.85, low: b.low * 0.85, open: b.open * 0.85, high: b.high * 0.85 } : b)),
      optionBars: Object.fromEntries(Object.entries(base.optionBars).map(([s, list]) => [s, [...list, { date: '2026-08-03', close: 9 }]])),
    };
    const a = await service({ dataset: base }).svc.run(single, 'POSTGRES_SUPABASE');
    const b = await service({ dataset: altered }).svc.run(single, 'POSTGRES_SUPABASE');
    if (a.status !== 'OK' || b.status !== 'OK') throw new Error('Se esperaba OK');
    expect(b.daily.filter((r) => r.date <= D)).toEqual(a.daily.filter((r) => r.date <= D));
    expect(b.summary.premiumPerShare).toBe(a.summary.premiumPerShare);
  });

  it('BKT-01-C y BKT-19-B rechazan periodos no concluidos con 400', async () => {
    const { svc } = service({ dataset: singleDataset() });
    expect(lastClosedSessionDate(NOW)).toBe('2026-11-23');
    expect(lastClosedSessionDate(new Date('2026-11-23T15:00:00Z'))).toBe('2026-11-22');
    const res = await request(app(svc)).post('/api/v2/backtests/run').send({ ...single, entryDate: '2026-11-10', expiration: '2026-12-18' });
    expect(res.status).toBe(400);
    expect(res.body.details[0].path).toBe('expiration');
    const auto = await request(app(svc)).post('/api/v2/backtests/auto').send({ symbol: 'AAPL', strategy: 'CASH_SECURED_PUT', start: '2026-06-01', end: '2026-12-31' });
    expect(auto.status).toBe(400);
    expect(auto.body.details[0].path).toBe('end');
    const invalid = await request(app(svc)).post('/api/v2/backtests/run').send({ ...single, contracts: 0 });
    expect(invalid.status).toBe(400);
  });

  it('BKT-17-A sin proveedor de BARS responde 503 PROVIDER_NOT_CONFIGURED', async () => {
    const { svc, fake } = service({ dataset: singleDataset(), providers: alpacaProviders({ BARS: { ok: false, reason: 'NOT_CONFIGURED' } }) });
    const res = await request(app(svc)).post('/api/v2/backtests/run').send(single);
    expect(res.status).toBe(503);
    expect(res.body).toMatchObject({ status: 'UNAVAILABLE', reasonCode: 'PROVIDER_NOT_CONFIGURED' });
    expect(fake.calls).toEqual([]);
  });

  it('BKT-17 proveedor no compatible y credenciales ausentes', async () => {
    const tradier = service({ dataset: singleDataset(), providers: alpacaProviders({ OPTION_VOLUME_HISTORY: { ok: true, providerCode: 'TRADIER', credentials: { apiKey: 'k', secretKey: 's' } } }) });
    expect(await tradier.svc.run(single, 'POSTGRES_SUPABASE')).toMatchObject({ reasonCode: 'PROVIDER_NOT_SUPPORTED' });
    const noKeys = service({ dataset: singleDataset(), providers: alpacaProviders({ OPTION_CHAIN: { ok: true, providerCode: 'ALPACA', credentials: {} } }) });
    expect(await noKeys.svc.run(single, 'POSTGRES_SUPABASE')).toMatchObject({ reasonCode: 'CREDENTIALS_MISSING' });
    const estimatedOnly = service({ dataset: singleDataset(), providers: alpacaProviders({ OPTION_CHAIN: { ok: false, reason: 'NOT_CONFIGURED' } }) });
    expect((await estimatedOnly.svc.run({ ...single, premiumPolicy: 'ESTIMATED_ONLY', expiration: '2026-08-21' }, 'POSTGRES_SUPABASE')).status).toBe('OK');
  });

  it('BKT-17-B un 429 en las velas de opciones responde RATE_LIMITED con retryAt y no estima', async () => {
    const { svc } = service({ dataset: singleDataset(), failOn: (url) => (url.pathname === '/v1beta1/options/bars' ? 429 : undefined) });
    const res = await request(app(svc)).post('/api/v2/backtests/run').send(single);
    expect(res.status).toBe(503);
    expect(res.body.reasonCode).toBe('RATE_LIMITED');
    expect(typeof res.body.details.retryAt).toBe('string');
  });

  it('BKT-15-B un split en el periodo responde CORPORATE_ACTION_IN_WINDOW con su fecha', async () => {
    const { svc } = service({ dataset: singleDataset(), splits: [{ type: 'forward_split', exDate: '2026-07-20', oldRate: 1, newRate: 10 }] });
    const res = await request(app(svc)).post('/api/v2/backtests/run').send(single);
    expect(res.status).toBe(422);
    expect(res.body).toMatchObject({ reasonCode: 'CORPORATE_ACTION_IN_WINDOW', details: { splits: [{ exDate: '2026-07-20' }] } });
  });

  it('BKT-29-A, BKT-29-B, BKT-28-D y BKT-27-F a través del servicio', async () => {
    const noHistory = makeDataset({ from: '2026-03-02', to: '2026-11-20', closes: { [ENTRY]: 212.4 } });
    const { svc } = service({ dataset: noHistory });
    expect(await svc.run({ ...single, premiumPolicy: 'REAL_ONLY' }, 'POSTGRES_SUPABASE')).toMatchObject({ reasonCode: 'NO_OPTION_HISTORY' });
    expect(await svc.contracts({ symbol: 'AAPL', strategy: 'CASH_SECURED_PUT', entryDate: ENTRY, premiumPolicy: 'REAL_ONLY' }, 'POSTGRES_SUPABASE')).toMatchObject({ reasonCode: 'NO_OPTION_HISTORY' });
    const list = await svc.contracts({ symbol: 'AAPL', strategy: 'CASH_SECURED_PUT', entryDate: ENTRY }, 'POSTGRES_SUPABASE');
    expect(list).toMatchObject({ status: 'OK', hasOptionHistory: false });
    expect(await svc.run({ ...single, expiration: '2026-08-21', strike: 206.3 }, 'POSTGRES_SUPABASE')).toMatchObject({ reasonCode: 'CONTRACT_NOT_AVAILABLE' });
    expect(await svc.run({ ...single, premiumPolicy: 'ESTIMATED_ONLY', expiration: '2026-08-21', strike: 206.3 }, 'POSTGRES_SUPABASE')).toMatchObject({ reasonCode: 'CONTRACT_NOT_AVAILABLE' });
    const okRun = await svc.run({ ...single, expiration: '2026-08-21' }, 'POSTGRES_SUPABASE');
    expect(okRun).toMatchObject({ status: 'OK', contract: { syntheticContract: true }, diagnostics: { daysWithoutOptionHistory: 0 } });
  });

  it('la compuerta de transmisión y el bloqueo heredado no interceptan /backtests', async () => {
    const { svc } = service({ dataset: singleDataset() });
    const server = app(svc, { transmissionGate: () => false, isolatedOrders: { router: (await import('express')).Router(), legacyBlock: createIsolatedLegacyBlock() } });
    expect((await request(server).post('/api/v2/backtests/run').send(single)).status).toBe(200);
    expect((await request(server).get('/api/v2/backtests/contracts').query({ symbol: 'AAPL', strategy: 'CASH_SECURED_PUT', entryDate: ENTRY })).status).toBe(200);
  });
});

describe('Servicio del modo automático', () => {
  const FROM = '2024-01-01';
  const TO = '2026-01-30';
  const noFilter = { enabled: false, cores: ['TECNICO'], weights: {}, thresholdPct: 60 } as const;
  const auto = { symbol: 'AAPL', strategy: 'CASH_SECURED_PUT', start: '2025-02-10', end: '2025-05-30', premiumPolicy: 'REAL_ONLY', confluence: noFilter, deltaMin: -0.9, deltaMax: -0.05 } as const;
  const twoTrades = () => makeDataset({
    from: FROM, to: TO, base: 230,
    closes: { '2025-02-10': 230, '2025-03-21': 225, '2025-04-01': 230, '2025-05-16': 210 },
    contracts: [contract('PUT', 220, '2025-03-21', { '2025-02-10': 3.5 }), contract('PUT', 220, '2025-05-16', { '2025-04-01': 3.5 })],
  });

  it('BKT-24-A de extremo a extremo por /auto', async () => {
    const { svc } = service({ dataset: twoTrades() });
    const res = await request(app(svc)).post('/api/v2/backtests/auto').send(auto);
    expect(res.status).toBe(200);
    expect(res.body.summary).toMatchObject({ trades: 2, wins: 1, losses: 1, totalPnl: -300 });
  });

  it('BKT-20-B el futuro alterado en el proveedor no cambia operaciones cerradas hasta D', async () => {
    const D = '2025-03-31';
    const base = twoTrades();
    const altered = { ...base, underlying: base.underlying.map((b) => (b.date > D ? { ...b, close: b.close * 1.3, high: b.high * 1.3, open: b.open * 1.3, low: b.low * 1.3 } : b)) };
    const a = await service({ dataset: base }).svc.auto(auto, 'POSTGRES_SUPABASE');
    const b = await service({ dataset: altered }).svc.auto(auto, 'POSTGRES_SUPABASE');
    if (a.status !== 'OK' || b.status !== 'OK') throw new Error('Se esperaba OK');
    expect(b.trades.filter((t) => t.exitSession <= D)).toEqual(a.trades.filter((t) => t.exitSession <= D));
  });

  it('BKT-27-E un contrato en banda descargado por el futuro no cuenta para la historia de D', async () => {
    const window = { ...auto, start: '2025-01-02', end: '2025-06-30' };
    const without = makeDataset({ from: FROM, to: TO, base: 230 });
    const withLate = makeDataset({ from: FROM, to: TO, base: 230, contracts: [contract('PUT', 220, '2025-04-17', { '2025-01-06': 2, '2025-01-07': 2, '2025-01-08': 2 })] });
    const a = await service({ dataset: without }).svc.auto(window, 'POSTGRES_SUPABASE');
    const b = await service({ dataset: withLate }).svc.auto(window, 'POSTGRES_SUPABASE');
    expect(a).toMatchObject({ status: 'UNAVAILABLE', reasonCode: 'NO_OPTION_HISTORY' });
    expect(b).toMatchObject({ status: 'UNAVAILABLE', reasonCode: 'NO_OPTION_HISTORY' });
  });

  it('BKT-25-C descarga el calentamiento paginado y BKT-25-A informa historia insuficiente', async () => {
    const withCores = { ...auto, premiumPolicy: 'ESTIMATED_ONLY', start: '2025-03-03', end: '2025-04-30', confluence: { enabled: true, cores: ['INDICADORES'], weights: { INDICADORES: 1 }, thresholdPct: 0 } } as const;
    const paged = service({ dataset: makeDataset({ from: FROM, to: TO }), stockPageSize: 50 });
    const ok = await paged.svc.auto(withCores, 'POSTGRES_SUPABASE');
    expect(ok.status).toBe('OK');
    expect(paged.fake.calls.filter((c) => c.url.includes('/v2/stocks/')).length).toBeGreaterThan(5);
    const short = service({ dataset: makeDataset({ from: '2024-09-16', to: TO }) });
    expect(await short.svc.auto(withCores, 'POSTGRES_SUPABASE')).toMatchObject({ status: 'UNAVAILABLE', reasonCode: 'DATA_INCOMPLETE' });
  });

  it('BKT-25-B el límite de contratos responde LIMIT_EXCEEDED', async () => {
    const { svc } = service({ dataset: twoTrades() });
    expect(await svc.auto({ ...auto, maxContractsPerRun: 1 }, 'POSTGRES_SUPABASE')).toMatchObject({ status: 'UNAVAILABLE', reasonCode: 'LIMIT_EXCEEDED' });
  });

  it('BKT-15-A y BKT-15-B en el modo automático', async () => {
    const gap = service({ dataset: makeDataset({ from: FROM, to: TO, base: 230, skip: ['2025-04-14', '2025-04-15', '2025-04-16', '2025-04-17', '2025-04-18', '2025-04-21', '2025-04-22'] }) });
    expect(await gap.svc.auto({ ...auto, premiumPolicy: 'ESTIMATED_ONLY' }, 'POSTGRES_SUPABASE')).toMatchObject({ reasonCode: 'DATA_INCOMPLETE' });
    const split = service({ dataset: twoTrades(), splits: [{ type: 'reverse_split', exDate: '2025-03-10', oldRate: 4, newRate: 1 }] });
    expect(await split.svc.auto(auto, 'POSTGRES_SUPABASE')).toMatchObject({ reasonCode: 'CORPORATE_ACTION_IN_WINDOW' });
  });
});

describe('Correcciones del verify en el servicio (W1, W2, W3)', () => {
  const FROM = '2024-01-01';
  const TO = '2026-01-30';
  const noFilter = { enabled: false, cores: ['TECNICO'], weights: {}, thresholdPct: 60 } as const;

  it('W1 rechaza un cierre anticipado concluido si el vencimiento aún no concluyó', async () => {
    const { svc } = service({ dataset: singleDataset() });
    const res = await request(app(svc)).post('/api/v2/backtests/run').send({ ...single, entryDate: '2026-10-01', expiration: '2026-12-18', exitDate: '2026-11-18' });
    expect(res.status).toBe(400);
    expect(res.body.details[0].path).toBe('expiration');
  });

  it('W2 un hueco en el periodo precede al split (BKT-29)', async () => {
    const gapped = makeDataset({ from: '2026-03-02', to: '2026-11-20', skip: weekdays('2026-07-20', '2026-07-28'), contracts: [contract('PUT', 205, '2026-08-20', { [ENTRY]: 3.2 })] });
    const { svc } = service({ dataset: gapped, splits: [{ type: 'forward_split', exDate: '2026-08-03', oldRate: 1, newRate: 4 }] });
    expect(await svc.run(single, 'POSTGRES_SUPABASE')).toMatchObject({ reasonCode: 'DATA_INCOMPLETE' });
  });

  it('BKT-29-C split y REAL_ONLY sin historia responde CORPORATE_ACTION_IN_WINDOW', async () => {
    const { svc } = service({ dataset: makeDataset({ from: FROM, to: TO, base: 230 }), splits: [{ type: 'forward_split', exDate: '2025-03-10', oldRate: 1, newRate: 2 }] });
    expect(await svc.auto({ symbol: 'AAPL', strategy: 'CASH_SECURED_PUT', start: '2025-02-03', end: '2025-06-30', premiumPolicy: 'REAL_ONLY', confluence: noFilter }, 'POSTGRES_SUPABASE'))
      .toMatchObject({ status: 'UNAVAILABLE', reasonCode: 'CORPORATE_ACTION_IN_WINDOW' });
  });

  it('BKT-21-C y BKT-20-B: un futuro que amplía el universo descargado no cambia entradas ni marcadores hasta D', async () => {
    const D = '2025-04-30';
    const contracts = [];
    for (const exp of ['2025-03-21', '2025-04-17', '2025-05-16', '2025-06-20', '2025-07-18']) {
      for (const strike of [200, 205, 210, 215, 220, 225, 240, 260, 280]) {
        contracts.push(contract('PUT', strike, exp, Object.fromEntries(weekdays('2025-01-02', exp).map((d) => [d, strike > 230 ? strike - 228 : 1 + (strike - 195) / 10]))));
      }
    }
    const base = makeDataset({ from: FROM, to: TO, base: 230, contracts });
    const altered: HistoricalDataset = {
      ...base,
      underlying: base.underlying.map((b) => (b.date > D ? { ...b, close: b.close * 1.3, high: b.high * 1.3, open: b.open * 1.3, low: b.low * 1.3 } : b)),
      optionBars: Object.fromEntries(Object.entries(base.optionBars).map(([s, list]) => [s, list.map((b) => (b.date > D ? { ...b, close: b.close * 3 } : b))])),
    };
    const req = { symbol: 'AAPL', strategy: 'CASH_SECURED_PUT', start: '2025-02-03', end: '2025-07-31', premiumPolicy: 'REAL_OR_ESTIMATED', confluence: noFilter, deltaMin: -0.9, deltaMax: -0.02 } as const;
    const runA = service({ dataset: base });
    const runB = service({ dataset: altered });
    const a = await runA.svc.auto(req, 'POSTGRES_SUPABASE');
    const b = await runB.svc.auto(req, 'POSTGRES_SUPABASE');
    if (a.status !== 'OK' || b.status !== 'OK') throw new Error('Se esperaba OK');
    const barSymbols = (calls: { url: string }[]) => new Set(calls.filter((c) => c.url.includes('/v1beta1/options/bars')).flatMap((c) => (new URL(c.url).searchParams.get('symbols') ?? '').split(',')));
    expect(barSymbols(runB.fake.calls).size).toBeGreaterThan(barSymbols(runA.fake.calls).size); // el futuro amplía lo descargado
    const entries = (r: typeof a) => r.trades.filter((t) => t.entryDate <= D).map(({ entryDate, expiration, strike, premiumPerShare, premiumSource, entryDelta, contractSymbol }) => ({ entryDate, expiration, strike, premiumPerShare, premiumSource, entryDelta, contractSymbol }));
    expect(entries(a).length).toBeGreaterThan(1);
    expect(entries(b)).toEqual(entries(a));
    expect(b.markers.filter((m) => m.date <= D)).toEqual(a.markers.filter((m) => m.date <= D));
  });
});
