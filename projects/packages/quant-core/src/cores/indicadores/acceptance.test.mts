import { CoreResultDTOSchema, type CoreResultDTO, type CoreStrategy } from '@sixseven/contracts';
import { describe, expect, it } from 'vitest';
import { CoreRegistry, coreRegistry } from '../coreRegistry.js';
import { indicadoresPlugin, IndicadoresInputError } from './index.js';

const strategies: CoreStrategy[] = ['COVERED_CALL', 'CASH_SECURED_PUT'];
const flat = Array<number>(200).fill(100);
const pulse = [...Array<number>(199).fill(100), 113];
// 180 cierres100,19 cierres140 y un regreso a100: datos explícitos, no mercado simulado.
const plateau = [...Array<number>(180).fill(100), ...Array<number>(19).fill(140), 100];

function context(strategy: CoreStrategy, closes: readonly number[] = flat, options: {
  closedBars?: number; ageSeconds?: number; directionalSteps?: number; wideRange?: boolean;
} = {}) {
  const start = Date.parse('2026-11-01T00:00:00Z');
  const cutoff = start + (options.closedBars ?? closes.length) * 3_600_000;
  return {
    symbol: ' aapl ', strategy, timeframe: '1Hour',
    asOf: new Date(cutoff).toISOString(), evaluatedAt: new Date(cutoff + (options.ageSeconds ?? 0) * 1000).toISOString(),
    source: ' ALPACA ', seriesSymbol: 'AAPL', seriesTimeframe: '1Hour',
    priceAdjustment: 'RAW', freshnessLimitSeconds: 3600,
    bars: closes.map((close, i) => ({
      candle: { timestamp: new Date(start + i * 3_600_000).toISOString(), time: start / 1000 + i * 3600,
        open: close, close, volume: 10,
        // Máximo fijo150, luego avances de1; mínimo90 fijo. El cuerpo siempre queda dentro.
        high: options.wideRange ? 150 + Math.max(0, i - (closes.length - (options.directionalSteps ?? 0)) + 1) : close,
        low: options.wideRange ? 90 : close },
      closedAt: new Date(start + (i + 1) * 3_600_000).toISOString(),
    })),
  };
}

async function run(input: ReturnType<typeof context>): Promise<CoreResultDTO> {
  const before = coreRegistry.getAll();
  const registry = new CoreRegistry();
  registry.register(indicadoresPlugin);
  const result = await registry.get('INDICADORES')!.evaluate(input);
  expect(CoreResultDTOSchema.safeParse(result).success).toBe(true);
  expect(result).toMatchObject({ coreId: 'INDICADORES', symbol: 'AAPL', strategy: input.strategy,
    timeframe: '1Hour', source: 'ALPACA', asOf: input.asOf, evaluatedAt: input.evaluatedAt });
  expect(coreRegistry.getAll()).toEqual(before);
  return result;
}

function observed(result: CoreResultDTO, metric: string): number | string {
  const entry = result.evidence.find((item) => item.metric === metric);
  expect(entry, `Falta evidencia ${metric}`).toBeDefined();
  return entry!.observedValue;
}

function expectNumber(result: CoreResultDTO, metric: string, expected: number) {
  const value = observed(result, metric);
  expect(typeof value).toBe('number');
  expect(Math.abs((value as number) - expected)).toBeLessThanOrEqual(1e-10 + 1e-9 * Math.abs(expected));
}

function expectVotes(result: CoreResultDTO, expected: readonly number[]) {
  expect(['rsi', 'macd', 'ema', 'adx', 'bollinger'].map((family) => observed(result, `vote.${family}`))).toEqual(expected);
  expect(result.evidence.filter((item) => item.metric.startsWith('vote.'))).toHaveLength(5);
  expect(observed(result, 'policy')).toBe('indicadores-policy/1');
}

