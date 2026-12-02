import type { CoveredCallAdequacyCheck } from '@sixseven/contracts';

/**
 * Calcula el número exacto de acciones requeridas para cubrir una posición Covered Call.
 * Formula: ContractsCount * Multiplier (típicamente 100 acciones por contrato).
 */
export function calculateCoveredCallRequiredShares(
  contractsCount: number,
  multiplier = 100
): number {
  if (!Number.isSafeInteger(contractsCount) || contractsCount <= 0) {
    throw new RangeError('El número de contratos debe ser un entero positivo');
  }
  if (!Number.isSafeInteger(multiplier) || multiplier <= 0) {
    throw new RangeError('El multiplicador debe ser un entero positivo');
  }

  const shares = contractsCount * multiplier;
  if (!Number.isSafeInteger(shares)) {
    throw new RangeError('El número de acciones requeridas excede el rango de enteros seguros');
  }
  return shares;
}

/**
 * Valida si las acciones poseídas son suficientes para cubrir la venta de Covered Calls.
 */
export function validateCoveredCallCoverage(
  heldShares: number,
  committedShares: number,
  contractsCount: number,
  multiplier = 100
): CoveredCallAdequacyCheck {
  if (!Number.isSafeInteger(heldShares) || heldShares < 0) {
    throw new RangeError('Las acciones en posesión deben ser un entero no negativo');
  }
  if (!Number.isSafeInteger(committedShares) || committedShares < 0) {
    throw new RangeError('Las acciones comprometidas deben ser un entero no negativo');
  }
  const requiredShares = calculateCoveredCallRequiredShares(contractsCount, multiplier);

  const availableShares = Math.max(0, heldShares - committedShares);
  const isAdequate = availableShares >= requiredShares;
  const deficitShares = isAdequate ? 0 : requiredShares - availableShares;

  return {
    heldShares,
    committedShares,
    availableShares,
    requiredShares,
    isAdequate,
    deficitShares,
  };
}
