import type { Candle } from '@sixseven/contracts';
import { describe, expect, it } from 'vitest';
import { calculateAdx14, calculateAdx14FromInput, calculateDx } from './adx.js';
import { parseIndicadoresInput } from './input.js';

function candle(price: number, index: number, range = 2): Candle {
  const timestamp = Date.parse('2026-11-01T00:00:00Z') + index * 3_600_000;
  return { high: price + range / 2, low: price - range / 2, close: price, open: price,
    volume: 10, timestamp: new Date(timestamp).toISOString(), time: timestamp / 1000 };
}

function ramp(length: number, direction = 1) {
  return Array.from({ length }, (_, i) => candle(100 + direction * i, i));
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
    symbol: 'AAPL', strategy: 'COVERED_CALL', timeframe: '1Hour',
    asOf: cutoff, evaluatedAt: cutoff, source: 'ALPACA',
    seriesSymbol: 'AAPL', seriesTimeframe: '1Hour', priceAdjustment: 'RAW', freshnessLimitSeconds: 3600,
    bars: candles.map((bar) => ({ candle: bar,
      closedAt: new Date(Date.parse(bar.timestamp) + 3_600_000).toISOString() })),
  });
}

describe('T08 / IND-06: DX desde los DI', () => {
  it.each([
    [50, 0, 100], [0, 50, 100], [30, 10, 50], [10, 30, 50],
    [20, 20, 0], [0, 0, 0], [40, 10, 60],
  ])('+DI=%s, -DI=%s produce DX=%s', (positive, negative, expected) => {
    expectNumber(calculateDx(positive!, negative!), expected!);
  });

  it.each([[null, null], [null, 0], [0, null], [NaN, 10], [10, Infinity], [-Infinity, 10]] as const)(
    'DI no disponibles/no finitos: %s, %s no se convierten en DX cero', (positive, negative) => {
      expect(calculateDx(positive, negative)).toBeNull();
    },
  );

  it('no oculta desbordamiento de la suma de DI', () => {
    expect(calculateDx(Number.MAX_VALUE, Number.MAX_VALUE)).toBeNull();
  });
});

describe('T08: ventanas mínimas y fuerza sin dirección', () => {
  it.each([0, 1, 14, 15, 26, 27, 28, 29])('alinea DX/ADX con %s velas', (length) => {
    const result = calculateAdx14(ramp(length));
    expect(result.dx).toEqual(Array.from({ length }, (_, i) => i < 14 ? null : 100));
    expect(result.adx).toEqual(Array.from({ length }, (_, i) => i < 27 ? null : 100));
  });

  it('subidas y bajadas simétricas intercambian DI, conservando DX y ADX100', () => {
    const up = calculateAdx14(ramp(35));
    const down = calculateAdx14(ramp(35, -1));
    expect(up.plusDi).toEqual(down.minusDi);
    expect(up.minusDi).toEqual(down.plusDi);
    expect(up.dx).toEqual(down.dx);
    expect(up.adx).toEqual(down.adx);
    expect(down.adx.slice(27)).toEqual(Array(8).fill(100));
  });

  it.each([0, 2])('velas idénticas con rango %s producen DX0 y ADX0', (range) => {
    const result = calculateAdx14(Array.from({ length: 30 }, (_, i) => candle(100, i, range)));
    expect(result.dx.slice(14)).toEqual(Array(16).fill(0));
    expect(result.adx.slice(27)).toEqual(Array(3).fill(0));
  });

  it('empates positivos de DM mantienen DX0 y ADX0 aunque el rango se amplíe', () => {
    const candles = Array.from({ length: 30 }, (_, i) => candle(100, i, 2 + 2 * i));
    const result = calculateAdx14(candles);
    expect(result.plusDm.slice(1)).toEqual(Array(29).fill(0));
    expect(result.minusDm.slice(1)).toEqual(Array(29).fill(0));
    expect(result.dx.slice(14)).toEqual(Array(16).fill(0));
    expect(result.adx.slice(27)).toEqual(Array(3).fill(0));
  });
});

