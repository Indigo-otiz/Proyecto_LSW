import { PricingRequestSchema, type PricingRequest } from '@sixseven/contracts/quant';

/**
 * V-BSP-1.1: literal references from approved design D2/D6 (2026-10-05).
 * Independent oracle: Python 3.12.14, Decimal(120), log/exp/sqrt; pi from
 * 16*atan(1/5)-4*atan(1/239), atan terms <1e-115. Normal integral series:
 * a0=x; a[n+1]=-a[n]*x²*(2n+1)/(2*(n+1)*(2n+3)), terms <=1e-110;
 * N=.5+sum(a)/sqrt(2*pi). Regular prices cross-checked with math.erfc.
 * These constants are transferred, never computed by the pricing implementation.
 * No oracle generator, internet access or Python is used by the test suite.
 */
export const pricingReferences = [
  { id: 'P-ATM', S: 100, K: 100, T: 1, r: .05, q: 0, sigma: .20, call: 10.450583572185566782, put: 5.573526022256967691 },
  { id: 'ATM con dividendos', S: 100, K: 100, T: 1, r: .05, q: .02, sigma: .20, call: 9.227005508154047544, put: 6.330080627549918231 },
  { id: 'Call ITM / Put OTM', S: 120, K: 100, T: 1, r: .05, q: .02, sigma: .20, call: 24.061143639580830837, put: 1.560245292841595480 },
  { id: 'Call OTM / Put ITM', S: 80, K: 100, T: 1, r: .05, q: .02, sigma: .20, call: 1.530756121833963184, put: 18.237804707364939915 },
  { id: 'Tasa negativa', S: 100, K: 100, T: 1, r: -.01, q: .02, sigma: .20, call: 6.522860282950136501, put: 9.508009660691412033 },
  { id: 'Expiración ITM Call', S: 120, K: 100, T: 0, r: .05, q: .02, sigma: .20, call: 20, put: 0 },
  { id: 'Expiración ATM y sigma cero', S: 100, K: 100, T: 0, r: .05, q: .02, sigma: 0, call: 0, put: 0 },
  { id: 'Expiración ITM Put', S: 80, K: 100, T: 0, r: .05, q: .02, sigma: .20, call: 0, put: 20 },
  { id: 'Sigma cero, A>B', S: 100, K: 100, T: 1, r: .05, q: .02, sigma: 0, call: 2.896924880604129313, put: 0 },
  { id: 'Sigma cero, A<B', S: 80, K: 100, T: 1, r: .05, q: .02, sigma: 0, call: 0, put: 16.707048585530976731 },
  { id: 'Sigma cero, A=B', S: 100, K: 100, T: 1, r: 0, q: 0, sigma: 0, call: 0, put: 0 },
  { id: 'Call de cola profunda', S: 20, K: 100, T: 1, r: .05, q: .02, sigma: .20, call: 1.5061062912770323342294900953866986e-15, put: 75.518968983936296371 },
  { id: 'P-SMALL-SIGMA', S: 100, K: 100, T: 1, r: 0, q: 0, sigma: 1e-6, call: .00003989422804014160553449, put: .00003989422804014160553449 },
  { id: 'P-ONE-SECOND', S: 100, K: 100, T: 1 / 31_536_000, r: 0, q: 0, sigma: .20, call: .001420812463078565702342, put: .001420812463078565702342 },
] as const;

export const rangeReferences = [
  { id: 'P-TAIL-UNDERFLOW', S: 1e-10, K: 100, T: 1, r: 0, q: 0, sigma: .20, types: ['CALL'], availability: 'AVAILABLE', call: 0 },
  { id: 'P-DISCOUNT-UNDERFLOW', S: 100, K: 100, T: 1, r: 0, q: 1000, sigma: .20, types: ['CALL', 'PUT'], availability: 'AVAILABLE', call: 0, put: 100 },
  { id: 'P-RANGE-EXP', S: 100, K: 100, T: 1, r: -1000, q: 0, sigma: .20, types: ['CALL', 'PUT'], availability: 'UNAVAILABLE' },
  { id: 'P-RANGE-EXP-ZERO', S: 100, K: 100, T: 1, r: -1000, q: 0, sigma: 0, types: ['CALL', 'PUT'], availability: 'UNAVAILABLE' },
  { id: 'P-RANGE-W', S: 100, K: 100, T: 1 / 31_536_000, r: 0, q: 0, sigma: Number.MIN_VALUE, types: ['CALL', 'PUT'], availability: 'UNAVAILABLE' },
  { id: 'P-EXP-EXTREME', S: 120, K: 100, T: 0, r: -1000, q: 0, sigma: 0, types: ['CALL', 'PUT'], availability: 'AVAILABLE', call: 20, put: 0 },
] as const;

