import { it, expect, vi, afterEach } from 'vitest';
import { PricingResultSchema } from '@sixseven/contracts/quant';
import { expiryPrice, zeroVolatilityPrice } from '../../projects/packages/quant-core/src/pricing/blackScholes.js';
import { pricingReferences, rangeReferences, requestFor } from './fixtures.js';
import { expectClose } from './assertions.js';
afterEach(() => vi.restoreAllMocks());

it.each(pricingReferences.filter(x => x.T === 0).flatMap(fixture => (['CALL', 'PUT'] as const).map(type => ({ fixture, type }))))
  ('V-BSP-4.1 intrinsic at expiry $fixture.id $type', ({ fixture, type }) => {
    const input = requestFor(fixture, type).valuation;
    const exp = vi.spyOn(Math, 'exp'); const log = vi.spyOn(Math, 'log'); const sqrt = vi.spyOn(Math, 'sqrt');
    expectClose(expiryPrice(input), type === 'CALL' ? fixture.call : fixture.put);
    expect(exp).not.toHaveBeenCalled(); expect(log).not.toHaveBeenCalled(); expect(sqrt).not.toHaveBeenCalled();
  });
it('V-BSP-4.1 expiry wins when zero volatility and extreme finite rate coexist', () => {
  const fixture = rangeReferences.find(x => x.id === 'P-EXP-EXTREME')!;
  for (const type of fixture.types) {
    const input = requestFor(fixture, type).valuation;
    const exp = vi.spyOn(Math, 'exp');
    expectClose(expiryPrice(input), type === 'CALL' ? fixture.call : fixture.put);
    expect(exp).not.toHaveBeenCalled();
  }
});
it.each(pricingReferences.filter(x => x.sigma === 0 && x.T > 0).flatMap(fixture => (['CALL', 'PUT'] as const).map(type => ({ fixture, type }))))
  ('V-BSP-4.2 discounted deterministic limit $fixture.id $type', ({ fixture, type }) => {
    const input = requestFor(fixture, type).valuation;
    const sqrt = vi.spyOn(Math, 'sqrt');
    expectClose(zeroVolatilityPrice(input), type === 'CALL' ? fixture.call : fixture.put);
    expect(sqrt).not.toHaveBeenCalled();
  });
it.each(['CALL', 'PUT'] as const)('V-BSP-4.2 zero volatility with unrepresentable discount %s', type => {
  const fixture = rangeReferences.find(x => x.id === 'P-RANGE-EXP-ZERO')!;
  let signal: unknown;
  try { zeroVolatilityPrice(requestFor(fixture, type).valuation); } catch (error) { signal = error; }
  expect(PricingResultSchema.shape.result.parse(signal)).toEqual({ availability: 'UNAVAILABLE', value: null, reason: { code: 'INVALID_DATA' } });
});
