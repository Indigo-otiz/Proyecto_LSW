import { StoredFills } from './common.js';
import type { FillStore } from './common.js';
import type { Datastore, FillIntentLookup, FillRecord } from './types.js';
export interface InMemoryFillStore { rows: Map<string, FillRecord> }
export const createInMemoryFillStore = (): InMemoryFillStore => ({ rows: new Map() });
const copy = (f: FillRecord | undefined | null): FillRecord | null => f ? { ...f } : null;
export class InMemoryFills extends StoredFills {
  constructor(opts: { datastore: Datastore; store?: InMemoryFillStore; intentLookup?: FillIntentLookup }) {
    const rows = (opts.store ?? createInMemoryFillStore()).rows;
    const store: FillStore = {
      ready: async () => ({ ok: true, missing: [] }),
      last: async (a,b,o) => copy([...rows.values()].filter(f => f.accountId === a && f.broker === b && f.brokerOrderId === o).sort((a,b) => b.fillSeq-a.fillSeq)[0]),
      existing: async i => [...rows.values()].filter(f => f.accountId === i.accountId && f.broker === i.broker && ((f.brokerOrderId === i.brokerOrderId && f.cumulativeQty === i.cumulativeQty) || (i.execId != null && f.execId === i.execId))).map(f => ({ ...f })),
      get: async id => copy(rows.get(id)),
      insert: async f => {
        if ([...rows.values()].some(r => r.fillId === f.fillId || (r.accountId === f.accountId && r.broker === f.broker && ((r.brokerOrderId === f.brokerOrderId && (r.fillSeq === f.fillSeq || r.cumulativeQty === f.cumulativeQty)) || (f.execId !== null && r.execId === f.execId))))) return false;
        rows.set(f.fillId, { ...f }); return true;
      },
      mark: async (f,at) => {
        const r = rows.get(f.fillId); if (!r || r.revision !== f.revision || r.ownerRef !== f.ownerRef || r.applied) return false;
        rows.set(f.fillId, { ...r, applied: true, appliedAt: at, revision: r.revision + 1 }); return true;
      },
      pending: async (a,o,after,limit) => [...rows.values()].filter(f => f.accountId === a && f.ownerRef === o && !f.applied && (!after || f.fillId > after)).sort((a,b) => a.fillId.localeCompare(b.fillId)).slice(0,limit).map(f => ({ ...f })),
    };
    super(opts.datastore, false, store, opts.intentLookup);
  }
}
