import { it, expect } from 'vitest';
import * as c from '@sixseven/contracts/common';
it('V-2.7 exposes common contracts publicly and documents validated examples', async () => {
  const publicApi=await import('@sixseven/contracts');
  expect(publicApi.CONTRACT_VERSION).toBe('1.0.0');
  expect(publicApi.availabilitySchema(publicApi.FiniteNumberSchema).parse({availability:'UNAVAILABLE',value:null,reason:{code:'NOT_PROVIDED'}}).reason?.code).toBe('NOT_PROVIDED');
  const fs=await import('node:fs');
  expect(fs.readFileSync('projects/packages/contracts/README.md','utf8')).toContain('UNBOUNDED');
});
it('V-2.6 requires correlation, currency, time, version and honest provenance', () => {
const context={inputId:'10000000-0000-4000-8000-000000000001',inputRef:{kind:'OPTION_CONTRACT',id:'10000000-0000-4000-8000-000000000002'},instrument:{underlyingSymbol:'SPY'},valuationAt:'2026-10-05T06:00:00Z',currency:'USD',contractVersion:'1.0.0',calculationProvenance:{kind:'FIXTURE',fixtureId:'local'}};
expect(c.ResultContextSchema.parse(context).calculationProvenance.kind).toBe('FIXTURE');
expect(c.ResultContextSchema.safeParse({...context,contractVersion:undefined}).success).toBe(false);
expect(c.CalculationProvenanceSchema.safeParse({kind:'ALGORITHM',algorithmId:'bs'}).success).toBe(false);
expect(c.CalculationProvenanceSchema.safeParse({kind:'NONE',reason:'NOT_IMPLEMENTED',algorithmVersion:'1.0.0'}).success).toBe(false);
expect(c.quantResultSchema(c.FiniteNumberSchema).parse({context,result:c.unavailable('NOT_IMPLEMENTED')}).result.value).toBe(null);
});
it('V-2.5 serializes unbounded independently from unavailable and finite limits', () => {
const value=c.available({kind:'UNBOUNDED'});
expect(c.AvailableBoundSchema.parse(JSON.parse(JSON.stringify(value)))).toEqual(value);
expect(c.BoundSchema.safeParse({kind:'FINITE',value:Infinity}).success).toBe(false);
expect(c.BoundSchema.safeParse({kind:'UNBOUNDED',value:null}).success).toBe(false);
expect(c.AvailableBoundSchema.parse(c.unavailable('NOT_IMPLEMENTED')).availability).toBe('UNAVAILABLE');
});
it('V-2.4 distinguishes unavailable reasons and enforces discriminants', () => {
const s=c.availabilitySchema(c.FiniteNumberSchema);
expect(s.safeParse({availability:'AVAILABLE',value:null,reason:null}).success).toBe(false);
expect(s.safeParse({availability:'UNAVAILABLE',value:null}).success).toBe(false);
expect(s.parse(c.unavailable('NOT_PROVIDED')).reason).toEqual({code:'NOT_PROVIDED'});
expect(s.parse(c.available(0)).value).toBe(0);
expect(s.safeParse({availability:'UNAVAILABLE',value:1,reason:{code:'NOT_IMPLEMENTED'}}).success).toBe(false);
});
it('V-2.3 requires explicit supported currency and preserves signed money', () => {
expect(c.MoneySchema.safeParse({ amount: 2 }).success).toBe(false);
expect(c.MoneySchema.safeParse({ amount: 2, currency: 'EUR' }).success).toBe(false);
expect(c.MoneySchema.parse(JSON.parse(JSON.stringify({amount:-2,currency:'USD'})))).toEqual({amount:-2,currency:'USD'});
});
it('V-2.2 rejects unsafe integers, nonfinite values and invalid quantities', () => {
for (const value of [NaN, Infinity, 1.5, Number.MAX_SAFE_INTEGER + 1, 0]) expect(c.PositiveSafeIntegerSchema.safeParse(value).success).toBe(false);
expect(c.PositiveSafeIntegerSchema.parse(10)).toBe(10);
expect(c.PositiveNumberSchema.parse(0.5)).toBe(0.5);
expect(c.NonNegativeNumberSchema.parse(0)).toBe(0);
});
it('V-2.1 normalizes equivalent offsets and rejects malformed identities/dates', () => {
  expect(c.UtcInstantSchema.parse('2026-10-05T00:00:00-06:00')).toBe(c.UtcInstantSchema.parse('2026-10-05T06:00:00Z'));
  expect(c.UtcInstantSchema.safeParse('2026-10-05')).toMatchObject({ success: false });
  expect(c.UtcInstantSchema.safeParse('2026-10-05T00:00:00')).toMatchObject({ success: false });
  expect(c.UuidSchema.safeParse('not-an-id').success).toBe(false);
  expect(c.UuidSchema.safeParse('10000000-0000-4000-8000-000000000001').success).toBe(true);
  expect(c.ContractVersionSchema.safeParse('1.0.0').success).toBe(true);
});
