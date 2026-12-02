import { describe, expect, it } from 'vitest';
import { parseIndicadoresInput } from './input.js';
import { calculateMacd, calculateMacdFromInput, detectMacdCross } from './macd.js';

function expectNumber(actual: number | null | undefined, expected: number) {
  expect(actual).not.toBeNull();
  expect(actual).not.toBeUndefined();
  expect(Math.abs(actual! - expected)).toBeLessThanOrEqual(1e-10 + 1e-9 * Math.abs(expected));
}

function validatedInput(closes: readonly number[], closedBars = closes.length) {
  const start = Date.parse('2026-11-01T00:00:00Z');
  const cutoff = new Date(start + closedBars * 3_600_000).toISOString();
  return parseIndicadoresInput({
    symbol: 'AAPL', strategy: 'CASH_SECURED_PUT', timeframe: '1Hour',
    asOf: cutoff, evaluatedAt: cutoff, source: 'ALPACA',
    seriesSymbol: 'AAPL', seriesTimeframe: '1Hour',
    priceAdjustment: 'RAW', freshnessLimitSeconds: 3600,
    bars: closes.map((close, index) => {
      const timestamp = start + index * 3_600_000;
      return {
        candle: {
          timestamp: new Date(timestamp).toISOString(), time: timestamp / 1000,
          open: close, high: close + 1, low: close - 1, close, volume: 10,
        },
        closedAt: new Date(timestamp + 3_600_000).toISOString(),
      };
    }),
  });
}

describe('T06 / IND-05: calentamiento y alineación', () => {
  it.each([0, 1, 25, 26, 33, 34, 35])('serie constante de %s cierres', (length) => {
    const result = calculateMacd(Array(length).fill(100));
    expect(result.macd).toEqual(Array.from({ length }, (_, i) => i < 25 ? null : 0));
    expect(result.signal).toEqual(Array.from({ length }, (_, i) => i < 33 ? null : 0));
    expect(result.histogram).toEqual(Array.from({ length }, (_, i) => i < 33 ? null : 0));
    expect(result.crosses).toEqual(Array.from({ length }, (_, i) => i < 34 ? null : 'NONE'));
  });

  it('EMA12 conserva su semilla original, sin reiniciarse al empezar EMA26', () => {
    const closes = Array(26).fill(100);
    closes[11] = 113;
    // EMA12: semilla 100+13/12, seguida de 14 actualizaciones hacia 100.
    // EMA26: SMA de 25 cierres de 100 y uno de 113 = 100.5.
    expectNumber(calculateMacd(closes).macd[25], (13 / 12) * (11 / 13) ** 14 - 0.5);
  });

  it.each([1, -1])('rampa de pendiente %s: MACD constante igual a pendiente * 7', (slope) => {
    const result = calculateMacd(Array.from({ length: 40 }, (_, i) => 100 + slope * i));
    // En una rampa, EMA12 retrasa 5.5 pasos y EMA26 retrasa 12.5: diferencia 7.
    for (let i = 25; i < 40; i++) expectNumber(result.macd[i], slope * 7);
    for (let i = 33; i < 40; i++) {
      expectNumber(result.signal[i], slope * 7);
      expectNumber(result.histogram[i], 0);
    }
  });
});

