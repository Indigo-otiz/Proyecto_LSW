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
import { BacktestController } from '../../projects/rest-api/options_api/src/controllers/backtestController.js';
import { BacktestService, type BacktestServiceOptions } from '../../projects/rest-api/options_api/src/services/backtest/backtestService.js';
import type { SafeLogger } from '../../projects/rest-api/options_api/src/config/logger.js';
import { requiredWarmupSessions, runAutomaticBacktest } from '../../projects/packages/quant-core/src/backtesting/automatic.js';
import { simulateHistoricalPosition } from '../../projects/packages/quant-core/src/backtesting/position.js';
import { BacktestRequestSchema } from '../../projects/packages/contracts/src/v2/backtest.js';
import { contract, makeDataset } from './fixtures.js';
import { alpacaProviders, fakeAlpaca } from './fakeAlpaca.js';

// Regresiones de la revisión independiente del PR #158 (MINOR-1 a MINOR-4 y NIT).

const NOW = new Date('2026-11-23T22:00:00Z');
const noFilter = { enabled: false, cores: ['TECNICO'], weights: {}, thresholdPct: 60 } as const;
const auto = { symbol: 'AAPL', strategy: 'CASH_SECURED_PUT', start: '2025-02-10', end: '2025-05-30', premiumPolicy: 'REAL_ONLY', confluence: noFilter, deltaMin: -0.9, deltaMax: -0.05 } as const;
const single = { symbol: 'AAPL', strategy: 'CASH_SECURED_PUT', entryDate: '2026-07-01', expiration: '2026-08-20', strike: 205 } as const;
const twoTrades = () => makeDataset({
  from: '2024-01-01', to: '2026-01-30', base: 230,
  closes: { '2025-02-10': 230, '2025-03-21': 225, '2025-04-01': 230, '2025-05-16': 210 },
  contracts: [contract('PUT', 220, '2025-03-21', { '2025-02-10': 3.5 }), contract('PUT', 220, '2025-05-16', { '2025-04-01': 3.5 })],
});
const singleDataset = () => makeDataset({ from: '2026-03-02', to: '2026-11-20', contracts: [contract('PUT', 205, '2026-08-20', { '2026-07-01': 3.2 })] });

function build(dataset = twoTrades(), extra: Partial<BacktestServiceOptions> = {}, failOn?: (url: URL) => number | undefined) {
  const fake = fakeAlpaca({ dataset, ...(failOn ? { failOn } : {}) });
  const svc = new BacktestService({ providers: alpacaProviders(), fetcher: fake.fetcher, now: () => NOW, stockFeed: 'iex', ...extra });
  return { fake, svc };
}

function app(controller: BacktestController) {
  const repo = new InMemoryF2ARepository();
  const v2Router = createV2Router({
    orderIntentController: new OrderIntentController(new OrderIntentService(repo, repo, repo)),
    cashController: new CashController(new CashService(repo, repo)),
    backtestController: controller,
  });
  return createApp(parseConfiguration({}), { healthService: createHealthService(), v2Router, logger: { log: () => {} } });
}

describe('MINOR-1: el modo automático no deja sin servicio a la API', () => {
  it('BKT-31 cede el control al bucle de eventos durante el cálculo', async () => {
    const yieldToEventLoop = vi.fn(async () => {});
    const { svc } = build(twoTrades(), { yieldToEventLoop });
    const result = await svc.auto(auto, 'POSTGRES_SUPABASE');
    expect(result).toMatchObject({ status: 'OK', summary: { trades: 2 } });
    expect(yieldToEventLoop).toHaveBeenCalled();
  });

  it('BKT-31-A una segunda ejecución simultánea responde 429 con Retry-After y la siguiente vuelve a funcionar', async () => {
    let release: () => void = () => {};
    const gate = new Promise<void>((r) => { release = r; });
    let reached: () => void = () => {};
    const atGate = new Promise<void>((r) => { reached = r; });
    let first = true;
    const { svc } = build(twoTrades(), {
      yieldToEventLoop: async () => {
        if (!first) return;
        first = false;
        reached();
        await gate;
      },
    });
    const server = app(new BacktestController(svc));
    const running = request(server).post('/api/v2/backtests/auto').send(auto).then((r) => r);
    await atGate;
    const busy = await request(server).post('/api/v2/backtests/auto').send(auto);
    expect(busy.status).toBe(429);
    expect(busy.headers['retry-after']).toBe('10');
    expect(busy.body).toMatchObject({ status: 'ERROR', error: 'BUSY' });
    release();
    expect((await running).status).toBe(200);
    expect((await request(server).post('/api/v2/backtests/auto').send(auto)).status).toBe(200);
  });

  it('BKT-31-B una ejecución que supera el plazo total responde LIMIT_EXCEEDED y libera el turno', async () => {
    let t = NOW.getTime();
    const { svc } = build(twoTrades(), { now: () => new Date((t += 1_000)), maxAutoRunMs: 5_000 });
    const result = await svc.auto(auto, 'POSTGRES_SUPABASE');
    expect(result).toMatchObject({ status: 'UNAVAILABLE', reasonCode: 'LIMIT_EXCEEDED', details: { maxRunMs: 5_000 } });
    const relaxed = build(twoTrades()).svc;
    expect((await relaxed.auto(auto, 'POSTGRES_SUPABASE')).status).toBe('OK');
    await expect(svc.auto(auto, 'POSTGRES_SUPABASE')).resolves.toMatchObject({ status: 'UNAVAILABLE' });
  });

  it('el motor invoca el gancho cada N sesiones y no cambia el resultado', async () => {
    const yieldControl = vi.fn(async () => {});
    const plain = await runAutomaticBacktest({ ...auto, premiumPolicy: 'ESTIMATED_ONLY' }, twoTrades());
    const every1 = vi.fn(async () => {});
    const hooked = await runAutomaticBacktest({ ...auto, premiumPolicy: 'ESTIMATED_ONLY' }, twoTrades(), { yieldControl, yieldEverySessions: 5 });
    await runAutomaticBacktest({ ...auto, premiumPolicy: 'ESTIMATED_ONLY' }, twoTrades(), { yieldControl: every1, yieldEverySessions: 1 });
    expect(hooked).toEqual(plain);
    // Una llamada por cada 5 sesiones evaluadas (las sesiones con una operación abierta se saltan).
    expect(yieldControl.mock.calls.length).toBe(Math.floor(every1.mock.calls.length / 5));
    expect(every1.mock.calls.length).toBeGreaterThan(5);
  });
});

