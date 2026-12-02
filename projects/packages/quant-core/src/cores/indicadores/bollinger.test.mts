import { describe, expect, it } from 'vitest';
import { calculateBollinger20, calculateBollinger20FromInput } from './bollinger.js';
import { parseIndicadoresInput } from './input.js';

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
    seriesSymbol: 'AAPL', seriesTimeframe: '1Hour', priceAdjustment: 'RAW', freshnessLimitSeconds: 3600,
    bars: closes.map((close, index) => {
      const timestamp = start + index * 3_600_000;
      return { candle: { timestamp: new Date(timestamp).toISOString(), time: timestamp / 1000,
        open: close, high: close + 1, low: close - 1, close, volume: 10 },
        closedAt: new Date(timestamp + 3_600_000).toISOString() };
    }),
  });
}

describe('T09 / IND-07: ventanas y sigma cero', () => {
  it.each([0, 1, 19, 20, 21])('con %s cierres constantes respeta calentamiento y alineación', (length) => {
    const result = calculateBollinger20(Array(length).fill(100));
    for (const key of ['middle', 'upper', 'lower'] as const) {
      expect(result[key]).toEqual(Array.from({ length }, (_, i) => i < 19 ? null : 100));
    }
    for (const key of ['sigma', 'bandwidth'] as const) {
      expect(result[key]).toEqual(Array.from({ length }, (_, i) => i < 19 ? null : 0));
    }
    expect(result.percentB).toEqual(Array.from({ length }, (_, i) => i < 19 ? null : 0.5));
    expect(result.bandwidthChange).toEqual(Array.from({ length }, (_, i) => i < 20 ? null : 0));
  });

  it('acepta precios positivos diminutos sin dividir entre cero', () => {
    const result = calculateBollinger20(Array(20).fill(Number.MIN_VALUE));
    expect(result.middle[19]).toBe(Number.MIN_VALUE);
    expect(result.sigma[19]).toBe(0);
    expect(result.percentB[19]).toBe(0.5);
    expect(result.bandwidth[19]).toBe(0);
  });
});

describe('T09: oráculos independientes de media, dispersión y posición', () => {
  it.each([1, -1])('diez cierres a cada lado de 100, último lado %s: sigma poblacional1', (direction) => {
    const closes = [...Array(10).fill(100 - direction), ...Array(10).fill(100 + direction)];
    const result = calculateBollinger20(closes);
    expectNumber(result.middle[19], 100);
    expectNumber(result.sigma[19], 1); // 20 diferencias cuadradas de 1, divididas entre 20.
    expectNumber(result.upper[19], 102);
    expectNumber(result.lower[19], 98);
    expectNumber(result.percentB[19], direction === 1 ? 0.75 : 0.25);
    expectNumber(result.bandwidth[19], 0.04);
  });

  it('ventanas 1..20 y 2..21: usa SMA móvil y varianza399/12 en ambas', () => {
    const result = calculateBollinger20(Array.from({ length: 21 }, (_, i) => i + 1));
    const sigma = Math.sqrt(399 / 12); // Varianza poblacional de 20 enteros consecutivos.
    expectNumber(result.middle[19], 10.5);
    expectNumber(result.middle[20], 11.5);
    for (const i of [19, 20]) {
      expectNumber(result.sigma[i], sigma);
      expectNumber(result.upper[i], i - 8.5 + 2 * sigma);
      expectNumber(result.lower[i], i - 8.5 - 2 * sigma);
      expectNumber(result.percentB[i], 0.5 + 9.5 / (4 * sigma));
    }
    expectNumber(result.bandwidth[19], 4 * sigma / 10.5);
    expectNumber(result.bandwidth[20], 4 * sigma / 11.5);
    expectNumber(result.bandwidthChange[20], 4 * sigma * (1 / 11.5 - 1 / 10.5));
  });

  it.each([1, -1])('tocar una banda produce percentB exacto %s, sin clasificar estrategia', (direction) => {
    const result = calculateBollinger20([...Array(16).fill(100), ...Array(4).fill(100 + 5 * direction)]);
    // Media100±1, varianza4, sigma2. El último cierre coincide con la banda correspondiente.
    expectNumber(result.middle[19], 100 + direction);
    expectNumber(result.sigma[19], 2);
    expectNumber(result.percentB[19], direction === 1 ? 1 : 0);
  });

  it.each([1, -1])('percentB fuera de las bandas no se recorta: dirección %s', (direction) => {
    const result = calculateBollinger20([...Array(19).fill(100), 100 + 5 * direction]);
    // Media100±1/4, sigma=sqrt(19)/4; el único extremo excede la banda.
    expectNumber(result.sigma[19], Math.sqrt(19) / 4);
    expectNumber(result.percentB[19], 0.5 + direction * Math.sqrt(19) / 4);
    if (direction === 1) expect(result.percentB[19]).toBeGreaterThan(1);
    else expect(result.percentB[19]).toBeLessThan(0);
  });

  it('conserva una banda inferior negativa: no es un precio de entrada', () => {
    const result = calculateBollinger20([...Array(19).fill(1), 100]);
    const mean = 119 / 20;
    const sigma = 99 * Math.sqrt(19) / 20;
    expectNumber(result.lower[19], mean - 2 * sigma);
    expect(result.lower[19]).toBeLessThan(0);
  });
});

