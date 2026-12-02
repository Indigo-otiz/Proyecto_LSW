import { it, expect, describe } from 'vitest';
import type { DomainFailure } from '@sixseven/contracts/common';
import { BinomialPricingResultSchema, type BinomialPricingResult } from '@sixseven/contracts/quant';
import { priceOptionBinomialCrr } from '@sixseven/quant-core';
import { binomialConvergenceRefs, rawBinomialRequest } from './fixtures.js';
import { expectClose, propertyTolerance } from '../assertions.js';

function computedBinomial(outcome: BinomialPricingResult | DomainFailure) {
  if ('category' in outcome) throw new Error(`Unexpected failure: ${outcome.category}/${outcome.reasonCode}`);
  BinomialPricingResultSchema.parse(outcome);
  if (outcome.result.availability !== 'AVAILABLE') throw new Error(`Expected AVAILABLE: ${outcome.result.reason.code}`);
  return outcome.result.value;
}

// V-BCR-9.1: European CALL/PUT convergence to BSM with N=500, tolerance abs≤1e-3
describe('V-BCR-9.1 European CRR convergence to BSM', () => {
  it('P-EURO-ATM-Q0: ATM CALL q=0 N=500 converges to BSM', () => {
    const ref = binomialConvergenceRefs[0];
    const call = computedBinomial(priceOptionBinomialCrr(rawBinomialRequest(ref, 'CALL', 'EUROPEAN', ref.N))).pricePerUnit;
    expectClose(call, ref.bsmCall, { abs: ref.tol, rel: 0 });
  });
  it('P-EURO-ATM-Q0: ATM PUT q=0 N=500 converges to BSM', () => {
    const ref = binomialConvergenceRefs[0];
    const put = computedBinomial(priceOptionBinomialCrr(rawBinomialRequest(ref, 'PUT', 'EUROPEAN', ref.N))).pricePerUnit;
    expectClose(put, ref.bsmPut, { abs: ref.tol, rel: 0 });
  });
  it('P-EURO-ATM-QP: ATM CALL q=0.02 N=500 converges to BSM', () => {
    const ref = binomialConvergenceRefs[1];
    const call = computedBinomial(priceOptionBinomialCrr(rawBinomialRequest(ref, 'CALL', 'EUROPEAN', ref.N))).pricePerUnit;
    expectClose(call, ref.bsmCall, { abs: ref.tol, rel: 0 });
  });
  it('P-EURO-ATM-QP: ATM PUT q=0.02 N=500 converges to BSM', () => {
    const ref = binomialConvergenceRefs[1];
    const put = computedBinomial(priceOptionBinomialCrr(rawBinomialRequest(ref, 'PUT', 'EUROPEAN', ref.N))).pricePerUnit;
    expectClose(put, ref.bsmPut, { abs: ref.tol, rel: 0 });
  });
  it('P-EURO-ITM: ITM CALL N=500 converges to BSM', () => {
    const ref = binomialConvergenceRefs[2];
    const call = computedBinomial(priceOptionBinomialCrr(rawBinomialRequest(ref, 'CALL', 'EUROPEAN', ref.N))).pricePerUnit;
    expectClose(call, ref.bsmCall, { abs: ref.tol, rel: 0 });
  });
  it('P-EURO-NEG-R: CALL r=-0.01 q=0.02 N=500 converges to BSM', () => {
    const ref = binomialConvergenceRefs[3];
    const call = computedBinomial(priceOptionBinomialCrr(rawBinomialRequest(ref, 'CALL', 'EUROPEAN', ref.N))).pricePerUnit;
    expectClose(call, ref.bsmCall, { abs: ref.tol, rel: 0 });
  });
});

// V-BCR-9.2: put-call parity and non-negativity on a grid
describe('V-BCR-9.2 European put-call parity and non-negativity', () => {
  const parityGrid = [
    { S: 80,  K: 100, T: 1, r: 0.05, q: 0.02, sigma: 0.20 },
    { S: 100, K: 100, T: 1, r: 0.05, q: 0.02, sigma: 0.20 },
    { S: 120, K: 100, T: 1, r: 0.05, q: 0.02, sigma: 0.20 },
  ] as const;

  it.each(parityGrid)('put-call parity S=$S (CRR European N=100)', ({ S, K, T, r, q, sigma }) => {
    const fixture = { S, K, T, r, q, sigma };
    const callResult = computedBinomial(priceOptionBinomialCrr(rawBinomialRequest(fixture, 'CALL', 'EUROPEAN', 100)));
    const putResult = computedBinomial(priceOptionBinomialCrr(rawBinomialRequest(fixture, 'PUT', 'EUROPEAN', 100)));
    const call = callResult.pricePerUnit;
    const put = putResult.pricePerUnit;
    // C - P ≈ S*exp(-q*T) - K*exp(-r*T)
    const lhs = call - put;
    const rhs = S * Math.exp(-q * T) - K * Math.exp(-r * T);
    const tol = propertyTolerance(S * Math.exp(-q * T), K * Math.exp(-r * T));
    expect(Math.abs(lhs - rhs)).toBeLessThanOrEqual(tol * 10); // CRR parity: slightly wider tolerance
    expect(call).toBeGreaterThanOrEqual(0);
    expect(put).toBeGreaterThanOrEqual(0);
  });
});
