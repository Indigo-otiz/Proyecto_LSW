import { describe, expect, it, vi } from 'vitest';
// @ts-expect-error script .mjs sin tipos
import { configureBars, exitCodeOf, planBarsProvider, runCli, WRITE_AUTH_TOKEN } from '../../scripts/configure-bars-provider.mjs';

// Procedimiento para fijar BARS = ALPACA en un almacén. Todo con dobles: ninguna conexión ni escritura real.
type Cap = { capability: string; activeProviderCode: string; supportedProviders: { code: string; displayName: string }[]; connectionConfig?: unknown };
const ALPACA = { code: 'ALPACA', displayName: 'Alpaca' }, WEBULL = { code: 'WEBULL', displayName: 'Webull' };

function store(bars: string, declares = true) {
  const caps: Cap[] = [
    { capability: 'QUOTE', activeProviderCode: 'ALPACA', supportedProviders: [ALPACA, WEBULL] },
    { capability: 'OPTION_CHAIN', activeProviderCode: 'WEBULL', supportedProviders: [WEBULL] },
    { capability: 'BARS', activeProviderCode: bars, supportedProviders: declares ? [ALPACA] : [], connectionConfig: { apiKey: 'PRIVATE_GLOBAL' } },
  ];
  const setActiveMarketProvider = vi.fn(async (capability: string, provider: string) => {
    caps.find((c) => c.capability === capability)!.activeProviderCode = provider;
    return { success: true, message: 'ok' };
  });
  return { caps, setActiveMarketProvider, getMarketCapabilities: vi.fn(async (_ds: string) => caps.map((c) => ({ ...c }))) };
}
const NOW = () => new Date('2026-11-14T12:00:00Z');

describe('configure-bars-provider: decisión', () => {
  it('distingue sin configurar, ya configurado, otro proveedor y ALPACA sin la capacidad declarada', () => {
    expect(planBarsProvider(store('').caps).decision).toBe('SET');
    expect(planBarsProvider(store('ALPACA').caps).decision).toBe('ALREADY_CONFIGURED');
    expect(planBarsProvider(store('WEBULL').caps)).toEqual({ decision: 'CONFLICT', active: 'WEBULL' });
    expect(planBarsProvider(store('', false).caps).decision).toBe('PRECONDITION_MISSING');
    expect(planBarsProvider([]).decision).toBe('PRECONDITION_MISSING');
  });
});

describe('configure-bars-provider: ejecución', () => {
  it('dry-run: informa el estado previo sin escribir y sin credenciales en la evidencia', async () => {
    const s = store('');
    const report = await configureBars(s, 'MONGODB', { now: NOW });
    expect(report).toMatchObject({ mode: 'DRY_RUN_READ_ONLY', decision: 'SET', written: false, alpacaDeclaresBars: true, datastore: 'MONGODB', capturedAt: '2026-11-14T12:00:00.000Z' });
    expect(report.before).toEqual([
      { capability: 'BARS', activeProviderCode: '' },
      { capability: 'OPTION_CHAIN', activeProviderCode: 'WEBULL' },
      { capability: 'QUOTE', activeProviderCode: 'ALPACA' },
    ]);
    expect(s.setActiveMarketProvider).not.toHaveBeenCalled();
    expect(JSON.stringify(report)).not.toContain('PRIVATE_GLOBAL');
    expect(exitCodeOf(report)).toBe(0);
  });

  it('apply: escribe solo BARS = ALPACA, comprueba el resultado y es idempotente', async () => {
    const s = store('');
    const first = await configureBars(s, 'POSTGRES_SUPABASE', { apply: true, now: NOW });
    expect(s.setActiveMarketProvider.mock.calls).toEqual([['BARS', 'ALPACA', 'POSTGRES_SUPABASE']]);
    expect(first).toMatchObject({ written: true, barsIsAlpaca: true, otherCapabilitiesUnchanged: true, verified: true });
    expect(exitCodeOf(first)).toBe(0);

    const second = await configureBars(s, 'POSTGRES_SUPABASE', { apply: true, now: NOW });
    expect(second).toMatchObject({ decision: 'ALREADY_CONFIGURED', written: false });
    expect(s.setActiveMarketProvider).toHaveBeenCalledTimes(1);
  });

  it('apply: con otro proveedor activo o sin la capacidad declarada no escribe y sale con código 3', async () => {
    for (const s of [store('WEBULL'), store('', false)]) {
      const report = await configureBars(s, 'MONGODB', { apply: true, now: NOW });
      expect(report.written).toBe(false);
      expect(s.setActiveMarketProvider).not.toHaveBeenCalled();
      expect(exitCodeOf(report)).toBe(3);
    }
  });

  it('apply: una escritura rechazada o que altera otra capacidad no se da por verificada (código 5)', async () => {
    const rejected = store('');
    rejected.setActiveMarketProvider.mockResolvedValueOnce({ success: false, message: 'no' });
    const r1 = await configureBars(rejected, 'MONGODB', { apply: true, now: NOW });
    expect(r1).toMatchObject({ written: false, verified: false });
    expect(exitCodeOf(r1)).toBe(5);

    const sideEffect = store('');
    sideEffect.setActiveMarketProvider.mockImplementationOnce(async () => {
      sideEffect.caps.forEach((c) => { c.activeProviderCode = 'ALPACA'; });
      return { success: true, message: 'ok' };
    });
    const r2 = await configureBars(sideEffect, 'MONGODB', { apply: true, now: NOW });
    expect(r2).toMatchObject({ barsIsAlpaca: true, otherCapabilitiesUnchanged: false, verified: false });
    expect(exitCodeOf(r2)).toBe(5);
  });
});

