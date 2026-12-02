// Ayudas compartidas de las pruebas del journal por almacén. Todo es sintético; ningún destino es remoto.
import { randomUUID } from 'node:crypto';
import type { BrokerOrderIntent } from '@sixseven/contracts';
import type { JournalScope, OrderJournalPort } from '../../projects/rest-api/options_api/src/journal/index.js';

export const OWNER_A = 'duena-a@ficticio.test';
export const OWNER_B = 'duena-b@ficticio.test';

export const scopeFor = (port: Pick<OrderJournalPort, 'datastore'>, ownerRef = OWNER_A, sid = 'sid-prueba-0001'): JournalScope => ({
  datastore: port.datastore,
  ownerRef,
  sid,
});

let counter = 0;
/** Intención válida contra `BrokerOrderIntentSchema`, con identificadores únicos por llamada. */
export function makeIntent(accountId: string, over: Partial<BrokerOrderIntent> = {}): BrokerOrderIntent {
  counter += 1;
  const now = new Date(Date.UTC(2026, 10, 18, 12, 0, 0, counter)).toISOString();
  return {
    id: randomUUID(),
    clientOrderId: `ord-${randomUUID().slice(0, 18)}`,
    accountId,
    ownerRef: OWNER_A,
    broker: 'ALPACA',
    strategyType: 'CASH_SECURED_PUT',
    symbol: 'SPY',
    optionSymbol: 'SPY261218P00400000',
    orderAction: 'SELL_TO_OPEN',
    contractsCount: 1,
    strikeCents: 40000,
    limitPriceCents: 150,
    orderType: 'LIMIT',
    requiredCollateralCents: 4000000,
    requiredShares: 0,
    status: 'CREATED',
    brokerOrderId: null,
    filledQuantity: 0,
    filledAvgPriceCents: null,
    lastErrorMessage: null,
    createdAt: now,
    updatedAt: now,
    ...over,
  };
}

/** Código de un error del journal, o `null` si la promesa se resolvió. */
export async function codeOf(p: Promise<unknown>): Promise<string | null> {
  try { await p; return null; } catch (e) { return (e as { code?: string }).code ?? `OTRO:${String(e)}`; }
}