type FixtureParameters = { [Key in keyof Pick<(typeof pricingReferences)[number], 'S' | 'K' | 'T' | 'r' | 'q' | 'sigma'>]: number };

// The helper derives dates only from the three approved horizons, not from time now.
export function rawRequest(
  fixture: FixtureParameters = pricingReferences[0],
  optionType: PricingRequest['valuation']['contract']['optionType'] = 'CALL',
) {
  return {
    modelId: 'BLACK_SCHOLES', contractVersion: '1.0.0',
    valuation: {
      inputId: '10000000-0000-4000-8000-000000000001',
      contract: {
        contractId: optionType === 'CALL' ? '10000000-0000-4000-8000-000000000002' : '10000000-0000-4000-8000-000000000003',
        underlyingSymbol: 'SPY', optionType, exerciseStyle: 'EUROPEAN', strike: fixture.K,
        expirationAt: fixture.T === 0 ? '2026-01-01T00:00:00Z' : fixture.T === 1 ? '2027-01-01T00:00:00Z' : '2026-01-01T00:00:01Z',
        multiplier: 10, currency: 'USD',
      },
      spot: fixture.S, valuationAt: '2026-01-01T00:00:00Z', timeToExpiryYears: fixture.T,
      volatilityAnnual: fixture.sigma, riskFreeRateAnnual: fixture.r, dividendYieldAnnual: fixture.q,
    },
  };
}
export const requestFor = (fixture: FixtureParameters = pricingReferences[0], optionType: PricingRequest['valuation']['contract']['optionType'] = 'CALL'): PricingRequest =>
  PricingRequestSchema.parse(rawRequest(fixture, optionType));

export const cdfReferences = [
  { x: 0, expected: .5, abs: 2e-15, rel: 0 },
  { x: .5, expected: .6914624612740131036377046, abs: 2e-15, rel: 0 },
  { x: -.5, expected: .308537538725986896362295389392, abs: 2e-15, rel: 0 },
  { x: 1, expected: .8413447460685429485852325, abs: 2e-15, rel: 0 },
  { x: -1, expected: .1586552539314570514147675, abs: 2e-15, rel: 0 },
  { x: Math.SQRT2, expected: .921350396474857434670610317541, abs: 2e-15, rel: 0 },
  { x: 3, expected: .9986501019683699054733482, abs: 2e-15, rel: 0 },
  { x: -3, expected: .001349898031630094526651815, abs: 2e-15, rel: 0 },
  { x: -6, expected: 9.865876450376981407008641e-10, abs: 0, rel: 1e-12 },
  { x: 6, expected: .999999999013412354962301859299, abs: 2e-15, rel: 0 },
  { x: -8, expected: 6.220960574271784123515995e-16, abs: 0, rel: 1e-12 },
  { x: 8, expected: .999999999999999377903942572822, abs: 2e-15, rel: 0 },
  { x: -12, expected: 1.776482112077678997696171e-33, abs: 0, rel: 1e-12 },
  { x: 12, expected: 1 - 1.776482112077678997696171e-33, abs: 2e-15, rel: 0 },
  { x: -8 * Math.SQRT2, expected: 5.61214858649146353998394422159e-30, abs: 0, rel: 1e-12 },
] as const;
export const cdfDelta = 2 ** -26;
export const cdfBoundaries = [
  { id: 'N-B1', center: Math.SQRT2, abs: 2e-15, rel: 0, deltaRef: 4.37386820238053516523909636511327557e-9,
    points: [.921350394287923310437247668378155953, .921350396474857434670610317541304630, .921350398661791512817782833617252318] },
  { id: 'N-B1N', center: -Math.SQRT2, abs: 2e-15, rel: 0, deltaRef: 4.37386820238053516523909636511327557e-9,
    points: [.0786496013382084871822171663827476820, .0786496035251425653293896824586953704, .0786496057120766895627523316218440471] },
  { id: 'N-B2', center: 8 * Math.SQRT2, abs: 2e-15, rel: 0, deltaRef: 1.90683595540562016909870465227938276e-36,
    points: [1 - 5.61214953990952160992017637730645728e-30, 1 - 5.61214858649146353998394422158513955e-30, 1 - 5.61214763307356620430000727860180500e-30] },
  { id: 'N-B2N', center: -8 * Math.SQRT2, abs: 0, rel: 1e-12, deltaRef: 1.90683595540562016909870465227938276e-36,
    points: [5.61214763307356620430000727860180500e-30, 5.61214858649146353998394422158513955e-30, 5.61214953990952160992017637730645728e-30] },
] as const;
export const cdfExtremes = [{ x: -40, expected: 0 }, { x: -Infinity, expected: 0 }, { x: 40, expected: 1 }, { x: Infinity, expected: 1 }] as const;
export const roundingEpsilon = (64 * 2 ** -52) * 100;
export const policyReferences = [
  { id: 'R-WITHIN', p: -roundingEpsilon / 2, availability: 'AVAILABLE', expected: 0, warnings: ['ROUNDING_TO_ZERO'] },
  { id: 'R-BOUNDARY', p: -roundingEpsilon, availability: 'AVAILABLE', expected: 0, warnings: ['ROUNDING_TO_ZERO'] },
  { id: 'R-EXCESS', p: -2 * roundingEpsilon, reasonCode: 'NUMERICAL_INVARIANT_FAILED' },
  { id: 'R-POSITIVE', p: 1e-15, availability: 'AVAILABLE', expected: 1e-15, warnings: [] },
  { id: 'R-ZERO-positive', p: 0, availability: 'AVAILABLE', expected: 0, warnings: [] },
  { id: 'R-ZERO-negative', p: -0, availability: 'AVAILABLE', expected: 0, warnings: [] },
  { id: 'R-NONFINITE-NaN', p: NaN, availability: 'UNAVAILABLE' },
  { id: 'R-NONFINITE-positive', p: Infinity, availability: 'UNAVAILABLE' },
  { id: 'R-NONFINITE-negative', p: -Infinity, availability: 'UNAVAILABLE' },
  { id: 'R-UPPER', p: 100 + 2 * roundingEpsilon, reasonCode: 'NUMERICAL_INVARIANT_FAILED' },
] as const;
export const unexpectedPrivateText = 'PRIVATE_NUMERIC_TEST';
export const propertyGrid = { spots: [50, 80, 100, 120, 150], rates: [-.01, 0, .05], yields: [0, .02], sigmas: [0, .20, .60], times: [0, 1], strike: 100 } as const;

