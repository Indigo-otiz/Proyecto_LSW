import { selectClosedCandles, type IndicadoresInput } from './input.js';
import { calculateEma } from './movingAverages.js';

export type MacdCross = 'BULLISH' | 'BEARISH' | 'NONE';

/** Compara histogramas consecutivos; null significa que falta una observación válida. */
export function detectMacdCross(previous: number | null, current: number | null): MacdCross | null {
  if (previous === null || current === null || !Number.isFinite(previous) || !Number.isFinite(current)) {
    return null;
  }
  if (previous <= 0 && current > 0) return 'BULLISH';
  if (previous >= 0 && current < 0) return 'BEARISH';
  return 'NONE';
}

/** MACD rápida/lenta/señal (predeterminado 12/26/9) alineado con los cierres; cada EMA conserva su semilla SMA. */
export function calculateMacd(closes: readonly number[], fastPeriod = 12, slowPeriod = 26, signalPeriod = 9) {
  if (!(fastPeriod < slowPeriod)) throw new RangeError('La media rápida del MACD debe ser menor que la lenta.');
  const fast = calculateEma(closes, fastPeriod);
  const slow = calculateEma(closes, slowPeriod);
  const firstMacd = slowPeriod - 1;
  const macd = new Array<number | null>(closes.length).fill(null);
  const signal = new Array<number | null>(closes.length).fill(null);
  const histogram = new Array<number | null>(closes.length).fill(null);
  const crosses = new Array<MacdCross | null>(closes.length).fill(null);

  // El primer MACD está en el índice lenta-1 (25 con 12/26/9). No comprimir ni unir huecos de datos.
  const validMacd: number[] = [];
  for (let index = firstMacd; index < closes.length; index++) {
    const fastValue = fast[index]!;
    const slowValue = slow[index]!;
    if (fastValue === null || slowValue === null) break;
    const value = fastValue - slowValue;
    if (!Number.isFinite(value)) break;
    macd[index] = value;
    validMacd.push(value);
  }

  // La señal recibe solo MACD disponibles: con 12/26/9 su semilla ocupa los índices originales 25..33.
  const validSignal = calculateEma(validMacd, signalPeriod);
  for (let offset = 0; offset < validSignal.length; offset++) {
    const value = validSignal[offset]!;
    if (value === null) continue;
    const index = offset + firstMacd;
    signal[index] = value;
    const difference = validMacd[offset]! - value;
    if (!Number.isFinite(difference)) continue;
    histogram[index] = difference;
    crosses[index] = detectMacdCross(histogram[index - 1] ?? null, difference);
  }
  return { macd, signal, histogram, crosses };
}

/** Usa la entrada ya validada y el corte asOf existente, sin consumir velas futuras. */
export function calculateMacdFromInput(input: IndicadoresInput) {
  return calculateMacd(selectClosedCandles(input).map((bar) => bar.candle.close));
}