describe('configure-bars-provider: línea de comandos', () => {
  const io = () => ({ out: vi.fn(), err: vi.fn() });

  it('rechaza argumentos desconocidos o un almacén inválido sin cargar el almacén', async () => {
    const loadStore = vi.fn();
    expect(await runCli([], {}, { loadStore, ...io() })).toBe(2);
    expect(await runCli(['--datastore', 'OTRO'], {}, { loadStore, ...io() })).toBe(2);
    expect(await runCli(['--datastore', 'MONGODB', '--force'], {}, { loadStore, ...io() })).toBe(2);
    expect(loadStore).not.toHaveBeenCalled();
  });

  it('--apply sin la autorización del entorno no lee ni escribe', async () => {
    const s = store(''), loadStore = vi.fn(async () => s);
    expect(await runCli(['--datastore', 'MONGODB', '--apply'], {}, { loadStore, ...io() })).toBe(2);
    expect(await runCli(['--datastore', 'MONGODB', '--apply'], { BARS_PROVIDER_WRITE_AUTHORIZED: '1' }, { loadStore, ...io() })).toBe(2);
    expect(loadStore).not.toHaveBeenCalled();
    expect(s.setActiveMarketProvider).not.toHaveBeenCalled();
  });

  it('sin --apply nunca escribe; con --apply y autorización escribe una vez', async () => {
    const s = store(''), loadStore = async () => s, c = io();
    expect(await runCli(['--datastore', 'POSTGRES_SUPABASE'], { BARS_PROVIDER_WRITE_AUTHORIZED: WRITE_AUTH_TOKEN }, { loadStore, ...c })).toBe(0);
    expect(s.setActiveMarketProvider).not.toHaveBeenCalled();
    expect(JSON.parse(c.out.mock.calls[0][0]).decision).toBe('SET');

    expect(await runCli(['--datastore', 'POSTGRES_SUPABASE', '--apply'], { BARS_PROVIDER_WRITE_AUTHORIZED: WRITE_AUTH_TOKEN }, { loadStore, ...c })).toBe(0);
    expect(s.setActiveMarketProvider).toHaveBeenCalledTimes(1);
  });

  it('distingue el fallo antes de escribir, durante la escritura y en la comprobación posterior, sin detalles del error', async () => {
    const run = async (s: any, env = { BARS_PROVIDER_WRITE_AUTHORIZED: WRITE_AUTH_TOKEN }) => {
      const c = io();
      const code = await runCli(['--datastore', 'MONGODB', '--apply'], env, { loadStore: async () => s, ...c });
      return { code, text: JSON.stringify(c.err.mock.calls) };
    };
    const boom = async () => { throw new Error('mongodb://user:SECRET@host'); };

    const during = store('');
    during.setActiveMarketProvider.mockImplementationOnce(boom);
    const d = await run(during);
    expect(d.code).toBe(5);
    expect(d.text).toContain('DURANTE la escritura');
    expect(d.text).not.toContain('No se intentó ninguna escritura');

    const afterWrite = store('');
    afterWrite.getMarketCapabilities.mockImplementationOnce(async () => afterWrite.caps.map((c) => ({ ...c }))).mockImplementationOnce(boom);
    const v = await run(afterWrite);
    expect(v.code).toBe(5);
    expect(v.text).toContain('se emitió');
    expect(afterWrite.setActiveMarketProvider).toHaveBeenCalledTimes(1);

    const beforeWrite = store('');
    beforeWrite.getMarketCapabilities.mockImplementationOnce(boom);
    const b = await run(beforeWrite);
    expect(b.code).toBe(4);
    expect(b.text).toContain('ANTES de escribir');
    expect(beforeWrite.setActiveMarketProvider).not.toHaveBeenCalled();

    const rejected = store('');
    rejected.setActiveMarketProvider.mockResolvedValueOnce({ success: false, message: 'no' });
    const r = await run(rejected);
    expect(r.code).toBe(5);
    expect(r.text).toContain('rechazó la escritura');

    const c = io();
    expect(await runCli(['--datastore', 'MONGODB'], {}, { loadStore: boom, ...c })).toBe(4);
    expect(JSON.stringify(c.err.mock.calls)).toContain('No se abrió ninguna conexión');
    for (const text of [d.text, v.text, b.text, r.text, JSON.stringify(c.err.mock.calls)]) expect(text).not.toContain('SECRET');
  });

  it('sin MONGODB_DATABASE explícito no se asume un nombre de base ni se abre conexión (código 4)', async () => {
    const c = io();
    const loadStore = vi.fn(async (ds: string) => { expect(ds).toBe('MONGODB'); throw Object.assign(new Error('x'), { reason: 'MONGODB_DATABASE_MISSING' }); });
    expect(await runCli(['--datastore', 'MONGODB'], {}, { loadStore, ...c })).toBe(4);
    expect(JSON.stringify(c.err.mock.calls)).toContain('no se asume un nombre de base');
  });

  it('un almacén ilegible termina con código 4 sin detalles del error', async () => {
    const c = io();
    const loadStore = async () => ({ getMarketCapabilities: async () => { throw new Error('postgres://user:SECRET@host'); }, setActiveMarketProvider: vi.fn() });
    expect(await runCli(['--datastore', 'MONGODB'], {}, { loadStore, ...c })).toBe(4);
    expect(JSON.stringify(c.err.mock.calls)).not.toContain('SECRET');
  });
});
