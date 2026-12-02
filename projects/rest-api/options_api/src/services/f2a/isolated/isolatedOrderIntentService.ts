import type { CreateOrderIntentInput } from '@sixseven/contracts';
import { OrderIntentCore } from '../orderIntentCore.js';
import { FinancialEffectsDisabledError } from './failClosedCashPort.js';

/**
 * Servicio de intenciones del modo aislado: las reglas son las del núcleo (una sola copia); no sobrescribe los ganchos
 * del gestor heredado y rechaza, antes de cualquier I/O, la intención que exige reservar colateral (DIF-2).
 */
export class IsolatedOrderIntentService extends OrderIntentCore {
  protected override comparesLimitPrice(): boolean { return true; }

  protected override assertFinancialEffectsAllowed(input: CreateOrderIntentInput): void {
    if (input.strategyType === 'CASH_SECURED_PUT' && input.orderAction === 'SELL_TO_OPEN') throw new FinancialEffectsDisabledError();
  }
}
