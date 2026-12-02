import { CoreResultDTOSchema, type CoreStrategy } from '@sixseven/contracts';
import { describe, expect, it, vi } from 'vitest';
import type { CorePlugin } from '../types.js';

function context(strategy: CoreStrategy = 'COVERED_CALL') {
  const start = Date.parse('2026-11-01T00:00:00Z');
  const cutoff = new Date(start + 200 * 3_600_000).toISOString();
  return {
    symbol: 'AAPL', strategy, timeframe: '1Hour', asOf: cutoff, evaluatedAt: cutoff,
    source: 'ALPACA', seriesSymbol: 'AAPL', seriesTimeframe: '1Hour',
    priceAdjustment: 'RAW', freshnessLimitSeconds: 3600,
    bars: Array.from({ length: 200 }, (_, i) => ({
      candle: { timestamp: new Date(start + i * 3_600_000).toISOString(), time: start / 1000 + i * 3600,
        open: 100, high: 100, low: 100, close: 100, volume: 10 },
      closedAt: new Date(start + (i + 1) * 3_600_000).toISOString(),
    })),
  };
}

describe('T12 / IND-13: plugin e index sin efectos de registro', () => {
  it('una importación nueva del index no autorregistra ni cambia el singleton', async () => {
    vi.resetModules();
    const { coreRegistry } = await import('../coreRegistry.js');
    const before = coreRegistry.getAll();
    const { indicadoresPlugin } = await import('./index.js');
    expect(coreRegistry.getAll()).toEqual(before);
    expect(coreRegistry.get('INDICADORES')).not.toBe(indicadoresPlugin);
  });

  it('el plugin cumple CorePlugin y delega directamente en el evaluador existente', async () => {
    const { indicadoresPlugin, evaluateIndicadores, INDICADORES_VERSION } = await import('./index.js');
    const plugin: CorePlugin = indicadoresPlugin;
    expect(plugin.id).toBe('INDICADORES');
    expect(plugin.name).toBe('Indicadores técnicos');
    expect(plugin.version).toBe(INDICADORES_VERSION);
    expect(plugin.evaluate).toBe(evaluateIndicadores);
    const result = await plugin.evaluate(context());
    expect(result.version).toBe(plugin.version);
    expect(CoreResultDTOSchema.safeParse(result).success).toBe(true);
  });

  it.each(['COVERED_CALL', 'CASH_SECURED_PUT'] as const)(
    'registro aislado y evaluación contractual para %s sin tocar el global', async (strategy) => {
      const { CoreRegistry, coreRegistry } = await import('../coreRegistry.js');
      const { indicadoresPlugin } = await import('./index.js');
      const before = coreRegistry.getAll();
      const registry = new CoreRegistry();
      expect(registry.has('INDICADORES')).toBe(false);
      registry.register(indicadoresPlugin);
      expect(registry.get('INDICADORES')).toBe(indicadoresPlugin);
      expect(registry.getAllIds()).toEqual(['INDICADORES']);
      const result = await registry.get('INDICADORES')!.evaluate(context(strategy));
      expect(CoreResultDTOSchema.safeParse(result).success).toBe(true);
      // Serie plana completa: cinco votos neutrales, sin afirmar elegibilidad financiera.
      expect(result).toMatchObject({ coreId: 'INDICADORES', strategy,
        status: 'FAIL', signal: 'HOLD', score: 0.5, confidence: 1 });
      expect(coreRegistry.getAll()).toEqual(before);
    },
  );

  it('registrarlo en una instancia no lo activa en otra instancia', async () => {
    const { CoreRegistry } = await import('../coreRegistry.js');
    const { indicadoresPlugin } = await import('./index.js');
    const first = new CoreRegistry();
    const second = new CoreRegistry();
    first.register(indicadoresPlugin);
    expect(first.has('INDICADORES')).toBe(true);
    expect(second.has('INDICADORES')).toBe(false);
    expect(second.size).toBe(0);
  });

  it('propaga el error tipado existente, sin fabricar un DTO para contexto inválido', async () => {
    const { indicadoresPlugin, IndicadoresInputError } = await import('./index.js');
    const invalidContext = context();
    invalidContext.bars[3]!.candle.close = NaN;
    const evaluate = async () => indicadoresPlugin.evaluate(invalidContext);
    await expect(evaluate()).rejects.toBeInstanceOf(IndicadoresInputError);
    await expect(evaluate()).rejects.toMatchObject({ code: 'INVALID_INPUT', path: 'bars.3.candle.close' });
  });

  it('el contrato base no sustituye los datos C04 obligatorios: informa asOf ausente', async () => {
    const { indicadoresPlugin, IndicadoresInputError } = await import('./index.js');
    const evaluate = async () => indicadoresPlugin.evaluate({ symbol: 'AAPL', strategy: 'COVERED_CALL', timeframe: '1Hour' });
    await expect(evaluate()).rejects.toBeInstanceOf(IndicadoresInputError);
    await expect(evaluate()).rejects.toMatchObject({ code: 'INVALID_INPUT', path: 'asOf' });
  });

  it('puede evaluarse con contexto congelado sin mutaciones y de forma determinista', async () => {
    const { indicadoresPlugin } = await import('./index.js');
    const input = context();
    for (const bar of input.bars) { Object.freeze(bar.candle); Object.freeze(bar); }
    Object.freeze(input.bars);
    Object.freeze(input);
    const snapshot = JSON.stringify(input);
    expect(await indicadoresPlugin.evaluate(input)).toEqual(await indicadoresPlugin.evaluate(input));
    expect(JSON.stringify(input)).toBe(snapshot);
  });
});
