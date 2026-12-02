import { CoreResultDTOSchema, type CoreResultDTO, type CoreStrategy } from '@sixseven/contracts';
import { describe, expect, it } from 'vitest';
import { indicadoresPlugin, IndicadoresInputError } from './index.js';

const strategies: CoreStrategy[] = ['COVERED_CALL', 'CASH_SECURED_PUT'];
const pulse = [...Array<number>(199).fill(100), 113];

function context(strategy: CoreStrategy, closes: readonly number[] = pulse, closedBars = closes.length) {
  const start = Date.parse('2026-11-01T00:00:00Z');
  const cutoff = new Date(start + closedBars * 3_600_000).toISOString();
  return {
    symbol: 'AAPL', strategy, timeframe: '1Hour', asOf: cutoff, evaluatedAt: cutoff,
    source: 'ALPACA', seriesSymbol: 'AAPL', seriesTimeframe: '1Hour',
    priceAdjustment: 'RAW', freshnessLimitSeconds: 3600,
    bars: closes.map((close, i) => ({
      candle: { timestamp: new Date(start + i * 3_600_000).toISOString(), time: start / 1000 + i * 3600,
        open: close, high: close, low: close, close, volume: 10 },
      closedAt: new Date(start + (i + 1) * 3_600_000).toISOString(),
    })),
  };
}

function deepFreeze(value: object): void {
  for (const child of Object.values(value)) if (child !== null && typeof child === 'object') deepFreeze(child);
  Object.freeze(value);
}

async function evaluate(input: ReturnType<typeof context>): Promise<CoreResultDTO> {
  const result = await indicadoresPlugin.evaluate(input);
  expect(CoreResultDTOSchema.safeParse(result).success).toBe(true);
  expect(result.score).toBeGreaterThanOrEqual(0);
  expect(result.score).toBeLessThanOrEqual(1);
  expect([0, 1]).toContain(result.confidence);
  for (const record of result.evidence) {
    if (typeof record.observedValue === 'number') expect(Number.isFinite(record.observedValue)).toBe(true);
    if (typeof record.thresholdValue === 'number') expect(Number.isFinite(record.thresholdValue)).toBe(true);
  }
  const expectedSignal = result.status === 'PASS' ? 'SELL' : result.status === 'FAIL' ? 'HOLD' : 'NONE';
  expect(result.signal).toBe(expectedSignal);
  return result;
}

function observed(result: CoreResultDTO, metric: string): number | string {
  const record = result.evidence.find((item) => item.metric === metric);
  expect(record, `Falta evidencia ${metric}`).toBeDefined();
  return record!.observedValue;
}

function expectClose(actual: number | string, expected: number) {
  expect(typeof actual).toBe('number');
  expect(Math.abs((actual as number) - expected)).toBeLessThanOrEqual(1e-10 + 1e-9 * Math.abs(expected));
}

