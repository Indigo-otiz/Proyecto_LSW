import type { Candle } from '@sixseven/contracts';
import { calculateDirectionalMovement } from './directionalMovement.js';
import { selectClosedCandles, type IndicadoresInput } from './input.js';
import { calculateSma } from './movingAverages.js';

/** Desequilibrio direccional en escala 0..100; ausencia y cero son distintos. */
export function calculateDx(plusDi: number | null, minusDi: number | null): number | null {
  if (plusDi === null || minusDi === null || !Number.isFinite(plusDi) || !Number.isFinite(minusDi)) {
    return null;
  }
  const total = plusDi + minusDi;
  if (!Number.isFinite(total)) return null;
  if (total === 0) return 0;
  const dx = 100 * (Math.abs(plusDi - minusDi) / total);
  return Number.isFinite(dx) ? dx : null;
}

/** Reutiliza T07; con periodo n, DX desde tn y ADX desde t(2n-1) (t14 y t27 con n=14), alineados con las velas. */
export function calculateAdx(candles: readonly Candle[], period = 14) {
  const directional = calculateDirectionalMovement(candles, period);
  const dx = directional.plusDi.map((positive, index) =>
    calculateDx(positive, directional.minusDi[index]!));
  const adx = new Array<number | null>(candles.length).fill(null);
  if (candles.length >= 2 * period) {
    const seed = dx.slice(period, 2 * period);
    if (seed.every((value): value is number => value !== null)) {
      let average = calculateSma(seed);
      if (average !== null) {
        adx[2 * period - 1] = average;
        for (let index = 2 * period; index < candles.length; index++) {
          const value = dx[index]!;
          if (value === null) break;
          average = ((period - 1) * average + value) / period;
          if (!Number.isFinite(average)) break;
          adx[index] = average;
        }
      }
    }
  }
  return { ...directional, dx, adx };
}

/** ADX14 de C04: DX desde t14 y ADX desde t27. */
export function calculateAdx14(candles: readonly Candle[]) {
  return calculateAdx(candles, 14);
}

/** Recibe la entrada validada y conserva el corte histórico existente. */
export function calculateAdx14FromInput(input: IndicadoresInput) {
  return calculateAdx14(selectClosedCandles(input).map((bar) => bar.candle));
}