describe.each(strategies)('T13: recorrido real de %s', (strategy) => {
  it('IND-03–12: impulso final, cinco métricas independientes, votos y señal', async () => {
    const result = await run(context(strategy, pulse));
    // Un impulso13 sobre una serie plana: EMA12 avanza2, EMA26 avanza26/27.
    // Señal EMA9 avanza1/5 del MACD; RSI100, DX100 y primer avance ADX100/14.
    const sigma = 13 * Math.sqrt(19) / 20;
    const middle = 100 + 13 / 20;
    const expected: Record<string, number> = {
      rsi14: 100, ema20: 100 + 26 / 21, ema50: 100 + 26 / 51, ema200: 100 + 13 / 200,
      macd: 28 / 27, macdSignal: 28 / 135, macdHistogram: 112 / 135,
      plusDi14: 100, minusDi14: 0, dx14: 100, adx14: 50 / 7,
      bollingerMiddle: middle, bollingerSigma: sigma, bollingerUpper: middle + 2 * sigma,
      bollingerLower: middle - 2 * sigma, percentB: 0.5 + Math.sqrt(19) / 4,
      bandwidth: 52 * Math.sqrt(19) / 2013, bandwidthChange: 52 * Math.sqrt(19) / 2013,
    };
    for (const [metric, value] of Object.entries(expected)) expectNumber(result, metric, value);
    expect(observed(result, 'macdCross')).toBe('BULLISH');
    const call = strategy === 'COVERED_CALL';
    expectVotes(result, call ? [1, 1, 1, 0.5, 1] : [0, 1, 1, 0.5, 0]);
    expect(result).toMatchObject({ status: call ? 'PASS' : 'FAIL', signal: call ? 'SELL' : 'HOLD',
      score: call ? 0.9 : 0.5, confidence: 1, freshnessSeconds: 0 });
    expect(observed(result, 'rawScore')).toBe(call ? 0.9 : 0.5);
    expect(observed(result, 'veto')).toBe(0);
    expect(result.explanation).toContain('no probabilidad de éxito');
    expect(result.explanation).toContain('no vende acciones ni ejecuta órdenes');
    expect(result.limitations.join(' ')).toContain(call ? 'No se acredita cobertura' : 'No se acredita efectivo reservado');
  });

  it('IND-04–11: meseta con regreso, oráculo cerrado y CSP PASS exacto0.70', async () => {
    const result = await run(context(strategy, plateau, { wideRange: true, directionalSteps: 3 }));
    const decay = 13 / 14;
    // Ganancia40 en t180 y pérdida40 en t199: razón G/L=(13/14)^19.
    expectNumber(result, 'rsi14', 100 * decay ** 19 / (1 + decay ** 19));
    // 19 actualizaciones hacia140 y una hacia100, desde cada EMA inicial100.
    expectNumber(result, 'ema20', 100 + 40 * (19 / 21 - (19 / 21) ** 20));
    expectNumber(result, 'ema50', 100 + 40 * (49 / 51 - (49 / 51) ** 20));
    expectNumber(result, 'ema200', 103.8);
    const fastDecay = 11 / 13;
    const slowDecay = 25 / 27;
    const expectedMacd = Array.from({ length: 20 }, (_, k) => k < 19
      ? 40 * (slowDecay ** (k + 1) - fastDecay ** (k + 1))
      : 40 * ((fastDecay - fastDecay ** 20) - (slowDecay - slowDecay ** 20)));
    // Forma expandida de EMA9, sin llamar a EMA/MACD productivos para obtener expected.
    const expectedSignal = expectedMacd.reduce((sum, value, k) => sum + value * (1 / 5) * (4 / 5) ** (19 - k), 0);
    expectNumber(result, 'macd', expectedMacd[19]!);
    expectNumber(result, 'macdSignal', expectedSignal);
    expectNumber(result, 'macdHistogram', expectedMacd[19]! - expectedSignal);
    // Tres movimientos +DM1 al final: tres DX100 desde ADX0.
    const averageTr = 60 + (decay ** 2 + 2 * decay + 3) / 14;
    expectNumber(result, 'plusDi14', 100 * (1 - decay ** 3) / averageTr);
    expectNumber(result, 'minusDi14', 0);
    expectNumber(result, 'dx14', 100);
    expectNumber(result, 'adx14', 100 * (1 - decay ** 3));
    // Ventana:19 cierres140 y uno100; media138,varianza76.
    expectNumber(result, 'bollingerMiddle', 138);
    expectNumber(result, 'bollingerSigma', 2 * Math.sqrt(19));
    expectNumber(result, 'bollingerLower', 138 - 4 * Math.sqrt(19));
    expectNumber(result, 'bollingerUpper', 138 + 4 * Math.sqrt(19));
    expectNumber(result, 'percentB', 0.5 - Math.sqrt(19) / 4);
    const put = strategy === 'CASH_SECURED_PUT';
    expectVotes(result, put ? [1, 0, 0.5, 1, 1] : [0, 0, 0.5, 1, 0]);
    expect(result).toMatchObject({ status: put ? 'PASS' : 'FAIL', signal: put ? 'SELL' : 'HOLD',
      score: put ? 0.7 : 0.3, confidence: 1 });
    expect(observed(result, 'rawScore')).toBe(put ? 0.7 : 0.3);
    expect(observed(result, 'veto')).toBe(0);
  });

  it('IND-10-A: con solo dos avances DM, ADX neutral reduce CSP a0.60/FAIL', async () => {
    const result = await run(context(strategy, plateau, { wideRange: true, directionalSteps: 2 }));
    expectNumber(result, 'adx14', 100 * (1 - (13 / 14) ** 2));
    expect(observed(result, 'vote.adx')).toBe(0.5);
    expect(result).toMatchObject({ status: 'FAIL', signal: 'HOLD', score: strategy === 'CASH_SECURED_PUT' ? 0.6 : 0.2, confidence: 1 });
  });

  it('IND-06/09/10-B: una tendencia bajista tiene ADX100 y veto EMA, no señal alcista', async () => {
    const result = await run(context(strategy, Array.from({ length: 200 }, (_, i) => 300 - i)));
    expectNumber(result, 'rsi14', 0);
    expectNumber(result, 'adx14', 100);
    expect(observed(result, 'vote.ema')).toBe(0);
    expect(observed(result, 'veto')).toBe(1);
    expect(result).toMatchObject({ status: 'FAIL', signal: 'HOLD', score: 0, confidence: 1 });
    expect(result.evidence.find((item) => item.metric === 'veto')!.interpretation).toContain('bajista estricta');
    expect(result.limitations.join(' ')).toContain('sin indicar dirección');
  });

  it.each([0, 14, 15, 19, 20, 21, 25, 26, 27, 28, 33, 34, 35, 49, 50, 199, 200])(
    'IND-03–09: calentamiento real con%s velas y ausencia distinta de neutralidad', async (length) => {
      const result = await run(context(strategy, Array<number>(length).fill(100)));
      const expected: Record<string, number | string> = {
        rsi14: length >= 15 ? 50 : 'NO_DISPONIBLE',
        ema20: length >= 20 ? 100 : 'NO_DISPONIBLE', ema50: length >= 50 ? 100 : 'NO_DISPONIBLE',
        ema200: length >= 200 ? 100 : 'NO_DISPONIBLE', macd: length >= 26 ? 0 : 'NO_DISPONIBLE',
        macdSignal: length >= 34 ? 0 : 'NO_DISPONIBLE', macdHistogram: length >= 34 ? 0 : 'NO_DISPONIBLE',
        macdCross: length >= 35 ? 'NONE' : 'NO_DISPONIBLE',
        plusDi14: length >= 15 ? 0 : 'NO_DISPONIBLE', dx14: length >= 15 ? 0 : 'NO_DISPONIBLE',
        adx14: length >= 28 ? 0 : 'NO_DISPONIBLE', bollingerMiddle: length >= 20 ? 100 : 'NO_DISPONIBLE',
        bollingerSigma: length >= 20 ? 0 : 'NO_DISPONIBLE', percentB: length >= 20 ? 0.5 : 'NO_DISPONIBLE',
        bandwidth: length >= 20 ? 0 : 'NO_DISPONIBLE', bandwidthChange: length >= 21 ? 0 : 'NO_DISPONIBLE',
      };
      for (const [metric, value] of Object.entries(expected)) expect(observed(result, metric)).toBe(value);
      expect(observed(result, 'closedCandles')).toBe(length);
      expect(result).toMatchObject({ status: length === 200 ? 'FAIL' : 'UNAVAILABLE',
        signal: length === 200 ? 'HOLD' : 'NONE', score: length === 200 ? 0.5 : 0, confidence: length === 200 ? 1 : 0 });
      expect(observed(result, 'rawScore')).toBe(length === 200 ? 0.5 : 'NO_DISPONIBLE');
      if (length === 200) expectVotes(result, [0.5, 0.5, 0.5, 0.5, 0.5]);
    },
  );

  it('IND-02-B/08-A: el cierre200 solo entra cuando closedAt alcanza asOf', async () => {
    const before = await run(context(strategy, pulse, { closedBars: 199 }));
    expect(before).toMatchObject({ status: 'UNAVAILABLE', signal: 'NONE', score: 0, confidence: 0 });
    expect(observed(before, 'close')).toBe(100);
    expect(observed(before, 'closedCandles')).toBe(199);
    const atClose = await run(context(strategy, pulse, { closedBars: 200 }));
    expect(observed(atClose, 'close')).toBe(113);
    expect(observed(atClose, 'closedCandles')).toBe(200);
    expect(atClose.confidence).toBe(1);
  });

  it.each([3600, 3600.001])('IND-08-B/11/12: frescura inclusiva o vencida con edad%s', async (ageSeconds) => {
    const call = strategy === 'COVERED_CALL';
    const input = context(strategy, call ? pulse : plateau,
      { ageSeconds, wideRange: !call, directionalSteps: 3 });
    const result = await run(input);
    const fresh = ageSeconds === 3600;
    expect(result).toMatchObject({ status: fresh ? 'PASS' : 'DEGRADED', signal: fresh ? 'SELL' : 'NONE',
      score: fresh ? (call ? 0.9 : 0.7) : 0, confidence: fresh ? 1 : 0, freshnessSeconds: ageSeconds });
    expect(observed(result, 'rawScore')).toBe(call ? 0.9 : 0.7);
    expect(observed(result, 'lastClosedAt')).toBe(input.bars[199]!.closedAt);
  });
});

