import type { F2ACashRepositoryPort } from '../../../repositories/f2a/ports.js';

/**
 * DIF-2: sin idempotencia durable de reserva/asiento no hay movimiento de caja posible en el camino aislado. Cualquier
 * mutación se rechaza SIN delegar, así que ningún efecto parcial es posible por construcción.
 */
export class FinancialEffectsDisabledError extends Error {
  constructor() {
    super('Los efectos financieros están deshabilitados en el modo aislado hasta contar con idempotencia durable.');
    this.name = 'FinancialEffectsDisabledError';
  }
}

/** Solo lectura delegada; `reserveCash`, `releaseCash`, `creditCash`, `debitCash` y `recordLedgerEntry` lanzan. */
export function createFailClosedCashPort(reads: Pick<F2ACashRepositoryPort, 'getAccountCash' | 'listLedgerEntries'>): F2ACashRepositoryPort {
  const refuse = async (): Promise<never> => { throw new FinancialEffectsDisabledError(); };
  return {
    getAccountCash: (accountId) => reads.getAccountCash(accountId),
    listLedgerEntries: (accountId) => reads.listLedgerEntries(accountId),
    reserveCash: refuse,
    releaseCash: refuse,
    creditCash: refuse,
    debitCash: refuse,
    recordLedgerEntry: refuse,
  };
}
