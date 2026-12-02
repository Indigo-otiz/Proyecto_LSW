import { finite, MonteCarloNumericError } from './numeric.js';

export interface Percentiles { readonly p5: number; readonly p50: number; readonly p95: number }
export interface HistogramBin {
  readonly lower: number; readonly upper: number; readonly upperInclusive: boolean; readonly count: number;
}
export interface DistributionSummary {
  readonly percentiles: Percentiles;
  readonly mean: number; readonly min: number; readonly max: number;
  readonly histogram: readonly HistogramBin[];
  readonly nonNegativeCount: number; readonly probabilityOfNonNegative: number;
  readonly samplingStandardError: number;
}

function sortedCopy(values: readonly number[]): number[] {
  if (values.length === 0) throw new RangeError('Empty distribution');
  return values.map(x => finite(x, 'sample')).sort((a, b) => a - b);
}

function interpolate(sorted: readonly number[], q: number): number {
  const h = (sorted.length - 1) * q;
  const low = sorted[Math.floor(h)]!;
  const high = sorted[Math.ceil(h)]!;
  const weight = h - Math.floor(h);
  return finite(low * (1 - weight) + high * weight, 'percentile');
}

export function percentiles(values: readonly number[]): Percentiles {
  const sorted = sortedCopy(values);
  return { p5: interpolate(sorted, 0.05), p50: interpolate(sorted, 0.5), p95: interpolate(sorted, 0.95) };
}

/** Constant data uses one closed interval; otherwise twenty half-open bins. */
export function summarizeDistribution(values: readonly number[]): DistributionSummary {
  const sorted = sortedCopy(values);
  const min = sorted[0]!;
  const max = sorted.at(-1)!;
  let mean = 0;
  let nonNegativeCount = 0;
  for (const value of values) {
    mean = finite(mean + value / values.length, 'mean');
    if (value >= 0) nonNegativeCount++;
  }
  const histogram: { lower: number; upper: number; upperInclusive: boolean; count: number }[] = [];
  if (min === max) histogram.push({ lower: min, upper: max, upperInclusive: true, count: values.length });
  else {
    const width = finite(finite(max - min, 'histogram.range') / 20, 'histogram.width');
    if (width === 0) throw new MonteCarloNumericError('histogram.width');
    for (let i = 0; i < 20; i++) {
      const lower = finite(i === 0 ? min : min + i * width, 'histogram.lower');
      const upper = finite(i === 19 ? max : min + (i + 1) * width, 'histogram.upper');
      if (upper <= lower) throw new MonteCarloNumericError('histogram.boundary');
      histogram.push({ lower, upper, upperInclusive: i === 19, count: 0 });
    }
    // Comparing actual reported boundaries avoids inconsistent binning at roundoff edges.
    let index = 0;
    for (const value of sorted) {
      while (index < 19 && value >= histogram[index]!.upper) index++;
      histogram[index]!.count++;
    }
  }
  const probabilityOfNonNegative = nonNegativeCount / values.length;
  return { percentiles: { p5: interpolate(sorted, 0.05), p50: interpolate(sorted, 0.5), p95: interpolate(sorted, 0.95) },
    mean, min, max, histogram, nonNegativeCount, probabilityOfNonNegative,
    samplingStandardError: Math.sqrt(probabilityOfNonNegative * (1 - probabilityOfNonNegative) / values.length) };
}