describe.each(strategies)('T14 / IND-01/02/08/13: invariantes de %s', (strategy) => {
  it('intercalar otros contextos y modificar una salida no contamina evaluaciones posteriores', async () => {
    const input = context(strategy);
    deepFreeze(input);
    const inputSnapshot = JSON.stringify(input);
    const first = await evaluate(input);
    const outputSnapshot = JSON.stringify(first);
    await evaluate(context(strategy, Array<number>(199).fill(100)));
    await evaluate(context(strategy, Array<number>(200).fill(Number.MAX_VALUE)));
    first.evidence[0]!.observedValue = 'CAMBIO_SOLO_DEL_CONSUMIDOR';
    first.limitations.push('Cambio del consumidor');
    const repeated = await evaluate(input);
    expect(JSON.stringify(repeated)).toBe(outputSnapshot);
    expect(JSON.stringify(input)).toBe(inputSnapshot);
  });

  it('800 velas futuras válidas, incluso enormes, no alteran el DTO del corte200', async () => {
    const base = context(strategy);
    const extended = context(strategy, [...pulse, ...Array<number>(800).fill(Number.MAX_VALUE)], 200);
    deepFreeze(extended);
    const snapshot = JSON.stringify(extended);
    expect(extended.bars).toHaveLength(1000);
    expect(await evaluate(extended)).toEqual(await evaluate(base));
    expect(JSON.stringify(extended)).toBe(snapshot);
  });

  it('un sufijo inválido se rechaza: la garantía de no anticipación exige entrada válida', async () => {
    const input = context(strategy, [...pulse, 120], 200);
    input.bars[200]!.candle.close = Infinity;
    await expect(async () => indicadoresPlugin.evaluate(input)).rejects.toBeInstanceOf(IndicadoresInputError);
    await expect(async () => indicadoresPlugin.evaluate(input)).rejects.toMatchObject({ path: 'bars.200.candle.close' });
  });

  it.each([0.01, 2, 1e-100, 1e100])('escala positiva%s conserva razones/votos y escala métricas de precio', async (factor) => {
    const base = await evaluate(context(strategy));
    const scaled = await evaluate(context(strategy, pulse.map((close) => close * factor)));
    for (const metric of ['close', 'ema20', 'ema50', 'ema200', 'macd', 'macdSignal', 'macdHistogram',
      'bollingerMiddle', 'bollingerSigma', 'bollingerUpper', 'bollingerLower']) {
      const value = observed(scaled, metric);
      expect(typeof value).toBe('number');
      expectClose((value as number) / factor, observed(base, metric) as number);
    }
    for (const metric of ['rsi14', 'plusDi14', 'minusDi14', 'dx14', 'adx14', 'percentB', 'bandwidth', 'bandwidthChange',
      'vote.rsi', 'vote.macd', 'vote.ema', 'vote.adx', 'vote.bollinger', 'rawScore']) {
      expectClose(observed(scaled, metric), observed(base, metric) as number);
    }
    expect(scaled).toMatchObject({ status: base.status, signal: base.signal, score: base.score, confidence: base.confidence });
  });

  it('sumar100 a todos los precios desplaza medias/bandas y conserva cambios, sigma y posición', async () => {
    const base = await evaluate(context(strategy));
    const shifted = await evaluate(context(strategy, pulse.map((close) => close + 100)));
    for (const metric of ['close', 'ema20', 'ema50', 'ema200', 'bollingerMiddle', 'bollingerUpper', 'bollingerLower']) {
      expectClose(observed(shifted, metric), (observed(base, metric) as number) + 100);
    }
    for (const metric of ['rsi14', 'macd', 'macdSignal', 'macdHistogram', 'plusDi14', 'minusDi14', 'dx14', 'adx14',
      'bollingerSigma', 'percentB']) expectClose(observed(shifted, metric), observed(base, metric) as number);
    // El ancho normalizado cambia porque su denominador (la media) aumentó100.
    const previousMean = observed(base, 'bollingerMiddle') as number;
    expectClose(observed(shifted, 'bandwidth'), (observed(base, 'bandwidth') as number) * previousMean / (previousMean + 100));
    expect(shifted).toMatchObject({ status: base.status, score: base.score, confidence: base.confidence });
  });

  it('el mínimo positivo constante sigue siendo dato válido y no una ausencia', async () => {
    const result = await evaluate(context(strategy, Array<number>(200).fill(Number.MIN_VALUE)));
    expect(result).toMatchObject({ status: 'FAIL', signal: 'HOLD', score: 0.5, confidence: 1 });
    expect(observed(result, 'rsi14')).toBe(50);
    expect(observed(result, 'bollingerSigma')).toBe(0);
    expect(observed(result, 'percentB')).toBe(0.5);
  });

  it('una dispersión no nula cuyo cuadrado subdesborda no se publica como banda plana neutral', async () => {
    const result = await evaluate(context(strategy, pulse.map((close) => close * 1e-202)));
    // Los cierres difieren y sigma real es13*sqrt(19)/20*1e-202 >0.
    // Elevar esas diferencias al cuadrado cae por debajo de Number.MIN_VALUE.
    expect(result).toMatchObject({ status: 'UNAVAILABLE', signal: 'NONE', score: 0, confidence: 0 });
    expect(observed(result, 'bollingerSigma')).toBe('NO_DISPONIBLE');
    expect(observed(result, 'vote.bollinger')).toBe('NO_DISPONIBLE');
    expect(result.limitations.join(' ')).toContain('error numérico');
  });

  it('1000 velas enormes pero finitas mantienen el límite aceptado y explicitan desbordamiento', async () => {
    const result = await evaluate(context(strategy, Array<number>(1000).fill(Number.MAX_VALUE)));
    expect(observed(result, 'closedCandles')).toBe(1000);
    expect(result).toMatchObject({ status: 'UNAVAILABLE', signal: 'NONE', score: 0, confidence: 0 });
    expect(observed(result, 'rawScore')).toBe('NO_DISPONIBLE');
    expect(result.limitations.join(' ')).toContain('error numérico');
  });
});
