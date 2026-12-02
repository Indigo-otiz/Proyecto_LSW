import type { Candle } from '@sixseven/contracts';
import { describe, expect, it } from 'vitest';
import { calculateDirectionalMovement14, calculateDirectionalMovement14FromInput } from './directionalMovement.js';
import { parseIndicadoresInput } from './input.js';

function candle(high: number, low: number, close: number, index = 0): Candle {
  const timestamp = Date.parse('2026-11-01T00:00:00Z') + index * 3_600_000;
  return { high, low, close, open: close, volume: 10,
    timestamp: new Date(timestamp).toISOString(), time: timestamp / 1000 };
}

function ramp(length: number, direction = 1): Candle[] {
  return Array.from({ length }, (_, i) => candle(102 + direction * i, 100 + direction * i, 101 + direction * i, i));
}

function expectNumber(actual: number | null | undefined, expected: number) {
  expect(actual).not.toBeNull();
  expect(actual).not.toBeUndefined();
  expect(Math.abs(actual! - expected)).toBeLessThanOrEqual(1e-10 + 1e-9 * Math.abs(expected));
}

function validatedInput(candles: readonly Candle[], closedBars = candles.length) {
  const start = Date.parse('2026-11-01T00:00:00Z');
  const cutoff = new Date(start + closedBars * 3_600_000).toISOString();
  return parseIndicadoresInput({
    symbol: 'AAPL', strategy: 'CASH_SECURED_PUT', timeframe: '1Hour',
    asOf: cutoff, evaluatedAt: cutoff, source: 'ALPACA',
    seriesSymbol: 'AAPL', seriesTimeframe: '1Hour', priceAdjustment: 'RAW', freshnessLimitSeconds: 3600,
    bars: candles.map((bar) => ({ candle: bar,
      closedAt: new Date(Date.parse(bar.timestamp) + 3_600_000).toISOString() })),
  });
}

describe('T07 / IND-06: TR y movimientos direccionales tabulados', () => {
  it.each([
    { name: 'rango interior', previous: [12, 8, 10], current: [11, 9, 10], tr: 2, plus: 0, minus: 0 },
    { name: 'avance', previous: [12, 8, 10], current: [14, 9, 13], tr: 5, plus: 2, minus: 0 },
    { name: 'retroceso', previous: [12, 8, 10], current: [11, 6, 7], tr: 5, plus: 0, minus: 2 },
    { name: 'empate positivo', previous: [12, 8, 10], current: [14, 6, 10], tr: 8, plus: 0, minus: 0 },
    { name: 'exterior domina avance', previous: [12, 8, 10], current: [15, 7, 11], tr: 8, plus: 3, minus: 0 },
    { name: 'exterior domina retroceso', previous: [12, 8, 10], current: [13, 5, 9], tr: 8, plus: 0, minus: 3 },
    { name: 'gap alcista', previous: [12, 8, 10], current: [16, 15, 15.5], tr: 6, plus: 4, minus: 0 },
    { name: 'gap bajista', previous: [12, 8, 10], current: [5, 4, 4.5], tr: 6, plus: 0, minus: 4 },
    { name: 'precio constante sin rango', previous: [10, 10, 10], current: [10, 10, 10], tr: 0, plus: 0, minus: 0 },
  ])('$name', ({ previous, current, tr, plus, minus }) => {
    const result = calculateDirectionalMovement14([
      candle(previous[0]!, previous[1]!, previous[2]!),
      candle(current[0]!, current[1]!, current[2]!, 1),
    ]);
    expect(result.tr).toEqual([null, tr]);
    expect(result.plusDm).toEqual([null, plus]);
    expect(result.minusDm).toEqual([null, minus]);
    expect(result.plusDi).toEqual([null, null]);
    expect(result.minusDi).toEqual([null, null]);
  });
});

