import type { CashSource } from '../../repositories/f2a/ports.js';

// Reglas puras de caja, sin dependencias de persistencia: las comparte el camino aislado (OJP-13) y cashService las reexporta.
/**
 * Cero distinto de ausente: un saldo 0 se conserva; si no hay saldo conocido el importe es 0 y la procedencia DEFAULT.
 * Un saldo leído de persistencia no se presenta como saldo del broker: su procedencia es DEFAULT hasta que un adaptador lo consulte.
 */
export function cashCentsFromStored(totalCashUSD: unknown): number {
  return typeof totalCashUSD === 'number' && Number.isFinite(totalCashUSD) && totalCashUSD >= 0 ? Math.round(totalCashUSD * 100) : 0;
}

/**
 * Solo un saldo consultado al broker (BROKER) puede aprobar colateral para una transmisión PAPER.
 * DEFAULT (semillas, filas guardadas, ausente) y PLATFORM_LEDGER (libro interno) sirven para simular, no para transmitir.
 */
export function isCollateralApprovedForTransmission(source: CashSource | undefined): boolean {
  return source === 'BROKER';
}