// Fixed D2 invalid cases. Unknown structural fields exercise schemas, not pricing math.
export const invalidRequests: { id: string; input: unknown; reasonCode: string }[] = [];
const invalid = (id: string, field: string, value: unknown, omit = false, reasonCode = 'INVALID_INPUT') => {
  const input: Record<string, any> = rawRequest();
  const target = field === 'contractVersion' ? input : field.startsWith('contract.') ? input.valuation.contract : input.valuation;
  const key = field.split('.').at(-1)!;
  if (omit) delete target[key]; else target[key] = value;
  invalidRequests.push({ id, input, reasonCode });
};
for (const value of [0, -1]) { invalid(`I-SPOT-${value}`, 'spot', value); invalid(`I-STRIKE-${value}`, 'contract.strike', value); }
invalid('I-SIGMA', 'volatilityAnnual', -.01); invalid('I-TIME', 'timeToExpiryYears', -1 / 365);
for (const field of ['spot', 'contract.strike', 'volatilityAnnual', 'riskFreeRateAnnual', 'dividendYieldAnnual', 'timeToExpiryYears', 'contract.multiplier'])
  for (const value of [NaN, Infinity, -Infinity]) invalid(`I-NONFINITE-${field}-${String(value)}`, field, value);
invalid('I-Q-negative', 'dividendYieldAnnual', -.01); invalid('I-Q-missing', 'dividendYieldAnnual', undefined, true);
invalid('I-CURRENCY-missing', 'contract.currency', undefined, true); invalid('I-CURRENCY-EUR', 'contract.currency', 'EUR');
invalid('I-DATE-past', 'contract.expirationAt', '2025-12-31T23:59:59Z');
invalid('I-DATE-offset', 'valuationAt', '2026-01-01T00:00:00'); invalid('I-DATE-missing', 'contract.expirationAt', undefined, true);
invalid('I-REDUNDANT', 'timeToExpiryYears', 1 + 1.001 / 31_536_000);
invalid('I-STRUCTURE-id', 'inputId', 'invalid'); invalid('I-STRUCTURE-type', 'contract.optionType', 'INVALID');
invalid('I-STRUCTURE-multiplier', 'contract.multiplier', 0); invalid('I-STRUCTURE-quantity', 'quantity', 1); invalid('I-STRUCTURE-side', 'side', 'LONG');
invalid('I-VERSION', 'contractVersion', '2.0.0', false, 'UNSUPPORTED_CONTRACT_VERSION');