describe('T08: oráculos independientes de semilla y recurrencia', () => {
  it('con 28 velas alcistas y una bajista, usa Wilder, no una nueva media móvil', () => {
    const result = calculateAdx14([...ramp(28), candle(126, 28)]);
    // Antes del retroceso: +DM medio=1,-DM medio=0,TR medio=2,ADX100.
    // Después: +DM=13/14,-DM=1/14; DX=100*(12/14)=600/7.
    // ADX=(13*100+600/7)/14=4850/49.
    expectNumber(result.adx[27], 100);
    expectNumber(result.dx[28], 600 / 7);
    expectNumber(result.adx[28], 4850 / 49);
  });

  it('promedia exactamente DX de t14..27 y conserva memoria en los siguientes pasos', () => {
    const candles = Array.from({ length: 35 }, (_, i) => candle(i <= 14 ? 100 + i : 128 - i, i));
    const result = calculateAdx14(candles);
    const decay = 13 / 14;
    // Tras k retrocesos: medias +DM=decay^k, -DM=1-decay^k, TR=2.
    // Estos valores cerrados son independientes de las funciones productivas.
    const expectedDx = Array.from({ length: 21 }, (_, k) => 100 * Math.abs(2 * decay ** k - 1));
    const seed = expectedDx.slice(0, 14).reduce((sum, value) => sum + value, 0) / 14;
    for (let k = 0; k <= 20; k++) {
      expectNumber(result.plusDi[14 + k], 50 * decay ** k);
      expectNumber(result.minusDi[14 + k], 50 * (1 - decay ** k));
      expectNumber(result.dx[14 + k], expectedDx[k]!);
      if (k < 13) continue;
      // Forma expandida de Wilder: semilla decaída más aportes ponderados posteriores.
      let expectedAdx = decay ** (k - 13) * seed;
      for (let j = 14; j <= k; j++) expectedAdx += decay ** (k - j) * expectedDx[j]! / 14;
      expectNumber(result.adx[14 + k], expectedAdx);
    }
    expect(result.adx.slice(0, 27)).toEqual(Array(27).fill(null));
  });
});

describe('T08: causalidad, contratos y límites numéricos', () => {
  it('hereda la validación numérica de T07', () => {
    expect(() => calculateAdx14([{ ...candle(100, 0), close: NaN }])).toThrow(RangeError);
  });

  it('una semilla TR desbordada no se transforma en DX/ADX0', () => {
    const candles = Array.from({ length: 30 }, (_, i) => ({ ...candle(100, i), high: Number.MAX_VALUE, low: 1 }));
    const result = calculateAdx14(candles);
    expect(result.dx).toEqual(Array(30).fill(null));
    expect(result.adx).toEqual(Array(30).fill(null));
  });

  it('una pérdida posterior de disponibilidad conserva el ADX previo y deja null después', () => {
    const candles = Array.from({ length: 28 }, (_, i) => ({ ...candle(100, i), high: 1e307, low: 1 }));
    candles.push({ ...candle(100, 28), high: Number.MAX_VALUE, low: 1 });
    const result = calculateAdx14(candles);
    expectNumber(result.dx[27], 0);
    expectNumber(result.adx[27], 0);
    expect(result.dx[28]).toBeNull();
    expect(result.adx[28]).toBeNull();
  });

  it('es determinista con velas profundamente congeladas', () => {
    const candles = Object.freeze(ramp(32).map((bar) => Object.freeze(bar)));
    const snapshot = JSON.stringify(candles);
    expect(calculateAdx14(candles)).toEqual(calculateAdx14(candles));
    expect(JSON.stringify(candles)).toBe(snapshot);
  });

  it('un sufijo futuro no modifica DX ni ADX anteriores', () => {
    const candles = ramp(29);
    const prefix = calculateAdx14(candles);
    const extended = calculateAdx14([...candles, candle(90, 29), candle(140, 30)]);
    expect(extended.dx.slice(0, 29)).toEqual(prefix.dx);
    expect(extended.adx.slice(0, 29)).toEqual(prefix.adx);
  });

  it('reutiliza la entrada validada y asOf: la vela28 habilita ADX, la29 actualiza Wilder', () => {
    const candles = [...ramp(28), candle(126, 28)];
    const before = calculateAdx14FromInput(validatedInput(candles, 27));
    expect(before.adx).toEqual(Array(27).fill(null));
    const initial = calculateAdx14FromInput(validatedInput(candles, 28));
    expect(initial).toEqual(calculateAdx14(ramp(28)));
    expectNumber(initial.adx[27], 100);
    const updated = calculateAdx14FromInput(validatedInput(candles, 29));
    expectNumber(updated.adx[28], 4850 / 49);
  });
});
