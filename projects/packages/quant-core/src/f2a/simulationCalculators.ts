import type {
  CspSimulationInput,
  CspSimulationResult,
  CoveredCallSimulationInput,
  CoveredCallSimulationResult,
} from '@sixseven/contracts';
import {
  calculateCspCollateral,
  calculateOptionPremiumGrossCents,
} from './collateralCalculators.js';

/**
 * Calcula métricas cuantitativas puras para la estrategia Cash-Secured Put (CSP).
 * Cero efectos secundarios, cero llamadas de red o persistencia.
 */
export function calculateCspSimulationMetrics(
  input: CspSimulationInput,
  multiplier = 100
): CspSimulationResult {
  if (input.daysToExpiration <= 0) {
    throw new RangeError('Los días hasta el vencimiento deben ser mayores a 0');
  }
  if (input.underlyingPriceCents <= 0) {
    throw new RangeError('El precio del subyacente debe ser mayor a 0');
  }

  const requiredCollateralCents = calculateCspCollateral(
    input.strikeCents,
    input.contractsCount,
    multiplier
  );
  const grossPremiumCents = calculateOptionPremiumGrossCents(
    input.premiumPerShareCents,
    input.contractsCount,
    multiplier
  );

  const breakEvenPriceCents = Math.max(0, input.strikeCents - input.premiumPerShareCents);

  // Retorno sobre colateral en puntos básicos (100 bps = 1.00%)
  const rocBasisPoints = Math.round(
    (grossPremiumCents / requiredCollateralCents) * 10000
  );

  // Retorno anualizado simple (365 días) en puntos básicos
  const annualizedReturnBasisPoints = Math.round(
    rocBasisPoints * (365 / input.daysToExpiration)
  );

  // Margen de seguridad OTM en puntos básicos: ((Spot - Strike) / Spot) * 10000
  const bufferPercentageBasisPoints = Math.round(
    ((input.underlyingPriceCents - input.strikeCents) / input.underlyingPriceCents) * 10000
  );

  // Payoff inputs do not define a terminal-price probability distribution.
  // PoP requires MONTE_CARLO with explicit volatility and drift inputs.

  return {
    strategyType: 'CASH_SECURED_PUT',
    symbol: input.symbol,
    underlyingPriceCents: input.underlyingPriceCents,
    strikeCents: input.strikeCents,
    premiumPerShareCents: input.premiumPerShareCents,
    contractsCount: input.contractsCount,
    daysToExpiration: input.daysToExpiration,
    requiredCollateralCents,
    grossPremiumCents,
    breakEvenPriceCents,
    returnOnCollateralBasisPoints: rocBasisPoints,
    annualizedReturnBasisPoints,
    bufferPercentageBasisPoints,
    estimatedProbabilityOfProfitPct: null,
    probabilityOfProfit: {
      availability: 'UNAVAILABLE', value: null,
      reason: { code: 'NOT_PROVIDED', message: 'Sin volatilidad ni modelo de precios terminales. Calcule PoP con el core MONTE_CARLO y sus supuestos explícitos.' },
    },
    probabilityOfProfitSource: 'F2A_PAYOFF_CALCULATOR_NO_PROBABILITY_MODEL',
  };
}

/**
 * Calcula métricas cuantitativas puras para la estrategia Covered Call (CC).
 */
export function calculateCoveredCallSimulationMetrics(
  input: CoveredCallSimulationInput,
  multiplier = 100
): CoveredCallSimulationResult {
  if (input.daysToExpiration <= 0) {
    throw new RangeError('Los días hasta el vencimiento deben ser mayores a 0');
  }
  if (input.sharesCostBasisCents <= 0) {
    throw new RangeError('El costo base de las acciones debe ser mayor a 0');
  }

  const requiredShares = input.contractsCount * multiplier;
  const grossPremiumCents = calculateOptionPremiumGrossCents(
    input.premiumPerShareCents,
    input.contractsCount,
    multiplier
  );

  const breakEvenPriceCents = Math.max(0, input.sharesCostBasisCents - input.premiumPerShareCents);

  const totalCostBasisCents = input.sharesCostBasisCents * requiredShares;

  // Retorno si el precio se mantiene plano (flat return = prima / costo base)
  const flatReturnBasisPoints = Math.round(
    (grossPremiumCents / totalCostBasisCents) * 10000
  );

  // Retorno máximo si es asignado (ganancia de capital + prima)
  const capitalGainPerShare = input.strikeCents - input.sharesCostBasisCents;
  const netGainPerShare = capitalGainPerShare + input.premiumPerShareCents;
  const maxReturnIfAssignedBasisPoints = Math.round(
    (netGainPerShare / input.sharesCostBasisCents) * 10000
  );

  const annualizedMaxReturnBasisPoints = Math.round(
    maxReturnIfAssignedBasisPoints * (365 / input.daysToExpiration)
  );

  return {
    strategyType: 'COVERED_CALL',
    symbol: input.symbol,
    underlyingPriceCents: input.underlyingPriceCents,
    strikeCents: input.strikeCents,
    premiumPerShareCents: input.premiumPerShareCents,
    contractsCount: input.contractsCount,
    daysToExpiration: input.daysToExpiration,
    requiredShares,
    grossPremiumCents,
    breakEvenPriceCents,
    flatReturnBasisPoints,
    maxReturnIfAssignedBasisPoints,
    annualizedMaxReturnBasisPoints,
  };
}
