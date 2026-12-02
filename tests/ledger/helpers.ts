// Ayudas de las pruebas del libro. Todo sintético; ningún destino es remoto.
import { randomUUID } from 'node:crypto';
import type { LedgerEntryInput, LedgerPort } from '../../projects/rest-api/options_api/src/ledger/index.js';

export { OWNER_A, OWNER_B, codeOf, scopeFor } from '../journal/helpers.js';

/** Depósito manual válido (la procedencia más simple de M2a). */
export function deposit(accountId: string, seq: number, over: Partial<LedgerEntryInput> = {}): LedgerEntryInput {
  return {
    accountId, seq, movementType: 'DEPOSIT_CASH', amountCents: 100_000, balanceAfterCents: 100_000 * seq, reservedAfterCents: 0,
    referenceType: 'MANUAL_DEPOSIT', referenceId: `dep-${randomUUID().slice(0, 12)}`, description: 'depósito de prueba', actor: 'prueba@ficticio.test', ...over,
  };
}

/** Reserva de colateral de una intención. */
export function reserve(accountId: string, seq: number, intentId: string, over: Partial<LedgerEntryInput> = {}): LedgerEntryInput {
  return {
    accountId, seq, movementType: 'RESERVE_COLLATERAL', amountCents: 40_000, balanceAfterCents: 100_000, reservedAfterCents: 40_000,
    referenceType: 'ORDER_INTENT', referenceId: intentId, description: 'reserva de colateral', ...over,
  };
}

/** Anexa en orden `n` depósitos y devuelve las entradas confirmadas. */
export async function seed(port: LedgerPort, scope: Parameters<LedgerPort['readLast']>[0], accountId: string, n: number) {
  const out = [];
  for (let i = 1; i <= n; i++) {
    const r = await port.appendLedger(scope, deposit(accountId, i));
    if (r.outcome !== 'NEW') throw new Error(`siembra falló en ${i}: ${r.outcome}`);
    out.push(r.entry);
  }
  return out;
}