describe('T13 / IND-01: errores reales a través del registro y plugin', () => {
  const invalidCases: Array<{ name: string; path: string; mutate: (value: ReturnType<typeof context>) => void }> = [
    { name: 'NaN', path: 'bars.0.candle.close', mutate: (value) => { value.bars[0]!.candle.close = NaN; } },
    { name: 'OHLC incoherente', path: 'bars.0.candle', mutate: (value) => { value.bars[0]!.candle.high = 99; } },
    { name: 'volumen negativo', path: 'bars.0.candle.volume', mutate: (value) => { value.bars[0]!.candle.volume = -1; } },
    { name: 'símbolo discordante', path: 'seriesSymbol', mutate: (value) => { value.seriesSymbol = 'MSFT'; } },
    { name: 'temporalidad discordante', path: 'seriesTimeframe', mutate: (value) => { value.seriesTimeframe = '1Day'; } },
    { name: 'velas duplicadas', path: 'bars.1', mutate: (value) => { value.bars[1] = value.bars[0]!; } },
    { name: 'cierres solapados', path: 'bars.1', mutate: (value) => {
      value.bars[0]!.closedAt = new Date(Date.parse(value.bars[1]!.candle.timestamp) + 1).toISOString();
    } },
    { name: 'asOf posterior a evaluación', path: 'asOf', mutate: (value) => {
      value.evaluatedAt = new Date(Date.parse(value.asOf) - 1).toISOString();
    } },
    { name: 'closedAt ausente', path: 'bars.0.closedAt', mutate: (value) => { Reflect.deleteProperty(value.bars[0]!, 'closedAt'); } },
    { name: 'más de1000 velas', path: 'bars', mutate: (value) => {
      value.bars = context(value.strategy, Array<number>(1001).fill(100)).bars;
    } },
  ];
  for (const strategy of strategies) {
    it.each(invalidCases)(`${strategy}: $name rechaza con error tipado y ruta`, async ({ mutate, path }) => {
      const input = context(strategy);
      mutate(input);
      const registry = new CoreRegistry();
      registry.register(indicadoresPlugin);
      const evaluate = async () => registry.get('INDICADORES')!.evaluate(input);
      await expect(evaluate()).rejects.toBeInstanceOf(IndicadoresInputError);
      await expect(evaluate()).rejects.toMatchObject({ code: 'INVALID_INPUT', path });
    });
  }
});
