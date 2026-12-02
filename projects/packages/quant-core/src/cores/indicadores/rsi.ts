import { calculateSma } from './movingAverages.js';
import { selectClosedCandles, type IndicadoresInput } from './input.js';

function rsiFromAverages(gain: number, loss: number): number | null {
  if (!Number.isFinite(gain) || !Number.isFinite(loss)) return null;
  if (gain === 0 && loss === 0) return 50;
  if (loss === 0) return 100;
  if (gain === 0) return 0;
  const relativeStrength = gain / loss;
  if (!Number.isFinite(relativeStrength)) return null;
  return 100 - 100 / (1 + relativeStrength);
}

/** RSI de Wilder con periodo n, alineado con los cierres: los primeros n resultados son null. */
export function calculateRsi(closes: readonly number[], period = 14): Array<number | null> {
  if (!Number.isSafeInteger(period) || period < 2) {
    throw new RangeError('El periodo RSI debe ser un entero mayor o igual que 2.');
  }
  if (closes.some((close) => !Number.isFinite(close))) {
    throw new RangeError('Los cierres deben ser números finitos.');
  }
  const PERIOD = period;
  const result = new Array<number | null>(closes.length).fill(null);
  if (closes.length <= PERIOD) return result;

  const gains: number[] = [];
  const losses: number[] = [];
  for (let index = 1; index <= PERIOD; index++) {
    const change = closes[index]! - closes[index - 1]!;
    if (!Number.isFinite(change)) return result;
    gains.push(Math.max(change, 0));
    losses.push(Math.max(-change, 0));
  }
  let averageGain = calculateSma(gains);
  let averageLoss = calculateSma(losses);
  if (averageGain === null || averageLoss === null) return result;

  for (let index = PERIOD; index < closes.length; index++) {
    if (index > PERIOD) {
      const change = closes[index]! - closes[index - 1]!;
      // Wilder conserva n-1 partes del promedio anterior (13 con n=14) y añade la variación actual.
      averageGain = ((PERIOD - 1) * averageGain + Math.max(change, 0)) / PERIOD;
      averageLoss = ((PERIOD - 1) * averageLoss + Math.max(-change, 0)) / PERIOD;
    }
    const rsi = rsiFromAverages(averageGain, averageLoss);
    if (rsi === null) break; // No fabricar valores si un cálculo desborda.
    result[index] = rsi;
  }
  return result;
}

/** RSI14 de Wilder, alineado con los cierres: los primeros 14 resultados son null. */
export function calculateRsi14(closes: readonly number[]): Array<number | null> {
  return calculateRsi(closes, 14);
}

/** Recibe el resultado de parseIndicadoresInput y excluye velas abiertas o futuras. */
export function calculateRsi14FromInput(input: IndicadoresInput): Array<number | null> {
  const closes = selectClosedCandles(input).map((bar) => bar.candle.close);
  return calculateRsi14(closes);
}
