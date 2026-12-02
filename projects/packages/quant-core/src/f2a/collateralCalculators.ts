import type { CspAdequacyCheck } from '@sixseven/contracts';

/**
 * Calcula el colateral exacto requerido para Cash-Secured Put en centavos.
 * Formula: StrikeCents * Multiplier * ContractsCount
 */
export function calculateCspCollateral(
  strikeCents: number,
  contractsCount: number,
  multiplier = 100
): number {
  if (!Number.isSafeInteger(strikeCents) || strikeCents <= 0) {
    throw new RangeError('El strike debe ser un entero seguro positivo en centavos');
  }
  if (!Number.isSafeInteger(contractsCount) || contractsCount <= 0) {
    throw new RangeError('El número de contratos debe ser un entero positivo');
  }
  if (!Number.isSafeInteger(multiplier) || multiplier <= 0) {
    throw new RangeError('El multiplicador debe ser un entero positivo');
  }

  const strikeBig = BigInt(strikeCents);
  const contractsBig = BigInt(contractsCount);
  const multBig = BigInt(multiplier);
  const totalBig = strikeBig * multBig * contractsBig;

  const total = Number(totalBig);
  if (!Number.isSafeInteger(total)) {
    throw new RangeError('El colateral requerido excede el límite de enteros seguros');
  }
  return total;
}

/**
 * Valida la suficiencia de efectivo libre para cubrir el colateral requerido de un CSP.
 */
export function validateCspCashAdequacy(
  totalCashCents: number,
  reservedCollateralCents: number,
  requiredCollateralCents: number
): CspAdequacyCheck {
  if (!Number.isSafeInteger(totalCashCents) || totalCashCents < 0) {
    throw new RangeError('El efectivo total debe ser un entero no negativo');
  }
  if (!Number.isSafeInteger(reservedCollateralCents) || reservedCollateralCents < 0) {
    throw new RangeError('El colateral reservado debe ser un entero no negativo');
  }
  if (!Number.isSafeInteger(requiredCollateralCents) || requiredCollateralCents <= 0) {
    throw new RangeError('El colateral requerido debe ser un entero positivo');
  }

  const freeCashCents = Math.max(0, totalCashCents - reservedCollateralCents);
  const isAdequate = freeCashCents >= requiredCollateralCents;
  const deficitCents = isAdequate ? 0 : requiredCollateralCents - freeCashCents;

  return {
    totalCashCents,
    reservedCollateralCents,
    availableFreeCashCents: freeCashCents,
    requiredCollateralCents,
    isAdequate,
    deficitCents,
  };
}

/**
 * Calcula el importe bruto total de la prima recibida por una opción en centavos.
 * Formula: PremiumPerShareCents * Multiplier * ContractsCount
 */
export function calculateOptionPremiumGrossCents(
  premiumPerShareCents: number,
  contractsCount: number,
  multiplier = 100
): number {
  if (!Number.isSafeInteger(premiumPerShareCents) || premiumPerShareCents < 0) {
    throw new RangeError('El precio de la prima por acción debe ser un entero no negativo en centavos');
  }
  if (!Number.isSafeInteger(contractsCount) || contractsCount <= 0) {
    throw new RangeError('El número de contratos debe ser un entero positivo');
  }
  if (!Number.isSafeInteger(multiplier) || multiplier <= 0) {
    throw new RangeError('El multiplicador debe ser un entero positivo');
  }

  const premiumBig = BigInt(premiumPerShareCents);
  const contractsBig = BigInt(contractsCount);
  const multBig = BigInt(multiplier);
  const totalBig = premiumBig * multBig * contractsBig;

  const total = Number(totalBig);
  if (!Number.isSafeInteger(total)) {
    throw new RangeError('El importe de la prima bruta excede el límite de enteros seguros');
  }
  return total;
}

