import { describe, expect, it } from 'vitest';
import { calculateEma, calculateEmas, calculateSma } from './movingAverages.js';
import { parseIndicadoresInput, selectClosedCandles } from './input.js';

function expectSeries(actual: readonly (number | null)[], expected: readonly (number | null)[]): void {
  expect(actual).toHaveLength(expected.length);
  expected.forEach((value, index) => {
    const observed = actual[index];
    if (value === null) {
      expect(observed).toBeNull();
    } else {
      if (typeof observed !== 'number') throw new Error(`Falta el valor calculable en ${index}`);
      expect(Math.abs(observed - value)).toBeLessThanOrEqual(1e-10 + 1e-9 * Math.abs(value));
    }
  });
}

describe('C04 T03: semilla SMA y recurrencia EMA (IND-03)', () => {
  it('calcula la media de una ventana conocida y acepta ceros o negativos como números', () => {
    expect(calculateSma([10, 20, 30])).toBe(20);
    expect(calculateSma([-2, 0, 2])).toBe(0);
    expect(calculateSma([])).toBeNull();
  });

  it('calcula a mano EMA3: semilla20, alpha0.5 y siguientes30/40', () => {
    expectSeries(calculateEma([10, 20, 30, 40, 50], 3), [null, null, 20, 30, 40]);
  });

  it('no adelanta la semilla: fronteras n-1, n y n+1', () => {
    expectSeries(calculateEma([10, 20], 3), [null, null]);
    expectSeries(calculateEma([10, 20, 30], 3), [null, null, 20]);
    expectSeries(calculateEma([10, 20, 30, 40], 3), [null, null, 20, 30]);
    expect(calculateEma([], 3)).toEqual([]);
  });

  it('sigue una serie alternante con oráculo fraccionario independiente', () => {
    // SMA inicial40/3; las siguientes medias con alpha1/2 alternan50/3 y40/3.
    expectSeries(calculateEma([10, 20, 10, 20, 10, 20], 3), [
      null, null, 40 / 3, 50 / 3, 40 / 3, 50 / 3,
    ]);
  });

  it('con período1 la EMA coincide con cada observación', () => {
    expectSeries(calculateEma([2, -3, 0, 5], 1), [2, -3, 0, 5]);
  });

  it.each([0, -1, 1.5, NaN, Infinity])('rechaza período inválido %s', (period) => {
    expect(() => calculateEma([1, 2, 3], period)).toThrow(RangeError);
  });

  it.each([NaN, Infinity, -Infinity])('rechaza datos no finitos %s incluso antes del calentamiento', (value) => {
    expect(() => calculateSma([1, value])).toThrow(RangeError);
    expect(() => calculateEma([1, value], 200)).toThrow(RangeError);
  });

  it('no fabrica una semilla cuando una suma de valores finitos desborda', () => {
    expect(calculateSma([Number.MAX_VALUE, Number.MAX_VALUE])).toBeNull();
    expectSeries(calculateEma([Number.MAX_VALUE, Number.MAX_VALUE, 1], 2), [null, null, null]);
  });

  it('no modifica la entrada congelada ni depende de estado previo', () => {
    const values = Object.freeze([10, 20, 30, 40, 50]);
    expectSeries(calculateEma(values, 3), [null, null, 20, 30, 40]);
    expect(calculateEma(values, 3)).toEqual(calculateEma(values, 3));
    expect(values).toEqual([10, 20, 30, 40, 50]);
  });
});

describe('C04 T04: EMA20/50/200 y alineación temporal', () => {
  it.each([20, 50, 200])('EMA%s respeta n-1/n/n+1 y no inventa ceros', (period) => {
    expectSeries(calculateEma(Array(period - 1).fill(100), period), Array(period - 1).fill(null));
    expectSeries(calculateEma(Array(period).fill(100), period), [...Array(period - 1).fill(null), 100]);
    // Semilla100 y siguiente precio110: avance manual de10*2/(n+1).
    expectSeries(calculateEma([...Array(period).fill(100), 110], period), [
      ...Array(period - 1).fill(null), 100, 100 + 20 / (period + 1),
    ]);
  });

  it.each([20, 50, 200])('EMA%s sobre una rampa creciente coincide con su forma cerrada', (period) => {
    const values = Array.from({ length: period + 3 }, (_, index) => index + 1);
    // Para una rampa de pendiente1, esta semilla produce un retraso exacto(n-1)/2.
    const expected = values.map((price, index) => index < period - 1 ? null : price - (period - 1) / 2);
    expectSeries(calculateEma(values, period), expected);
  });

  it.each([20, 50, 200])('EMA%s sobre una rampa decreciente conserva el retraso correspondiente', (period) => {
    const values = Array.from({ length: period + 3 }, (_, index) => 500 - index);
    const expected = values.map((price, index) => index < period - 1 ? null : price + (period - 1) / 2);
    expectSeries(calculateEma(values, period), expected);
  });

  it.each([199, 200, 201])('las tres EMA conservan sus índices con %s observaciones', (length) => {
    const result = calculateEmas(Array(length).fill(100));
    expect(Object.keys(result)).toEqual(['ema20', 'ema50', 'ema200']);
    for (const [period, series] of [[20, result.ema20], [50, result.ema50], [200, result.ema200]] as const) {
      const expected = Array.from({ length }, (_, index) => index < period - 1 ? null : 100);
      expectSeries(series, expected);
    }
  });

  it('no cambia EMA200 al añadir una vela cuyo cierre es posterior a asOf', () => {
    const start = Date.parse('2026-10-01T00:00:00Z');
    const bars = Array.from({ length: 201 }, (_, index) => {
      const timestamp = start + index * 3_600_000;
      const price = index === 200 ? 110 : 100;
      return {
        candle: {
          timestamp: new Date(timestamp).toISOString(), time: timestamp / 1000,
          open: price, high: price + 1, low: price - 1, close: price, volume: 1,
        },
        closedAt: new Date(timestamp + 3_600_000).toISOString(),
      };
    });
    const input = {
      symbol: 'AAPL', strategy: 'COVERED_CALL', timeframe: '1Hour',
      asOf: new Date(start + 200 * 3_600_000).toISOString(),
      evaluatedAt: new Date(start + 200 * 3_600_000).toISOString(),
      source: 'ALPACA', seriesSymbol: 'AAPL', seriesTimeframe: '1Hour',
      priceAdjustment: 'RAW', freshnessLimitSeconds: 3600,
    };
    const before = selectClosedCandles(parseIndicadoresInput({ ...input, bars: bars.slice(0, 200) }));
    const after = selectClosedCandles(parseIndicadoresInput({ ...input, bars }));
    const beforeEmas = calculateEmas(before.map((bar) => bar.candle.close));
    const afterEmas = calculateEmas(after.map((bar) => bar.candle.close));
    expect(afterEmas).toEqual(beforeEmas);
    expect(afterEmas.ema200).toHaveLength(200);
    expect(afterEmas.ema200.at(-1)).toBe(100);
  });
});
