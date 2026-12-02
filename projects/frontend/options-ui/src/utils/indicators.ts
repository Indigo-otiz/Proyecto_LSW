import type { Candle } from '@sixseven/contracts';

export interface LinePoint {
  time: string | number;
  value: number;
}

export interface BollingerBandsSeries {
  upper: LinePoint[];
  middle: LinePoint[];
  lower: LinePoint[];
}

export interface EmaSeriesSet {
  ema20: LinePoint[];
  ema50: LinePoint[];
}

/**
 * Calcula EMA para una serie de velas sobre el precio de cierre.
 * Reutilizado de la lógica canónica del proyecto previo.
 */
export function calcEMA(
  items: readonly { time: string | number; close: number }[],
  period: number,
): LinePoint[] {
  if (items.length < period || period <= 0) return [];
  const k = 2 / (period + 1);
  const out: LinePoint[] = [];

  let prev = items.slice(0, period).reduce((acc, c) => acc + c.close, 0) / period;
  out.push({ time: items[period - 1]!.time, value: prev });

  for (let i = period; i < items.length; i++) {
    prev = items[i]!.close * k + prev * (1 - k);
    out.push({ time: items[i]!.time, value: prev });
  }

  return out;
}

/**
 * Calcula Bandas de Bollinger (SMA 20 ± 2 desviaciones estándar) sobre el precio de cierre.
 */
export function calcBollingerBands(
  items: readonly { time: string | number; close: number }[],
  period = 20,
  mult = 2,
): BollingerBandsSeries {
  const upper: LinePoint[] = [];
  const middle: LinePoint[] = [];
  const lower: LinePoint[] = [];

  if (items.length < period) {
    return { upper, middle, lower };
  }

  for (let i = period - 1; i < items.length; i++) {
    const slice = items.slice(i - period + 1, i + 1);
    const mean = slice.reduce((sum, c) => sum + c.close, 0) / period;
    const variance = slice.reduce((acc, c) => acc + (c.close - mean) ** 2, 0) / period;
    const stdDev = variance ** 0.5;

    const time = items[i]!.time;
    upper.push({ time, value: mean + mult * stdDev });
    middle.push({ time, value: mean });
    lower.push({ time, value: mean - mult * stdDev });
  }

  return { upper, middle, lower };
}

/** Extrae la fecha YYYY-MM-DD de una vela (compatible con timestamp ISO o unix seconds). */
export function candleToDateString(candle: Candle): string {
  if (candle.timestamp) {
    return candle.timestamp.slice(0, 10);
  }
  if (typeof candle.time === 'number') {
    return new Date(candle.time * 1000).toISOString().slice(0, 10);
  }
  return '';
}

/**
 * Filtra velas en memoria según un rango de fechas [startDate, endDate] (formato YYYY-MM-DD).
 */
export function filterCandlesByDate(
  candles: readonly Candle[],
  startDate?: string,
  endDate?: string,
): Candle[] {
  if (!startDate && !endDate) return [...candles];
  return candles.filter((c) => {
    const d = candleToDateString(c);
    if (!d) return true;
    if (startDate && d < startDate) return false;
    if (endDate && d > endDate) return false;
    return true;
  });
}

/**
 * Calcula la fecha de inicio según un preset ('1M', '3M', '6M', '1A', 'ALL') respecto a una fecha base (ISO o hoy).
 */
export function getStartDateForPreset(
  preset: '1M' | '3M' | '6M' | '1A' | 'ALL',
  baseDate = new Date(),
): string | undefined {
  if (preset === 'ALL') return undefined;
  const target = new Date(baseDate);
  switch (preset) {
    case '1M':
      target.setMonth(target.getMonth() - 1);
      break;
    case '3M':
      target.setMonth(target.getMonth() - 3);
      break;
    case '6M':
      target.setMonth(target.getMonth() - 6);
      break;
    case '1A':
      target.setFullYear(target.getFullYear() - 1);
      break;
  }
  return target.toISOString().slice(0, 10);
}
