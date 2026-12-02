import { it, expect, describe } from 'vitest';
import type { DomainFailure } from '@sixseven/contracts/common';
import { BinomialPricingResultSchema, type BinomialPricingResult } from '@sixseven/contracts/quant';
import { priceOptionBinomialCrr } from '@sixseven/quant-core';
import { t0References, sigma0EuropeanRef, rawBinomialRequest } from './fixtures.js';
import { expectClose } from '../assertions.js';

function computedBinomial(outcome: BinomialPricingResult | DomainFailure) {
  if ('category' in outcome) throw new Error(`Unexpected failure: ${outcome.category}/${outcome.reasonCode}`);
  BinomialPricingResultSchema.parse(outcome);
  if (outcome.result.availability !== 'AVAILABLE') throw new Error(`Expected AVAILABLE: ${outcome.result.reason.code}`);
  return outcome.result.value;
}
function failureBinomial(outcome: BinomialPricingResult | DomainFailure): DomainFailure {
  if (!('category' in outcome)) throw new Error(`Expected failure but got availability=${outcome.result.availability}`);
  return outcome;
}

// V-BCR-11.1(a): T=0 intrinsic payoff cases
describe('V-BCR-11.1(a) T=0 intrinsic payoff', () => {
  it.each(t0References)('$id: expected=$expected', (ref) => {
    const result = computedBinomial(priceOptionBinomialCrr(rawBinomialRequest(ref, ref.optionType, 'EUROPEAN', 1)));
    expect(result.pricePerUnit).toBe(ref.expected);
  });
  it('T=0 steps=1 and steps=1000 produce same economic result', () => {
    const ref = t0References[2]; // B-T0-CALL-ITM: S=120, K=100, expected=20
    const r1 = computedBinomial(priceOptionBinomialCrr(rawBinomialRequest(ref, ref.optionType, 'EUROPEAN', 1))).pricePerUnit;
    const r1000 = computedBinomial(priceOptionBinomialCrr(rawBinomialRequest(ref, ref.optionType, 'EUROPEAN', 1000))).pricePerUnit;
    expect(r1).toBe(r1000);
  });
});

// V-BCR-11.1(b): sigma=0 European CALL matches analytical value
describe('V-BCR-11.1(b) sigma=0 European deterministic path', () => {
  it('sigma=0 European CALL S=K=100 T=1 r=0.05 q=0.02 matches analytical value within float tolerance', () => {
    const result = computedBinomial(priceOptionBinomialCrr(rawBinomialRequest(sigma0EuropeanRef, 'CALL', 'EUROPEAN', 100)));
    expectClose(result.pricePerUnit, sigma0EuropeanRef.europeanCallPrice, { abs: 1e-12, rel: 0 });
  });
});

// V-BCR-11.1(c): sigma=0 American produces AVAILABLE result
describe('V-BCR-11.1(c) sigma=0 American', () => {
  it('sigma=0 AMERICAN PUT S=K=100 T=1 r=0.02 q=0.05 steps=10: AVAILABLE', () => {
    const fixture = { S: 100, K: 100, T: 1, r: 0.02, q: 0.05, sigma: 0 };
    const result = computedBinomial(priceOptionBinomialCrr(rawBinomialRequest(fixture, 'PUT', 'AMERICAN', 10)));
    expect(result.pricePerUnit).toBeGreaterThanOrEqual(0);
  });
});

// V-BCR-11.1(d-e): valid edge steps
describe('V-BCR-11.1(d-e) valid edge steps', () => {
  const validFixture = { S: 100, K: 100, T: 1, r: 0.05, q: 0, sigma: 0.20 };
  it('steps=1 produces AVAILABLE result', () => {
    const result = computedBinomial(priceOptionBinomialCrr(rawBinomialRequest(validFixture, 'CALL', 'EUROPEAN', 1)));
    expect(result.pricePerUnit).toBeGreaterThanOrEqual(0);
  });
  it('steps=1000 (MAX_BINOMIAL_STEPS) produces AVAILABLE result', () => {
    const result = computedBinomial(priceOptionBinomialCrr(rawBinomialRequest(validFixture, 'CALL', 'EUROPEAN', 1000)));
    expect(result.pricePerUnit).toBeGreaterThanOrEqual(0);
  });
});

