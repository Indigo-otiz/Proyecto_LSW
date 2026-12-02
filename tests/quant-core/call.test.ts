import { it, expect } from 'vitest';
import { generalCallPrice } from '../../projects/packages/quant-core/src/pricing/blackScholes.js';
import { pricingReferences, requestFor } from './fixtures.js';
import { expectClose, regularTolerance, deepCallTolerance } from './assertions.js';

it.each(pricingReferences.filter(x => x.T > 0 && x.sigma > 0))('V-BSP-5.1 independent Call reference $id', fixture => {
  const price = generalCallPrice(requestFor(fixture, 'CALL').valuation);
  expectClose(price, fixture.call, fixture.id === 'Call de cola profunda' ? deepCallTolerance : regularTolerance);
});
it('V-BSP-5.1 positive dividend yield changes the Call price', () => {
  const without = pricingReferences[0];
  const withDividends = pricingReferences.find(x => x.id === 'ATM con dividendos')!;
  expect(generalCallPrice(requestFor(withDividends).valuation)).toBeLessThan(generalCallPrice(requestFor(without).valuation));
});
