import { describe, expect, it } from 'vitest';
import { calculateRsi14, calculateRsi14FromInput } from './rsi.js';
import { IndicadoresInputError, parseIndicadoresInput } from './input.js';

function expectRsi(actual: number | null | undefined, expected: number): void {
  if (typeof actual !== 'number') throw new Error('Se esperaba un RSI calculable.');
  expect(Math.abs(actual - expected)).toBeLessThanOrEqual(1e-10 + 1e-9 * Math.abs(expected));
}

// Catorce variaciones: siete subidas y siete bajadas, sin calcular el RSI del fixture.
function alternatingCloses(gain: number, loss: number): number[] {
  let price = 100;
  const closes = [price];
  for (let pair = 0; pair < 7; pair++) {
    closes.push(price += gain);
    closes.push(price -= loss);
  }
  return closes;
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

describe('T05 / IND-04: inicialización y casos cero', () => {
  it.each([0, 1, 14])('con %s cierres aún no existen 14 variaciones', (length) => {
    expect(calculateRsi14(Array(length).fill(100))).toEqual(Array(length).fill(null));
  });

  it.each([
    { direction: 1, expected: 100 },
    { direction: -1, expected: 0 },
    { direction: 0, expected: 50 },
  ])('serie monótona/plana: dirección $direction produce RSI $expected', ({ direction, expected }) => {
    const closes = Array.from({ length: 18 }, (_, index) => 100 + direction * index);
    const result = calculateRsi14(closes);
    expect(result).toHaveLength(closes.length);
    expect(result.slice(0, 14)).toEqual(Array(14).fill(null));
    expect(result.slice(14)).toEqual(Array(4).fill(expected));
  });

  it('la semilla usa los 14 cambios: G=L=1 produce RSI50 en el cierre15', () => {
    const result = calculateRsi14(alternatingCloses(2, 2));
    expect(result.slice(0, 14)).toEqual(Array(14).fill(null));
    expectRsi(result[14], 50);
  });

  it.each([{ change: 1, expected: 100 }, { change: -1, expected: 0 }])(
    'después de una serie plana, cambio $change produce $expected', ({ change, expected }) => {
      expectRsi(calculateRsi14([...Array(15).fill(100), 100 + change])[15], expected);
    },
  );
});

describe('T05: suavizado Wilder y oráculos manuales', () => {
  it('conserva el promedio anterior, sin sustituirlo por una SMA móvil', () => {
    const closes = [...alternatingCloses(2, 2), 102, 100, 100];
    const result = calculateRsi14(closes);
    // Inicial G=L=1. Después:15/14 y13/14; luego195/196 y197/196.
    expectRsi(result[14], 50);
    expectRsi(result[15], 375 / 7);
    expectRsi(result[16], 4875 / 98);
    // Una variación cero reduce ambos promedios en la misma proporción.
    expectRsi(result[17], 4875 / 98);
  });

  it.each([{ direction: 1, expected: 260 / 3 }, { direction: -1, expected: 40 / 3 }])(
    'sale correctamente del extremo cuando cambia la dirección $direction', ({ direction, expected }) => {
      const closes = Array.from({ length: 15 }, (_, index) => 100 + direction * index);
      closes.push(closes[14]! - 2 * direction);
      expectRsi(calculateRsi14(closes)[15], expected);
    },
  );

  it.each([
    { gain: 6, loss: 14, expected: 30 },
    { gain: 7, loss: 13, expected: 35 },
    { gain: 8, loss: 12, expected: 40 },
    { gain: 12, loss: 8, expected: 60 },
    { gain: 13, loss: 7, expected: 65 },
    { gain: 14, loss: 6, expected: 70 },
  ])('comprueba el entorno de 35/65 sin recortar valores: RSI $expected', ({ gain, loss, expected }) => {
    // Sumas7*gain y7*loss; medias gain/2 y loss/2; RSI conocido del fixture.
    expectRsi(calculateRsi14(alternatingCloses(gain, loss))[14], expected);
  });
});

describe('T05: entrada existente, causalidad y errores', () => {
  it('usa las velas validadas y no incorpora una vela cuyo cierre supera asOf', () => {
    const closes = alternatingCloses(2, 2);
    const before = calculateRsi14FromInput(validatedInput(closes));
    const withFuture = calculateRsi14FromInput(validatedInput([...closes, 200], 15));
    expect(withFuture).toEqual(before);
    expect(withFuture).toHaveLength(15);
    expectRsi(withFuture[14], 50);
    // Al avanzar el corte e incluir esa nueva vela, su subida sí modifica el RSI.
    expect(calculateRsi14FromInput(validatedInput([...closes, 200]))[15]).toBeGreaterThan(50);
  });

  it('respeta las validaciones existentes de Candle sin crear otro contrato', () => {
    expect(() => validatedInput([...Array(14).fill(100), 0])).toThrow(IndicadoresInputError);
  });

  it('un sufijo finito no cambia el prefijo RSI ya calculado', () => {
    const closes = [...alternatingCloses(2, 2), 102, 100, 100, 104, 103];
    const full = calculateRsi14(closes);
    for (let length = 15; length <= closes.length; length++) {
      expect(calculateRsi14(closes.slice(0, length))).toEqual(full.slice(0, length));
    }
  });

  it.each([NaN, Infinity, -Infinity])('rechaza un cierre no finito %s', (value) => {
    expect(() => calculateRsi14([100, value])).toThrow(RangeError);
  });

  it('una semilla que desborda queda no disponible sin NaN ni valores inventados', () => {
    const closes = Array.from({ length: 15 }, (_, index) => index % 2 === 0 ? 1 : Number.MAX_VALUE);
    expect(calculateRsi14(closes)).toEqual(Array(15).fill(null));
  });

  it('acepta una serie congelada y devuelve lo mismo al repetir, sin modificarla', () => {
    const closes = Object.freeze([...alternatingCloses(2, 2), 102, 100]);
    const original = [...closes];
    expect(calculateRsi14(closes)).toEqual(calculateRsi14(closes));
    expect(closes).toEqual(original);
  });
});
