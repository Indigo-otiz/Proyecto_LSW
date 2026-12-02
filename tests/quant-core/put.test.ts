import { it } from 'vitest';
import { generalPutPrice } from '../../projects/packages/quant-core/src/pricing/blackScholes.js';
import { pricingReferences, requestFor } from './fixtures.js';
import { expectClose } from './assertions.js';

it.each(pricingReferences.filter(x => x.T > 0 && x.sigma > 0))('V-BSP-6.1 independent Put reference $id', fixture => {
  expectClose(generalPutPrice(requestFor(fixture, 'PUT').valuation), fixture.put);
});
