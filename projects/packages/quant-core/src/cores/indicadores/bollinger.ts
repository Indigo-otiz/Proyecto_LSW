import { selectClosedCandles, type IndicadoresInput } from './input.js';
import { calculateSma } from './movingAverages.js';

/** Bollinger con periodo n y multiplicador k (20/2 por omisión), desviación poblacional; calentamiento null. */
export function calculateBollinger(closes: readonly number[], period = 20, multiplier = 2) {
  if (!Number.isSafeInteger(period) || period < 2) {
    throw new RangeError('El periodo de Bollinger debe ser un entero mayor o igual que 2.');
  }
  if (!Number.isFinite(multiplier) || multiplier <= 0) {
    throw new RangeError('El multiplicador de Bollinger debe ser positivo y finito.');
  }
  if (closes.some((close) => !Number.isFinite(close) || close <= 0)) {
    throw new RangeError('Los cierres deben ser números positivos y finitos.');
  }
  const middle = new Array<number | null>(closes.length).fill(null);
  const sigma = new Array<number | null>(closes.length).fill(null);
  const upper = new Array<number | null>(closes.length).fill(null);
  const lower = new Array<number | null>(closes.length).fill(null);
  const percentB = new Array<number | null>(closes.length).fill(null);
  const bandwidth = new Array<number | null>(closes.length).fill(null);
  const bandwidthChange = new Array<number | null>(closes.length).fill(null);

  for (let index = period - 1; index < closes.length; index++) {
    const window = closes.slice(index - period + 1, index + 1);
    const mean = calculateSma(window);
    if (mean === null || mean <= 0) continue;
    // Dos pasos: media y luego distancias a esa media, con divisor poblacional n (20 por omisión).
    const variance = window.reduce((sum, close) => sum + (close - mean) ** 2, 0) / period;
    // Si los precios difieren, varianza cero señala pérdida numérica por subdesbordamiento.
    if (variance === 0 && window.some((close) => close !== window[0])) continue;
    const deviation = Math.sqrt(variance);
    const top = mean + multiplier * deviation;
    const bottom = mean - multiplier * deviation;
    const spread = top - bottom;
    // Bandas colapsadas: posición neutral y ancho cero, sin división entre cero.
    const position = spread === 0 ? 0.5 : (closes[index]! - bottom) / spread;
    const width = spread / mean;
    if (![deviation, top, bottom, position, width].every(Number.isFinite)) continue;

    middle[index] = mean;
    sigma[index] = deviation;
    upper[index] = top;
    lower[index] = bottom;
    percentB[index] = position;
    bandwidth[index] = width;
    const previousWidth = bandwidth[index - 1] ?? null;
    if (previousWidth !== null) bandwidthChange[index] = width - previousWidth;
  }
  return { middle, sigma, upper, lower, percentB, bandwidth, bandwidthChange };
}

/** Bollinger20/2 de C04. */
export function calculateBollinger20(closes: readonly number[]) {
  return calculateBollinger(closes, 20, 2);
}

/** Reutiliza la entrada validada y selecciona cierres de velas cerradas en asOf. */
export function calculateBollinger20FromInput(input: IndicadoresInput) {
  return calculateBollinger20(selectClosedCandles(input).map((bar) => bar.candle.close));
}