// V-BCR-11.1(f-j): invalid steps produce VALIDATION/INVALID_INPUT
describe('V-BCR-11.1(f-j) invalid steps produce validation failure', () => {
  const validFixture = { S: 100, K: 100, T: 1, r: 0.05, q: 0, sigma: 0.20 };
  for (const [label, steps] of [
    ['steps=0', 0], ['steps=-1', -1], ['steps=0.5', 0.5],
    ['steps=1001', 1001], ['steps=NaN', NaN], ['steps=Infinity', Infinity],
  ] as const) {
    it(`${label} → VALIDATION/INVALID_INPUT`, () => {
      const raw = rawBinomialRequest(validFixture, 'CALL', 'EUROPEAN', steps as number);
      const failure = failureBinomial(priceOptionBinomialCrr(raw));
      expect(failure.category).toBe('VALIDATION');
      expect(failure.reasonCode).toBe('INVALID_INPUT');
    });
  }
});

// V-BCR-11.1(k): invalid CRR probability
describe('V-BCR-11.1(k) invalid CRR probability', () => {
  it('r=10, q=0, sigma=0.01, T=1, N=1: p >> 1 → VALIDATION/INVALID_INPUT', () => {
    const fixture = { S: 100, K: 100, T: 1, r: 10, q: 0, sigma: 0.01 };
    const failure = failureBinomial(priceOptionBinomialCrr(rawBinomialRequest(fixture, 'CALL', 'EUROPEAN', 1)));
    expect(failure.category).toBe('VALIDATION');
    expect(failure.reasonCode).toBe('INVALID_INPUT');
  });
});

// V-BCR-11.2: numerical stability
describe('V-BCR-11.2 numerical stability', () => {
  it('sigma=100 N=10: u^N overflow → UNAVAILABLE/INVALID_DATA or valid result, never NaN price', () => {
    const fixture = { S: 100, K: 100, T: 1, r: 0.05, q: 0, sigma: 100 };
    const outcome = priceOptionBinomialCrr(rawBinomialRequest(fixture, 'CALL', 'EUROPEAN', 10));
    if ('category' in outcome) {
      // Either a domain failure (VALIDATION) or availability result
    } else {
      if (outcome.result.availability === 'AVAILABLE') {
        expect(Number.isFinite(outcome.result.value.pricePerUnit)).toBe(true);
      } else {
        expect(outcome.result.reason.code).toBe('INVALID_DATA');
      }
    }
  });

  it('r=-100 T=1: extreme discount factor → UNAVAILABLE/INVALID_DATA or valid result, never NaN price', () => {
    const fixture = { S: 100, K: 100, T: 1, r: -100, q: 0, sigma: 0.20 };
    const outcome = priceOptionBinomialCrr(rawBinomialRequest(fixture, 'CALL', 'EUROPEAN', 10));
    if ('category' in outcome) {
      // Domain failure acceptable
    } else {
      if (outcome.result.availability === 'AVAILABLE') {
        expect(Number.isFinite(outcome.result.value.pricePerUnit)).toBe(true);
      } else {
        expect(outcome.result.reason.code).toBe('INVALID_DATA');
      }
    }
  });

  it('spot=1e-300: result AVAILABLE or UNAVAILABLE/INVALID_DATA, never NaN', () => {
    const raw = rawBinomialRequest({ S: 1e-300, K: 100, T: 1, r: 0.05, q: 0, sigma: 0.20 }, 'PUT', 'EUROPEAN', 10);
    const outcome = priceOptionBinomialCrr(raw);
    if (!('category' in outcome) && outcome.result.availability === 'AVAILABLE') {
      expect(Number.isFinite(outcome.result.value.pricePerUnit)).toBe(true);
    }
  });
});
