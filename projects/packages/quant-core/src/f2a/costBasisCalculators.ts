import type {
  CspAssignmentResult,
  CoveredCallAssignmentResult,
} from '@sixseven/contracts';

/**
 * Calcula el resultado contable y costo base efectivo al ser asignado un Cash-Secured Put.
 * En asignación CSP:
 * - Se adquieren (Contracts * Multiplier) acciones.
 * - Se desembolsa (Strike * Multiplier * Contracts) centavos de efectivo.
 * - La prima neta recibida previamente amortiza el costo de adquisición de las acciones:
 *   Costo Base Total = Desembolso Total - Prima Neta Recibida.
 *   Costo Base Unitario Por Acción = Costo Base Total / Acciones Adquiridas (redondeo bancario al centavo).
 */
export function calculateCspAssignmentResult(
  strikeCents: number,
  contractsCount: number,
  netPremiumReceivedCents: number,
  multiplier = 100
): CspAssignmentResult {
  if (!Number.isSafeInteger(strikeCents) || strikeCents <= 0) {
    throw new RangeError('El strike debe ser un entero positivo en centavos');
  }
  if (!Number.isSafeInteger(contractsCount) || contractsCount <= 0) {
    throw new RangeError('El número de contratos debe ser un entero positivo');
  }
  if (!Number.isSafeInteger(netPremiumReceivedCents) || netPremiumReceivedCents < 0) {
    throw new RangeError('La prima neta recibida debe ser un entero no negativo');
  }
  if (!Number.isSafeInteger(multiplier) || multiplier <= 0) {
    throw new RangeError('El multiplicador debe ser un entero positivo');
  }

  const sharesAcquired = contractsCount * multiplier;
  const totalCashDisbursed = strikeCents * sharesAcquired;
  const effectiveCostBasisTotal = Math.max(0, totalCashDisbursed - netPremiumReceivedCents);

  // Redondeo bancario al centavo más cercano
  const effectiveCostBasisPerShare = Math.round(effectiveCostBasisTotal / sharesAcquired);

  return {
    sharesAcquired,
    strikeCents,
    totalCashDisbursedCents: totalCashDisbursed,
    netPremiumAmortizedCents: netPremiumReceivedCents,
    effectiveCostBasisTotalCents: effectiveCostBasisTotal,
    effectiveCostBasisPerShareCents: effectiveCostBasisPerShare,
  };
}

/**
 * Calcula el resultado contable y P&L realizado al ser asignado un Covered Call.
 * En asignación CC:
 * - Se entregan/venden (Contracts * Multiplier) acciones al precio Strike.
 * - Se recibe (Strike * Multiplier * Contracts) centavos de efectivo.
 * - El P&L realizado total es: (Ingreso por Venta - Costo Inicial de las Acciones) + Prima Neta Recibida.
 */
export function calculateCoveredCallAssignmentResult(
  strikeCents: number,
  contractsCount: number,
  stockInitialCostBasisCents: number,
  netPremiumReceivedCents: number,
  multiplier = 100
): CoveredCallAssignmentResult {
  if (!Number.isSafeInteger(strikeCents) || strikeCents <= 0) {
    throw new RangeError('El strike debe ser un entero positivo en centavos');
  }
  if (!Number.isSafeInteger(contractsCount) || contractsCount <= 0) {
    throw new RangeError('El número de contratos debe ser un entero positivo');
  }
  if (!Number.isSafeInteger(stockInitialCostBasisCents) || stockInitialCostBasisCents < 0) {
    throw new RangeError('El costo base inicial de acciones debe ser un entero no negativo');
  }
  if (!Number.isSafeInteger(netPremiumReceivedCents) || netPremiumReceivedCents < 0) {
    throw new RangeError('La prima neta recibida debe ser un entero no negativo');
  }
  if (!Number.isSafeInteger(multiplier) || multiplier <= 0) {
    throw new RangeError('El multiplicador debe ser un entero positivo');
  }

  const sharesSold = contractsCount * multiplier;
  const totalCashReceived = strikeCents * sharesSold;
  const stockCostTotal = stockInitialCostBasisCents * sharesSold;

  const realizedPnl = (totalCashReceived - stockCostTotal) + netPremiumReceivedCents;

  return {
    sharesSold,
    strikeCents,
    totalCashReceivedCents: totalCashReceived,
    stockInitialCostBasisCents,
    netPremiumReceivedCents,
    realizedPnlCents: realizedPnl,
  };
}