describe('T06: oráculos independientes de EMA12, EMA26 y señal9', () => {
  it('la señal inicial es la SMA de nueve MACD, sin ceros de calentamiento', () => {
    const closes = [...Array(25).fill(100), ...Array(9).fill(113)];
    const result = calculateMacd(closes);
    // Rápida=113-13*(11/13)^(k+1); lenta parte de SMA26=100.5, no de 100.
    // Por tanto lenta=113-12.5*(25/27)^k desde ese primer 113.
    const expectedMacd = Array.from({ length: 9 }, (_, k) =>
      12.5 * (25 / 27) ** k - 13 * (11 / 13) ** (k + 1));
    const expectedSignal = expectedMacd.reduce((sum, value) => sum + value, 0) / 9;
    expectedMacd.forEach((value, k) => expectNumber(result.macd[k + 25], value));
    expectNumber(result.signal[33], expectedSignal);
    expectNumber(result.histogram[33], expectedMacd[8]! - expectedSignal);
    expect(result.crosses[33]).toBeNull();
  });

  it.each([1, -1])('salto de %s * 13 tras 34 cierres planos: ejemplo manual', (direction) => {
    const result = calculateMacd([...Array(34).fill(100), 100 + direction * 13]);
    expectNumber(result.macd[34], direction * 28 / 27);
    expectNumber(result.signal[34], direction * 28 / 135);
    expectNumber(result.histogram[34], direction * 112 / 135);
    expect(result.crosses[34]).toBe(direction === 1 ? 'BULLISH' : 'BEARISH');
  });

  it('después de un impulso aplica la recurrencia y detecta el cruce de retorno', () => {
    const result = calculateMacd([...Array(34).fill(100), 113, ...Array(14).fill(100)]);
    // Respuesta a un impulso: MACD(k)=2*(11/13)^k-(26/27)*(25/27)^k.
    // Señal(k) es la suma ponderada de esos impulsos con pesos (1/5)*(4/5)^(k-j).
    const impulse = (k: number) => 2 * (11 / 13) ** k - (26 / 27) * (25 / 27) ** k;
    const expectedHistograms: number[] = [];
    for (let k = 0; k <= 14; k++) {
      let signal = 0;
      for (let j = 0; j <= k; j++) signal += (1 / 5) * (4 / 5) ** (k - j) * impulse(j);
      const histogram = impulse(k) - signal;
      expectedHistograms.push(histogram);
      expectNumber(result.macd[k + 34], impulse(k));
      expectNumber(result.signal[k + 34], signal);
      expectNumber(result.histogram[k + 34], histogram);
      const previous = k === 0 ? 0 : expectedHistograms[k - 1]!;
      const expectedCross = previous <= 0 && histogram > 0 ? 'BULLISH'
        : previous >= 0 && histogram < 0 ? 'BEARISH' : 'NONE';
      expect(result.crosses[k + 34]).toBe(expectedCross);
    }
    expect(result.crosses).toContain('BEARISH');
  });
});

describe('T06: cruces exactos, sin tolerancia de clasificación', () => {
  it.each([
    [-1, 1, 'BULLISH'], [0, 1, 'BULLISH'], [1, -1, 'BEARISH'], [0, -1, 'BEARISH'],
    [-1, 0, 'NONE'], [1, 0, 'NONE'], [0, 0, 'NONE'], [1, 2, 'NONE'], [-1, -2, 'NONE'],
    [0, Number.EPSILON, 'BULLISH'], [0, -Number.EPSILON, 'BEARISH'],
  ] as const)('%s → %s produce %s', (previous, current, expected) => {
    expect(detectMacdCross(previous, current)).toBe(expected);
  });

  it.each([[null, null], [null, 1], [-1, null], [NaN, 1], [1, Infinity]] as const)(
    'sin dos valores finitos no hay cruce disponible: %s → %s', (previous, current) => {
      expect(detectMacdCross(previous, current)).toBeNull();
    },
  );
});

describe('T06: entradas, causalidad y ausencia de efectos', () => {
  it.each([NaN, Infinity, -Infinity])('rechaza un cierre no finito: %s', (value) => {
    expect(() => calculateMacd([...Array(34).fill(100), value])).toThrow(RangeError);
  });

  it('si la semilla desborda, devuelve indisponibilidad, sin NaN ni Infinity', () => {
    const result = calculateMacd(Array(35).fill(Number.MAX_VALUE));
    for (const values of Object.values(result)) expect(values).toEqual(Array(35).fill(null));
  });

  it('acepta una entrada congelada y produce resultados deterministas', () => {
    const closes = Object.freeze([...Array(34).fill(100), 113, 99, 101]);
    const snapshot = [...closes];
    expect(calculateMacd(closes)).toEqual(calculateMacd(closes));
    expect(closes).toEqual(snapshot);
  });

  it('añadir cierres posteriores no cambia ningún resultado del prefijo', () => {
    const closes = [...Array(34).fill(100), 113, 90, 110];
    const prefix = calculateMacd(closes);
    const extended = calculateMacd([...closes, 200, 50, 123]);
    for (const key of ['macd', 'signal', 'histogram', 'crosses'] as const) {
      expect(extended[key].slice(0, closes.length)).toEqual(prefix[key]);
    }
  });

  it('reutiliza Candle validado y excluye la vela abierta hasta alcanzar su closedAt', () => {
    const closes = [...Array(34).fill(100), 113];
    const before = calculateMacdFromInput(validatedInput(closes, 34));
    expect(before).toEqual(calculateMacd(Array(34).fill(100)));
    const after = calculateMacdFromInput(validatedInput(closes, 35));
    expectNumber(after.macd[34], 28 / 27);
    expect(after.crosses[34]).toBe('BULLISH');
  });
});