describe('T09: expansión, contracción e igualdad del ancho normalizado', () => {
  it('sustituir el primer99 por103 amplía el ancho: media100.2 y varianza1.36', () => {
    const result = calculateBollinger20([...Array(10).fill(99), ...Array(10).fill(101), 103]);
    expectNumber(result.middle[20], 501 / 5);
    expectNumber(result.sigma[20], Math.sqrt(34) / 5);
    expectNumber(result.bandwidth[20], 4 * Math.sqrt(34) / 501);
    expectNumber(result.bandwidthChange[20], 4 * Math.sqrt(34) / 501 - 0.04);
    expect(result.bandwidthChange[20]).toBeGreaterThan(0);
  });

  it('el regreso a una ventana plana contrae las bandas', () => {
    const result = calculateBollinger20([...Array(10).fill(99), ...Array(30).fill(101)]);
    expect(result.bandwidthChange[29]).toBeLessThan(0);
    expect(result.bandwidth[29]).toBe(0);
    expect(result.bandwidthChange[30]).toBe(0);
  });

  it('una ventana alternante sin cambio de dispersión/media conserva el ancho', () => {
    const result = calculateBollinger20(Array.from({ length: 21 }, (_, i) => i % 2 === 0 ? 99 : 101));
    expectNumber(result.bandwidth[19], 0.04);
    expectNumber(result.bandwidth[20], 0.04);
    expect(result.bandwidthChange[20]).toBe(0);
  });
});

describe('T09: validación, errores numéricos y causalidad', () => {
  it.each([NaN, Infinity, -Infinity, 0, -1])('rechaza cierre inválido %s', (value) => {
    expect(() => calculateBollinger20([...Array(19).fill(100), value])).toThrow(RangeError);
  });

  it('una suma de precios desbordada deja todas las métricas no disponibles', () => {
    const result = calculateBollinger20(Array(20).fill(Number.MAX_VALUE));
    for (const values of Object.values(result)) expect(values).toEqual(Array(20).fill(null));
  });

  it('si la varianza desborda no publica resultados parciales; se recupera al salir de la ventana', () => {
    const result = calculateBollinger20([...Array(20).fill(100), 1e200, ...Array(21).fill(100)]);
    for (const values of Object.values(result)) expect(values.slice(20, 40)).toEqual(Array(20).fill(null));
    expect(result.middle[40]).toBe(100);
    expect(result.sigma[40]).toBe(0);
    expect(result.percentB[40]).toBe(0.5);
    expect(result.bandwidthChange[40]).toBeNull(); // No unir anchos separados por indisponibilidad.
    expect(result.bandwidthChange[41]).toBe(0);
  });

  it('no muta una entrada congelada y produce resultados deterministas', () => {
    const closes = Object.freeze(Array.from({ length: 25 }, (_, i) => 100 + i));
    const snapshot = [...closes];
    expect(calculateBollinger20(closes)).toEqual(calculateBollinger20(closes));
    expect(closes).toEqual(snapshot);
  });

  it('un sufijo posterior no modifica ninguna métrica anterior', () => {
    const closes = Array.from({ length: 25 }, (_, i) => 100 + i);
    const prefix = calculateBollinger20(closes);
    const extended = calculateBollinger20([...closes, 300, 50]);
    for (const key of Object.keys(prefix) as Array<keyof typeof prefix>) {
      expect(extended[key].slice(0, 25)).toEqual(prefix[key]);
    }
  });

  it('reutiliza CandleSchema y asOf: las velas20/21 habilitan bandas/cambio de ancho', () => {
    const closes = [...Array(10).fill(99), ...Array(10).fill(101), 103];
    const before = calculateBollinger20FromInput(validatedInput(closes, 19));
    expect(before.middle).toEqual(Array(19).fill(null));
    const initial = calculateBollinger20FromInput(validatedInput(closes, 20));
    expect(initial).toEqual(calculateBollinger20(closes.slice(0, 20)));
    expectNumber(initial.upper[19], 102);
    expect(initial.bandwidthChange[19]).toBeNull();
    const updated = calculateBollinger20FromInput(validatedInput(closes, 21));
    expectNumber(updated.bandwidthChange[20], 4 * Math.sqrt(34) / 501 - 0.04);
  });
});