describe('T07: semillas de 14 cambios y Wilder', () => {
  it.each([0, 1, 13, 14, 15, 16])('respeta calentamiento y alineación con %s velas', (length) => {
    const result = calculateDirectionalMovement14(ramp(length));
    expect(result.tr).toEqual(Array.from({ length }, (_, i) => i === 0 ? null : 2));
    expect(result.plusDm).toEqual(Array.from({ length }, (_, i) => i === 0 ? null : 1));
    expect(result.minusDm).toEqual(Array.from({ length }, (_, i) => i === 0 ? null : 0));
    expect(result.plusDi).toEqual(Array.from({ length }, (_, i) => i < 14 ? null : 50));
    expect(result.minusDi).toEqual(Array.from({ length }, (_, i) => i < 14 ? null : 0));
  });

  it('una rampa bajista intercambia los DI sin añadir dirección al futuro ADX', () => {
    const result = calculateDirectionalMovement14(ramp(18, -1));
    expect(result.plusDi.slice(14)).toEqual([0, 0, 0, 0]);
    expect(result.minusDi.slice(14)).toEqual([50, 50, 50, 50]);
  });

  it('usa una tabla mixta de 14 cambios con gaps/empates, sin incluir una vela ficticia t0', () => {
    const pattern = [[12, 10, 11], [14, 11, 13], [13, 9, 10], [14, 8, 11]];
    const candles = Array.from({ length: 15 }, (_, i) => {
      const row = pattern[i % 4]!;
      return candle(row[0]!, row[1]!, row[2]!, i);
    });
    const result = calculateDirectionalMovement14(candles);
    // Cambios 1..14: [3,4,6,2] repetido tres veces y luego [3,4].
    // Sumas independientes: TR=3*15+7=52, +DM=4*2=8, -DM=4*2=8.
    expect(result.tr.slice(1)).toEqual([3, 4, 6, 2, 3, 4, 6, 2, 3, 4, 6, 2, 3, 4]);
    expect(result.plusDm.slice(1)).toEqual([2, 0, 0, 0, 2, 0, 0, 0, 2, 0, 0, 0, 2, 0]);
    expect(result.minusDm.slice(1)).toEqual([0, 2, 0, 0, 0, 2, 0, 0, 0, 2, 0, 0, 0, 2]);
    expectNumber(result.plusDi[14], 200 / 13);
    expectNumber(result.minusDi[14], 200 / 13);
  });

  it('suaviza cada componente antes de dividir, conservando memoria de Wilder', () => {
    const candles = [...ramp(15), candle(117, 112, 114, 15), candle(117, 112, 114, 16)];
    const result = calculateDirectionalMovement14(candles);
    // t14: medias TR=2,+DM=1,-DM=0. t15: valores crudos TR=5,+DM=0,-DM=2.
    // t15: medias 31/14,13/14,2/14. t16: medias 473/196,169/196,26/196.
    expect(result.tr.slice(14)).toEqual([2, 5, 5]);
    expect(result.plusDm.slice(14)).toEqual([1, 0, 0]);
    expect(result.minusDm.slice(14)).toEqual([0, 2, 0]);
    expectNumber(result.plusDi[15], 1300 / 31);
    expectNumber(result.minusDi[15], 200 / 31);
    expectNumber(result.plusDi[16], 16900 / 473);
    expectNumber(result.minusDi[16], 2600 / 473);
  });

  it.each([0, 2])('velas idénticas con rango %s: DI cero, sin dividir entre cero', (range) => {
    const result = calculateDirectionalMovement14(Array.from({ length: 18 }, (_, i) => candle(100 + range, 100, 100, i)));
    expect(result.tr.slice(1)).toEqual(Array(17).fill(range));
    expect(result.plusDi.slice(14)).toEqual(Array(4).fill(0));
    expect(result.minusDi.slice(14)).toEqual(Array(4).fill(0));
  });

  it('después de la semilla sin rango, un avance produce DI100 y retroceso DI0', () => {
    const candles = Array.from({ length: 15 }, (_, i) => candle(100, 100, 100, i));
    const result = calculateDirectionalMovement14([...candles, candle(101, 101, 101, 15)]);
    expectNumber(result.plusDi[14], 0);
    expectNumber(result.plusDi[15], 100);
    expectNumber(result.minusDi[15], 0);
  });
});

describe('T07: entrada contractual, causalidad y límites numéricos', () => {
  it.each(['high', 'low', 'close'] as const)('rechaza NaN/Infinity en %s', (field) => {
    for (const value of [NaN, Infinity, -Infinity]) {
      expect(() => calculateDirectionalMovement14([{ ...candle(102, 100, 101), [field]: value }])).toThrow(RangeError);
    }
  });

  it('si la suma de la semilla desborda conserva DI no disponibles', () => {
    const result = calculateDirectionalMovement14(Array.from({ length: 16 }, (_, i) =>
      candle(Number.MAX_VALUE, 1, 100, i)));
    expect(result.plusDi).toEqual(Array(16).fill(null));
    expect(result.minusDi).toEqual(Array(16).fill(null));
    expect(result.tr[1]).toBe(Number.MAX_VALUE);
  });

  it('un desbordamiento posterior de Wilder conserva el prefijo válido sin Infinity', () => {
    const candles = Array.from({ length: 15 }, (_, i) => candle(1e307, 1, 100, i));
    candles.push(candle(Number.MAX_VALUE, 1, 100, 15));
    const result = calculateDirectionalMovement14(candles);
    expectNumber(result.plusDi[14], 0);
    expectNumber(result.minusDi[14], 0);
    expect(result.plusDi[15]).toBeNull();
    expect(result.minusDi[15]).toBeNull();
  });

  it('no muta velas congeladas y es determinista', () => {
    const candles = Object.freeze(ramp(17).map((bar) => Object.freeze(bar)));
    const snapshot = JSON.stringify(candles);
    expect(calculateDirectionalMovement14(candles)).toEqual(calculateDirectionalMovement14(candles));
    expect(JSON.stringify(candles)).toBe(snapshot);
  });

  it('añadir un sufijo no cambia los resultados anteriores', () => {
    const candles = ramp(17);
    const prefix = calculateDirectionalMovement14(candles);
    const extended = calculateDirectionalMovement14([...candles, candle(150, 110, 125, 17)]);
    for (const key of ['tr', 'plusDm', 'minusDm', 'plusDi', 'minusDi'] as const) {
      expect(extended[key].slice(0, candles.length)).toEqual(prefix[key]);
    }
  });

  it('reutiliza CandleSchema/validación y solo incorpora la vela cuando cierra en asOf', () => {
    const candles = [...ramp(15), candle(117, 112, 114, 15)];
    expect(calculateDirectionalMovement14FromInput(validatedInput(candles, 15)))
      .toEqual(calculateDirectionalMovement14(ramp(15)));
    const result = calculateDirectionalMovement14FromInput(validatedInput(candles, 16));
    expectNumber(result.plusDi[15], 1300 / 31);
    expectNumber(result.minusDi[15], 200 / 31);
  });
});
