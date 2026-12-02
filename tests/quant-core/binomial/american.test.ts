import { it, expect, describe } from 'vitest';
import type { DomainFailure } from '@sixseven/contracts/common';
import { BinomialPricingResultSchema, type BinomialPricingResult } from '@sixseven/contracts/quant';
import { priceOptionBinomialCrr } from '@sixseven/quant-core';
import { crrN1Oracle, rawBinomialRequest } from './fixtures.js';
import { expectClose } from '../assertions.js';

function computedBinomial(outcome: BinomialPricingResult | DomainFailure) {
  if ('category' in outcome) throw new Error(`Unexpected failure: ${outcome.category}/${outcome.reasonCode}`);
  BinomialPricingResultSchema.parse(outcome);
  if (outcome.result.availability !== 'AVAILABLE') throw new Error(`Expected AVAILABLE: ${outcome.result.reason.code}`);
  return outcome.result.value;
}

const n1Fixture = { S: crrN1Oracle.S, K: crrN1Oracle.K, T: crrN1Oracle.T, r: crrN1Oracle.r, q: crrN1Oracle.q, sigma: crrN1Oracle.sigma };

// V-BCR-10.1: N=1 oracle tests (D13 exact values, Task 1.2 verified)
describe('V-BCR-10.1 N=1 American and European oracles', () => {
  it('American PUT N=1: price matches D13 oracle within double tolerance', () => {
    const result = computedBinomial(priceOptionBinomialCrr(rawBinomialRequest(n1Fixture, 'PUT', 'AMERICAN', 1)));
    expectClose(result.pricePerUnit, crrN1Oracle.americanPutPrice, { abs: 1e-10, rel: 1e-12 });
  });

  it('European CALL N=1: price matches manually computed oracle', () => {
    // N=1 European CALL: df*(p*max(Su-K,0)+(1-p)*max(Sd-K,0)) = 12.162284964623943
    const europeanCallN1 = 12.162284964623943;
    const result = computedBinomial(priceOptionBinomialCrr(rawBinomialRequest(n1Fixture, 'CALL', 'EUROPEAN', 1)));
    expectClose(result.pricePerUnit, europeanCallN1, { abs: 1e-10, rel: 1e-12 });
  });

  it('American PUT N=1 equals European PUT: ATM spot with q=0 makes early exercise suboptimal at t=0', () => {
    // At t=0: intrinsic = max(100-100,0) = 0 < continuation, so American == European.
    const euPut = computedBinomial(priceOptionBinomialCrr(rawBinomialRequest(n1Fixture, 'PUT', 'EUROPEAN', 1))).pricePerUnit;
    const amPut = computedBinomial(priceOptionBinomialCrr(rawBinomialRequest(n1Fixture, 'PUT', 'AMERICAN', 1))).pricePerUnit;
    // With S=K=100 and q=0, exercise at t=0 yields 0; no early exercise is optimal.
    expectClose(amPut, euPut, { abs: 1e-14, rel: 0 });
  });
});

// V-BCR-10.2: deep ITM American early exercise
describe('V-BCR-10.2 Deep ITM American PUT shows early exercise', () => {
  const deepItmFixture = { S: 50, K: 100, T: 1, r: 0.05, q: 0, sigma: 0.20 };

  it('American PUT deep ITM S=50 K=100 N=50: AVAILABLE and >= intrinsic', () => {
    const result = computedBinomial(priceOptionBinomialCrr(rawBinomialRequest(deepItmFixture, 'PUT', 'AMERICAN', 50)));
    expect(result.pricePerUnit).toBeGreaterThanOrEqual(deepItmFixture.K - deepItmFixture.S); // >= intrinsic=50
    expect(result.pricePerUnit).toBeGreaterThan(0);
  });

  it('American PUT deep ITM S=50 > European PUT: early exercise is optimal', () => {
    const amPut = computedBinomial(priceOptionBinomialCrr(rawBinomialRequest(deepItmFixture, 'PUT', 'AMERICAN', 50))).pricePerUnit;
    const euPut = computedBinomial(priceOptionBinomialCrr(rawBinomialRequest(deepItmFixture, 'PUT', 'EUROPEAN', 50))).pricePerUnit;
    // American PUT >= European PUT always; strictly greater when early exercise is optimal.
    expect(amPut).toBeGreaterThan(euPut);
  });
});
