/**
 * V-BCR-1.1: oracle constants transferred from pre-apply computations; never derived at test time.
 * N=1 tree params reproduced from D13 formulas via Node.js Math.exp (Task 1.2 verified).
 * BSM convergence references copied from tests/quant-core/fixtures.ts pricingReferences.
 */

// ─── N=1 American PUT oracle (D13: S=K=100, T=1, sigma=0.20, r=0.05, q=0) ──────
export const crrN1Oracle = {
  sigma: 0.20, T: 1, r: 0.05, q: 0, S: 100, K: 100, N: 1,
  u:            1.2214027581601699,
  d:            0.8187307530779818,
  p:            0.5774931963561243,
  df:           0.951229424500714,
  Su:           122.14027581601698,
  Sd:           81.87307530779819,
  Vu:           0,
  Vd:           18.12692469220181,
  continuation: 7.285227414695337,
  intrinsicAtSpot: 0,
  americanPutPrice: 7.285227414695337,
} as const;

// ─── BSM convergence references (N=500, tolerance 1e-3) ─────────────────────────
// BSM prices from pricingReferences in tests/quant-core/fixtures.ts (transferred literals).
// CRR convergence is O(1/N): at N=500, error ≈ 2/N ≈ 0.004.
// Tolerance 5e-3 detects implementation errors (e.g. q-ignored: +1.22) while accepting O(1/N) convergence.
export const binomialConvergenceRefs = [
  { id: 'P-EURO-ATM-Q0', S: 100, K: 100, T: 1, r: .05, q: 0,   sigma: .20, N: 500, bsmCall: 10.450583572185566782, bsmPut: 5.573526022256967691, tol: 5e-3 },
  { id: 'P-EURO-ATM-QP', S: 100, K: 100, T: 1, r: .05, q: .02, sigma: .20, N: 500, bsmCall: 9.227005508154047544,  bsmPut: 6.330080627549918231, tol: 5e-3 },
  { id: 'P-EURO-ITM',    S: 120, K: 100, T: 1, r: .05, q: .02, sigma: .20, N: 500, bsmCall: 24.061143639580830837, bsmPut: 1.560245292841595480, tol: 5e-3 },
  { id: 'P-EURO-NEG-R',  S: 100, K: 100, T: 1, r: -.01, q: .02, sigma: .20, N: 500, bsmCall: 6.522860282950136501, bsmPut: 9.508009660691412033, tol: 5e-3 },
] as const;

// ─── T=0 intrinsic payoff fixtures ───────────────────────────────────────────────
// r, q, sigma are irrelevant at T=0 but required by ValuationInputSchema
export const t0References = [
  { id: 'B-T0-CALL-OTM', S:  80, K: 100, T: 0, r: .05, q: .02, sigma: .20, optionType: 'CALL' as const, expected:  0 },
  { id: 'B-T0-CALL-ATM', S: 100, K: 100, T: 0, r: .05, q: .02, sigma: .20, optionType: 'CALL' as const, expected:  0 },
  { id: 'B-T0-CALL-ITM', S: 120, K: 100, T: 0, r: .05, q: .02, sigma: .20, optionType: 'CALL' as const, expected: 20 },
  { id: 'B-T0-PUT-ITM',  S:  80, K: 100, T: 0, r: .05, q: .02, sigma: .20, optionType: 'PUT'  as const, expected: 20 },
  { id: 'B-T0-PUT-ATM',  S: 100, K: 100, T: 0, r: .05, q: .02, sigma: .20, optionType: 'PUT'  as const, expected:  0 },
  { id: 'B-T0-PUT-OTM',  S: 120, K: 100, T: 0, r: .05, q: .02, sigma: .20, optionType: 'PUT'  as const, expected:  0 },
] as const;

// ─── sigma=0 deterministic-path references ───────────────────────────────────────
// European CALL: S_T = 100*exp((0.05-0.02)*1), price = exp(-0.05)*(S_T - 100)
// JS double precision: 2.8969248806041432 (BSM fixture Python oracle: 2.896924880604129313, diff < 1e-13)
export const sigma0EuropeanRef = {
  S: 100, K: 100, T: 1, r: 0.05, q: 0.02, sigma: 0,
  europeanCallPrice: 2.8969248806041432,
} as const;

// ─── Raw request helper ──────────────────────────────────────────────────────────
type FixtureParams = { S: number; K: number; T: number; r: number; q: number; sigma: number };

export function rawBinomialRequest(
  fixture: FixtureParams = binomialConvergenceRefs[0],
  optionType: 'CALL' | 'PUT' = 'CALL',
  exerciseStyle: 'EUROPEAN' | 'AMERICAN' = 'EUROPEAN',
  steps = 100,
) {
  return {
    modelId: 'BINOMIAL_CRR',
    contractVersion: '1.0.0',
    steps,
    valuation: {
      inputId: '10000000-0000-4000-8000-000000000001',
      contract: {
        contractId: optionType === 'CALL' ? '10000000-0000-4000-8000-000000000002' : '10000000-0000-4000-8000-000000000003',
        underlyingSymbol: 'SPY',
        optionType,
        exerciseStyle,
        strike: fixture.K,
        expirationAt: fixture.T === 0 ? '2026-01-01T00:00:00Z' : '2027-01-01T00:00:00Z',
        multiplier: 10,
        currency: 'USD',
      },
      spot: fixture.S,
      valuationAt: '2026-01-01T00:00:00Z',
      volatilityAnnual: fixture.sigma,
      riskFreeRateAnnual: fixture.r,
      dividendYieldAnnual: fixture.q,
    },
  };
}
