import { it, expect } from 'vitest';
import { DomainFailureSchema } from '@sixseven/contracts/common';
import { normalPdf, normalLogPdf } from '../../../projects/packages/quant-core/src/math/normalPdf.js';
import { normalCdf, normalLogCdf } from '../../../projects/packages/quant-core/src/math/normalCdf.js';
import { pdfReferences, logPdf40, logCdfMinus40 } from './fixtures.js';
import { cdfReferences } from '../fixtures.js';
import { expectClose } from './assertions.js';

it.each(pdfReferences)('V-BSG-2.2 independent density at $x', row => {
  expectClose(normalPdf(row.x), row.expected, row);
  expect(normalPdf(row.x)).toBeGreaterThanOrEqual(0);
  expect(normalPdf(row.x)).toBe(normalPdf(-row.x));
});
it('V-BSG-2.2 isolated phi40/CDF(-40) zero retain finite log-values for weighted products', () => {
  expect(normalPdf(40)).toBe(0);
  expect(normalCdf(-40)).toBe(0);
  expectClose(normalLogPdf(40), logPdf40, { abs: 1e-10, rel: 0 });
  expectClose(normalLogCdf(-40), logCdfMinus40, { abs: 1e-10, rel: 0 });
  expectClose(normalLogPdf(-40), logPdf40, { abs: 1e-10, rel: 0 });
});
it.each(cdfReferences)('V-BSG-2.2 log-CDF reuses normal coefficients at $x', row => {
  expectClose(Math.exp(normalLogCdf(row.x)), row.expected, { abs: row.abs, rel: row.rel });
});
it('V-BSG-2.2 finite extreme tails and infinities retain their internal limits', () => {
  for (const x of [Number.MAX_VALUE, Infinity]) {
    expect(normalPdf(x)).toBe(0);
    expect(normalLogPdf(x)).toBe(-Infinity);
    expect(normalLogCdf(x)).toBe(0);
    expect(normalLogCdf(-x)).toBe(-Infinity);
  }
});
it.each([normalPdf, normalLogPdf, normalLogCdf])('V-BSG-2.2 NaN is an invariant failure in %s', fn => {
  let error: unknown;
  try { fn(NaN); } catch (caught) { error = caught; }
  expect(DomainFailureSchema.parse(error)).toEqual({ category: 'INTERNAL', reasonCode: 'NUMERICAL_INVARIANT_FAILED' });
});
