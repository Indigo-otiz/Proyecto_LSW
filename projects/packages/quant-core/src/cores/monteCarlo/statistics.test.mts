import { describe, expect, it } from 'vitest';
import { MonteCarloNumericError } from './numeric.js';
import { percentiles, summarizeDistribution } from './statistics.js';

describe('MC-08/09/10/12 estadísticas', () => {
  it('interpolación independiente MC-09-A sin mutación', () => {
    const values = Object.freeze([40, 10, 0, 30, 20]);
    expect(percentiles(values)).toEqual({ p5: 2, p50: 20, p95: 38 });
    expect(values).toEqual([40, 10, 0, 30, 20]);
  });
  it.each([-1, 0, 7])('distribución constante%s conserva10000 datos', value => {
    const result = summarizeDistribution(Array<number>(10000).fill(value));
    expect(result.histogram).toEqual([{ lower: value, upper: value, upperInclusive: true, count: 10000 }]);
    expect(result.percentiles).toEqual({ p5: value, p50: value, p95: value });
    expect(result.probabilityOfNonNegative).toBe(value >= 0 ? 1 : 0);
    expect(result.samplingStandardError).toBe(0);
    expect(result.mean).toBeCloseTo(value, 10);
  });
  it('equilibrio cuenta; error binomial estimado separado', () => {
    const result = summarizeDistribution([-1, 0, 1, 2]);
    expect(result.nonNegativeCount).toBe(3);
    expect(result.probabilityOfNonNegative).toBe(0.75);
    expect(result.mean).toBe(0.5);
    expect(result.samplingStandardError).toBe(Math.sqrt(0.75 * 0.25 / 4));
  });
  it('veinte bins no duplican fronteras e incluyen el máximo', () => {
    const values = Array.from({ length: 10000 }, (_, i) => i % 21);
    const result = summarizeDistribution(values);
    expect(result.histogram).toHaveLength(20);
    expect(result.histogram.reduce((sum, bin) => sum + bin.count, 0)).toBe(10000);
    result.histogram.forEach(bin => {
      expect(bin.count).toBe(values.filter(x => x >= bin.lower &&
        (bin.upperInclusive ? x <= bin.upper : x < bin.upper)).length);
    });
    expect(result.histogram.at(-1)?.upper).toBe(20);
  });
  it.each([[NaN], [Infinity], [-Infinity], [-1e308, 1e308], [0, Number.MIN_VALUE]].map(values => ({ values })))(
    'rechaza datos/estadísticos no representables$values', ({ values }) => {
      expect(() => summarizeDistribution(values)).toThrow(MonteCarloNumericError);
    });
  it('rechaza distribución vacía', () => expect(() => percentiles([])).toThrow(RangeError));
});
