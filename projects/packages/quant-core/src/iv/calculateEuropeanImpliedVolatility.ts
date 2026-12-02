import { CONTRACT_VERSION, available, unavailable, type DomainFailure, type ResultContext } from '@sixseven/contracts/common';
import { ImpliedVolatilityRequestSchema, ImpliedVolatilityResultSchema, type ImpliedVolatilityRequest, type ImpliedVolatilityResult } from '@sixseven/contracts/quant';
import { priceEuropeanOption } from '../pricing/priceEuropeanOption.js';
import { discountedValues, expiryPrice } from '../pricing/blackScholes.js';

const provenance = { kind: 'ALGORITHM', algorithmId: 'EUROPEAN_IV_BISECTION', algorithmVersion: '1.0.0' } as const;
const safePath = (path: readonly PropertyKey[]) => path.filter((part): part is string | number =>
  typeof part === 'string' ? /^[A-Za-z_][A-Za-z0-9_-]{0,63}$/.test(part)
    : typeof part === 'number' && Number.isSafeInteger(part) && part >= 0);

/** Inverts the existing European pricing contract without derivatives or external data. */
export function calculateEuropeanImpliedVolatility(input: ImpliedVolatilityRequest): ImpliedVolatilityResult | DomainFailure {
  let controlled: ImpliedVolatilityResult | DomainFailure | undefined;
  const stop = (result: ImpliedVolatilityResult | DomainFailure): never => { controlled = result; throw result; };
  try {
    const parsed = ImpliedVolatilityRequestSchema.safeParse(input);
    if (!parsed.success) return { category: 'VALIDATION', reasonCode: 'INVALID_INPUT', details: parsed.error.issues.map(issue => ({
      path: safePath(issue.path), code: issue.code === 'unrecognized_keys' ? 'UNRECOGNIZED_FIELD' : 'INVALID_VALUE', message: 'Campo inválido.',
    })) };
    const request = parsed.data;
    if (request.contractVersion !== CONTRACT_VERSION) return { category: 'VALIDATION', reasonCode: 'UNSUPPORTED_CONTRACT_VERSION' };
    const { valuation, solverOptions, targetPremiumPerUnit: target } = request;
    if (valuation.spot <= 0) return { category: 'VALIDATION', reasonCode: 'INVALID_INPUT', details: [{ path: ['valuation', 'spot'], code: 'INVALID_VALUE', message: 'Campo inválido.' }] };
    let iterations = 0;
    let candidate: { sigma: number; residual: number } | undefined;
    const outcome = (result: ImpliedVolatilityResult['result'], diagnosticReason: Parameters<typeof unavailable>[0] = 'NOT_APPLICABLE', calculationProvenance: ResultContext['calculationProvenance'] = provenance): ImpliedVolatilityResult =>
      ImpliedVolatilityResultSchema.parse({ context: {
        inputId: valuation.inputId, inputRef: { kind: 'OPTION_CONTRACT', id: valuation.contract.contractId },
        instrument: { underlyingSymbol: valuation.contract.underlyingSymbol }, valuationAt: valuation.valuationAt,
        currency: valuation.contract.currency, contractVersion: request.contractVersion, calculationProvenance,
      }, result, diagnostics: candidate ? available({ iterations, residual: candidate.residual }) : unavailable(diagnosticReason) });
    const absent = (code: 'NO_SOLUTION' | 'NON_CONVERGENCE' | 'DEPENDENCY_UNAVAILABLE', message: string) =>
      outcome({ availability: 'UNAVAILABLE', value: null, reason: { code, message } }, code === 'DEPENDENCY_UNAVAILABLE' ? code : 'NOT_APPLICABLE');
    const success = () => outcome(available({ volatilityAnnual: candidate!.sigma }));
    if (valuation.contract.exerciseStyle !== 'EUROPEAN') return outcome(unavailable('UNSUPPORTED_MODEL'), 'NOT_IMPLEMENTED', { kind: 'NONE', reason: 'NOT_IMPLEMENTED' });
    const zeroValuation = { ...valuation, volatilityAnnual: 0 };
    if (valuation.timeToExpiryYears === 0) return absent('NO_SOLUTION', target === expiryPrice(zeroValuation)
      ? 'IV no identificable en vencimiento.' : 'Prima incompatible con el valor intrínseco en vencimiento.');
    let A: number, B: number;
    try { ({ A, B } = discountedValues(zeroValuation)); }
    catch (error) {
      const guard = ImpliedVolatilityResultSchema.shape.result.safeParse(error);
      // Pricing throws its common Availability guard before any candidate exists.
      if (guard.success && guard.data.availability === 'UNAVAILABLE') return absent('DEPENDENCY_UNAVAILABLE', 'Descuentos fuera del rango de pricing.');
      throw error;
    }
    const lower = valuation.contract.optionType === 'CALL' ? Math.max(A - B, 0) : Math.max(B - A, 0);
    // Preserve exp(0)=1 at the financial upper bound, despite log/exp reconstruction roundoff.
    const upper = valuation.contract.optionType === 'CALL'
      ? valuation.dividendYieldAnnual === 0 ? valuation.spot : A
      : valuation.riskFreeRateAnnual === 0 ? valuation.contract.strike : B;
    if (A === 0 || B === 0 || lower >= upper) return absent('NON_CONVERGENCE', 'Límites degenerados en la representación numérica.');
    if (target < lower || target >= upper) return absent('NO_SOLUTION', 'Prima fuera de los límites de una IV finita.');
    const band = 1e-10 + 1e-12 * Math.max(A, B);
    const invariant = () => stop({ category: 'INTERNAL', reasonCode: 'NUMERICAL_INVARIANT_FAILED' });
    const evaluate = (sigma: number): number => {
      if (sigma > 0) {
        if (iterations >= solverOptions.maxIterations) stop(absent('NON_CONVERGENCE', 'Presupuesto de evaluaciones agotado.'));
        iterations++;
      }
      const priced = priceEuropeanOption({ valuation: { ...valuation, volatilityAnnual: sigma }, modelId: 'BLACK_SCHOLES', contractVersion: request.contractVersion });
      if ('category' in priced) return stop({ category: priced.category, reasonCode: priced.reasonCode });
      if (priced.result.availability === 'UNAVAILABLE') return stop(absent('DEPENDENCY_UNAVAILABLE', 'Pricing no disponible para el candidato.'));
      const price = priced.result.value.pricePerUnit;
      if (!Number.isFinite(price) || price < lower - band || price > upper + band) invariant();
      candidate = { sigma, residual: Math.abs(price - target) };
      return price;
    };
    const p0 = evaluate(0);
    if (target === p0) return solverOptions.bracket ? absent('NON_CONVERGENCE', 'El bracket positivo excluye la solución cero.') : success();
    let low = solverOptions.bracket?.low ?? 0;
    let high = solverOptions.bracket?.high ?? 1;
    let pLow = low === 0 ? p0 : evaluate(low);
    let pHigh = evaluate(high);
    if (!solverOptions.bracket) {
      // shortcut: automatic search ends at sigma 1024; supply a bracket for larger roots.
      while (pHigh < target && high < 1024) {
        low = high; pLow = pHigh; high *= 2; pHigh = evaluate(high);
      }
    }
    if (pLow > pHigh + band) invariant();
    if (pLow > pHigh || target < pLow || target > pHigh) return absent('NON_CONVERGENCE', 'El intervalo de búsqueda no encierra el objetivo.');
    while (iterations < solverOptions.maxIterations) {
      const width = high - low;
      const mid = low + width / 2;
      if (mid === low || mid === high) return candidate!.residual <= solverOptions.priceTolerance && width <= solverOptions.volatilityTolerance
        ? success() : absent('NON_CONVERGENCE', 'Estancamiento en precisión representable.');
      const price = evaluate(mid);
      if (price < pLow - band || price > pHigh + band) invariant();
      if (price < pLow || price > pHigh) return absent('NON_CONVERGENCE', 'Se perdió el intervalo de precios por redondeo.');
      if (candidate!.residual <= solverOptions.priceTolerance && width <= solverOptions.volatilityTolerance) return success();
      if (price >= target) { high = mid; pHigh = price; }
      else { low = mid; pLow = price; }
    }
    return absent('NON_CONVERGENCE', 'Presupuesto de evaluaciones agotado.');
  } catch (error) {
    return controlled !== undefined && error === controlled ? controlled : { category: 'INTERNAL', reasonCode: 'UNEXPECTED' };
  }
}
