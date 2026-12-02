// Consumidor de REFERENCIA del contrato CAS acordado con D (solo pruebas): cada método lee la vista que decide, la usa como
// precondición y encadena la vista devuelta por cada escritura. No es el servicio de D ni lo sustituye.
import { JournalError, isJournalError } from '../../projects/rest-api/options_api/src/journal/index.js';
import type { JournalOrderIntentRepository } from '../../projects/rest-api/options_api/src/journal/index.js';

export interface BrokerDouble {
  sent: string[];
  send(clientOrderId: string): Promise<{ brokerOrderId: string }>;
}

export const newBrokerDouble = (opts: { delayMs?: number } = {}): BrokerDouble => {
  const sent: string[] = [];
  return {
    sent,
    async send(clientOrderId) {
      sent.push(clientOrderId);
      if (opts.delayMs) await new Promise((r) => setTimeout(r, opts.delayMs));
      return { brokerOrderId: `BRK-${sent.length}` };
    },
  };
};

export class ReferenceOrderFlow {
  constructor(private readonly repo: JournalOrderIntentRepository, private readonly broker: BrokerDouble) {}

  /** Antes del envío: `CREATED→SUBMITTED` confirmado por el almacén; un conflicto o fallo impide llamar al broker. */
  async submit(id: string): Promise<{ outcome: 'ACCEPTED' | 'NOT_SENT_CONFLICT' | 'NOT_CREATED'; revision?: number }> {
    const view = await this.repo.findIntentById(id);
    if (!view || view.status !== 'CREATED') return { outcome: 'NOT_CREATED' };
    let submitted;
    try {
      submitted = await this.repo.updateStatusIf(id, 'SUBMITTED', {}, { expectedRevision: view.revision, expectedStatus: view.status });
    } catch (e) {
      if (isJournalError(e) && e.code === 'JOURNAL_CONFLICT') return { outcome: 'NOT_SENT_CONFLICT' };
      throw e;
    }
    const res = await this.broker.send(submitted.clientOrderId);
    const accepted = await this.repo.updateStatusIf(id, 'ACCEPTED', { brokerOrderId: res.brokerOrderId, lastErrorMessage: null }, { expectedRevision: submitted.revision, expectedStatus: submitted.status });
    return { outcome: 'ACCEPTED', revision: accepted.revision };
  }
}

export { JournalError };
