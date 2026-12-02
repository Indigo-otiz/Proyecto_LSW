import type { BrokerCredentials, BrokerListedOrder, BrokerReadPort, SupportedBroker } from '@sixseven/contracts';
import type { F2AOrderIntentRepositoryPort } from '../../repositories/f2a/ports.js';

export type ListedOrderOrigin = 'SIXSEVEN' | 'EXTERNAL';
export interface OriginatedOrder extends BrokerListedOrder { origin: ListedOrderOrigin }

export class BrokerReadUnavailableError extends Error {
  constructor(message: string) { super(message); this.name = 'BrokerReadUnavailableError'; }
}

/**
 * Lectura de órdenes externas y posiciones del broker (4.11, D0-14). Solo lectura: no escribe en el libro ni en las
 * intenciones. Una orden que no corresponde a una intención propia se presenta como EXTERNA; incorporarla al libro
 * exige una conciliación explícita aparte. Sin lectura con procedencia de respuesta del broker no hay datos.
 */
export class BrokerReadService {
  constructor(
    private readonly readers: ReadonlyMap<SupportedBroker, BrokerReadPort>,
    private readonly orderRepo: F2AOrderIntentRepositoryPort
  ) {}

  private reader(broker: SupportedBroker): BrokerReadPort {
    const r = this.readers.get(broker);
    if (!r) throw new BrokerReadUnavailableError(`No hay lectura de ${broker} disponible`);
    return r;
  }

  async listOrdersWithOrigin(broker: SupportedBroker, accountId: string, credentials: BrokerCredentials): Promise<OriginatedOrder[]> {
    const read = await this.reader(broker).listOrders(credentials);
    if (read.provenance !== 'BROKER_RESPONSE') throw new BrokerReadUnavailableError('La lectura de órdenes no proviene del broker');
    const ours = new Set((await this.orderRepo.listByAccount(accountId)).map((i) => i.brokerOrderId).filter((id): id is string => !!id));
    return read.orders.map((o) => ({ ...o, origin: ours.has(o.brokerOrderId) ? 'SIXSEVEN' : 'EXTERNAL' }));
  }

  /** Acciones disponibles del subyacente según el broker; `null` si no hay una lectura confiable (no se aprueba). */
  async getShares(broker: SupportedBroker, symbol: string, credentials: BrokerCredentials): Promise<number | null> {
    let read;
    try { read = await this.reader(broker).getPositions(credentials); } catch { return null; }
    if (read.provenance !== 'BROKER_RESPONSE') return null;
    const mine = read.positions.filter((p) => p.symbol.toUpperCase() === symbol.toUpperCase());
    // Defensa en profundidad: cualquier cantidad o total no finito, negativo o fraccionario invalida la lectura (NaN < n es falso y aprobaría).
    if (mine.some((p) => !Number.isSafeInteger(p.quantity) || p.quantity < 0)) return null;
    const total = mine.reduce((n, p) => n + p.quantity, 0);
    return Number.isSafeInteger(total) && total >= 0 ? total : null;
  }
}