describe('MINOR-2: el listado del universo automático acota los strikes', () => {
  it('BKT-31 pide el rango de la banda según los cierres de la ventana y obtiene las mismas operaciones', async () => {
    const { svc, fake } = build();
    const result = await svc.auto(auto, 'POSTGRES_SUPABASE');
    expect(result).toMatchObject({ status: 'OK', summary: { trades: 2, totalPnl: -300 } });
    const listings = fake.calls.map((c) => new URL(c.url)).filter((u) => u.pathname === '/v2/options/contracts');
    expect(listings.length).toBeGreaterThan(0);
    for (const u of listings) {
      const gte = Number(u.searchParams.get('strike_price_gte'));
      const lte = Number(u.searchParams.get('strike_price_lte'));
      expect(gte).toBeGreaterThan(0);
      expect(gte).toBeLessThanOrEqual(220);
      expect(lte).toBeGreaterThanOrEqual(230);
    }
  });
});

describe('MINOR-4 y NIT del controlador', () => {
  it('BKT-31-C un x-datastore-mode inválido responde 400 en lugar de caer a PostgreSQL', async () => {
    const { svc, fake } = build(singleDataset());
    const res = await request(app(new BacktestController(svc))).post('/api/v2/backtests/run').set('x-datastore-mode', 'ORACLE').send(single);
    expect(res.status).toBe(400);
    expect(res.body.details[0].path).toBe('x-datastore-mode');
    expect(fake.calls).toHaveLength(0);
  });

  it('BKT-31-D un error interno responde 500 genérico y deja un registro seguro sin el mensaje', async () => {
    const log = vi.fn();
    const logger: SafeLogger = { log };
    const failing = { run: async () => { throw new Error('detalle-con-secreto test-secret'); } } as unknown as BacktestService;
    const res = await request(app(new BacktestController(failing, logger))).post('/api/v2/backtests/run').send(single);
    expect(res.status).toBe(500);
    expect(JSON.stringify(res.body)).not.toContain('test-secret');
    expect(log).toHaveBeenCalledWith({ level: 'error', action: 'REQUEST_ERROR', code: 'INTERNAL_ERROR' });
    expect(JSON.stringify(log.mock.calls)).not.toContain('test-secret');
  });

  it.each([401, 429, 500])('las claves nunca aparecen en la respuesta UNAVAILABLE ante un %i del proveedor', async (status) => {
    const { svc } = build(singleDataset(), {}, () => status);
    const res = await request(app(new BacktestController(svc))).post('/api/v2/backtests/run').send(single);
    expect(res.body.status).toBe('UNAVAILABLE');
    const body = JSON.stringify(res.body) + JSON.stringify(res.headers);
    expect(body).not.toContain('test-key');
    expect(body).not.toContain('test-secret');
  });

  it('el símbolo solo admite letras, dígitos, punto y guion', async () => {
    for (const symbol of ['..', 'A/B', '1ABC', 'AAPL?x=1']) {
      expect(BacktestRequestSchema.safeParse({ ...single, symbol }).success).toBe(false);
    }
    for (const symbol of ['aapl', 'BRK.B', 'BF-B']) expect(BacktestRequestSchema.safeParse({ ...single, symbol }).success).toBe(true);
    const { svc, fake } = build(singleDataset());
    const res = await request(app(new BacktestController(svc))).post('/api/v2/backtests/run').send({ ...single, symbol: '..' });
    expect(res.status).toBe(400);
    expect(fake.calls).toHaveLength(0);
  });
});

describe('NIT del motor', () => {
  it('requiredWarmupSessions es la única fuente del calentamiento (motor y servicio)', () => {
    const base = requiredWarmupSessions(auto);
    expect(base).toBeGreaterThan(1);
    expect(requiredWarmupSessions({ ...auto, confluence: { enabled: true, cores: ['INDICADORES'], weights: {}, thresholdPct: 60 } })).toBeGreaterThanOrEqual(200);
    expect(requiredWarmupSessions({ ...auto, confluence: { ...noFilter, enabled: false, cores: ['INDICADORES'] } })).toBe(base);
  });

  it('BKT-30-A un cierre anticipado sin sesión entre la entrada y esa fecha no se mueve después de la fecha pedida', () => {
    const dataset = makeDataset({ from: '2026-01-02', to: '2026-09-30' });
    // Entrada el sábado 2026-07-04 (primera sesión: lunes 07-06); cierre pedido el domingo 07-05.
    const result = simulateHistoricalPosition({ symbol: 'AAPL', strategy: 'CASH_SECURED_PUT', entryDate: '2026-07-04', expiration: '2026-08-21', strike: 205, exitDate: '2026-07-05', premiumPolicy: 'ESTIMATED_ONLY' }, dataset);
    expect(result).toMatchObject({ status: 'UNAVAILABLE', reasonCode: 'DATA_INCOMPLETE', details: { exitDate: '2026-07-05' } });
  });
});
