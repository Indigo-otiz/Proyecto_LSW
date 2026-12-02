import type { Candle } from '@sixseven/contracts';
import { selectClosedCandles, type IndicadoresInput } from './input.js';
import { calculateSma } from './movingAverages.js';

/** Medias Wilder: semilla de los n cambios t1..n (14 por omisión); nunca sustituir huecos por ceros. */
function smoothWilder(values: readonly (number | null)[], period: number): Array<number | null> {
  const result = new Array<number | null>(values.length).fill(null);
  if (values.length < period + 1) return result;
  const seed = values.slice(1, period + 1);
  if (!seed.every((value): value is number => value !== null)) return result;
  let average = calculateSma(seed);
  if (average === null) return result;
  result[period] = average;
  for (let index = period + 1; index < values.length; index++) {
    const value = values[index]!;
    if (value === null) break;
    average = ((period - 1) * average + value) / period;
    if (!Number.isFinite(average)) break;
    result[index] = average;
  }
  return result;
}

/** Recibe velas validadas. TR/DM empiezan en t1; DI con periodo n en tn (n+1 velas; 15 con n=14). */
export function calculateDirectionalMovement(candles: readonly Candle[], period = 14) {
  if (!Number.isSafeInteger(period) || period < 2) {
    throw new RangeError('El periodo ADX debe ser un entero mayor o igual que 2.');
  }
  if (candles.some((candle) => ![candle.high, candle.low, candle.close].every(Number.isFinite))) {
    throw new RangeError('High, low y close deben ser números finitos.');
  }
  const tr = new Array<number | null>(candles.length).fill(null);
  const plusDm = new Array<number | null>(candles.length).fill(null);
  const minusDm = new Array<number | null>(candles.length).fill(null);
  const plusDi = new Array<number | null>(candles.length).fill(null);
  const minusDi = new Array<number | null>(candles.length).fill(null);

  for (let index = 1; index < candles.length; index++) {
    const previous = candles[index - 1]!;
    const current = candles[index]!;
    const up = current.high - previous.high;
    const down = previous.low - current.low;
    const range = Math.max(current.high - current.low,
      Math.abs(current.high - previous.close), Math.abs(current.low - previous.close));
    if (![up, down, range].every(Number.isFinite)) break;
    tr[index] = range;
    plusDm[index] = up > down && up > 0 ? up : 0;
    minusDm[index] = down > up && down > 0 ? down : 0;
  }

  const averageTr = smoothWilder(tr, period);
  const averagePlusDm = smoothWilder(plusDm, period);
  const averageMinusDm = smoothWilder(minusDm, period);
  for (let index = period; index < candles.length; index++) {
    const range = averageTr[index]!;
    const positive = averagePlusDm[index]!;
    const negative = averageMinusDm[index]!;
    if (range === null || positive === null || negative === null) break;
    const positiveDi = range === 0 ? 0 : 100 * (positive / range);
    const negativeDi = range === 0 ? 0 : 100 * (negative / range);
    if (!Number.isFinite(positiveDi) || !Number.isFinite(negativeDi)) break;
    plusDi[index] = positiveDi;
    minusDi[index] = negativeDi;
  }
  return { tr, plusDm, minusDm, plusDi, minusDi };
}

/** Movimiento direccional con periodo 14 (C04). */
export function calculateDirectionalMovement14(candles: readonly Candle[]) {
  return calculateDirectionalMovement(candles, 14);
}

/** Reutiliza la entrada validada con CandleSchema y el corte de velas cerradas. */
export function calculateDirectionalMovement14FromInput(input: IndicadoresInput) {
  return calculateDirectionalMovement14(selectClosedCandles(input).map((bar) => bar.candle));
}
