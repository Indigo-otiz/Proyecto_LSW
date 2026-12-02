import { JournalError } from '../journal/errors.js';
import { StoredFills, validateFillRecord } from './common.js';
import type { FillStore } from './common.js';
import type { FillIntentLookup, FillRecord } from './types.js';

const TABLE = 'f2a_broker_fills';
const fields = {
  fillId: 'id', accountId: 'account_id', intentId: 'intent_id', instrument: 'instrument', broker: 'broker', brokerOrderId: 'broker_order_id',
  execId: 'exec_id', cumulativeQty: 'cumulative_qty', cumulativeNotionalCents: 'cumulative_notional_cents', incrementQty: 'increment_qty',
  incrementNotionalCents: 'increment_notional_cents', ownerRef: 'owner_ref', fillSeq: 'fill_seq', key: 'natural_key', payloadHash: 'payload_hash',
  revision: 'revision', applied: 'applied', createdAt: 'created_at', appliedAt: 'applied_at',
} as const;
const SELECT = Object.values(fields).join(',');
const numeric = new Set(['cumulativeQty','cumulativeNotionalCents','incrementQty','incrementNotionalCents','fillSeq','revision']);
const quoted = (v: string) => JSON.stringify(v);
const eq = (v: string) => `eq.${v}`;
const query = (f: Record<string,string>) => `${TABLE}?${new URLSearchParams({select:SELECT,...f})}`;
function fromRow(row: Record<string,unknown>): FillRecord {
  const data: Record<string,unknown> = {};
  for (const [key,column] of Object.entries(fields)) {
    const value = row[column];
    data[key] = numeric.has(key) ? (typeof value === 'number' || typeof value === 'string' && /^\d+$/.test(value) ? Number(value) : NaN) : value;
  }
  for (const key of ['createdAt','appliedAt']) if (typeof data[key] === 'string' && Number.isFinite(Date.parse(data[key] as string))) data[key] = new Date(data[key] as string).toISOString();
  return validateFillRecord(data as unknown as FillRecord);
}
export interface PostgresFillsOptions { restBaseUrl: string; apiKey?: string; http?: typeof fetch; timeoutMs?: number; intentLookup?: FillIntentLookup }
export class PostgresFills extends StoredFills {
  constructor(opts: PostgresFillsOptions) {
    if (!opts?.restBaseUrl) throw new JournalError('JOURNAL_CONTRACT');
    const base = opts.restBaseUrl.replace(/\/+$/,''); const http = opts.http ?? fetch; const timeoutMs = opts.timeoutMs ?? 3000;
    const request = async (method: string, path: string, body?: unknown): Promise<{status:number;body:unknown}> => {
      const headers: Record<string,string> = {Accept:'application/json'};
      if (opts.apiKey) { headers.apikey=opts.apiKey; headers.Authorization=`Bearer ${opts.apiKey}`; }
      if (body !== undefined) { headers['Content-Type']='application/json'; headers.Prefer='resolution=ignore-duplicates,return=representation'; }
      try { const res = await http(`${base}/${path}`,{method,headers,body:body===undefined?null:JSON.stringify(body),signal:AbortSignal.timeout(timeoutMs)});
        const raw = await res.text(); return {status:res.status,body:raw?JSON.parse(raw):null};
      } catch { throw new JournalError('JOURNAL_UNAVAILABLE'); }
    };
    const fail = (r: {status:number;body:unknown}): never => {
      const code = String((r.body as {code?:unknown})?.code ?? '');
      if (r.status===404 || ['42703','42P01','PGRST204','PGRST205'].includes(code)) throw new JournalError('JOURNAL_NOT_READY');
      throw new JournalError('JOURNAL_UNAVAILABLE');
    };
    const rows = async (path: string): Promise<FillRecord[]> => {
      const r=await request('GET',path); if(r.status<200||r.status>=300)fail(r);
      if(!Array.isArray(r.body))throw new JournalError('JOURNAL_CONTRACT');
      return r.body.map(fromRow);
    };
    const store: FillStore = {
      ready: async () => {
        const r=await request('GET',query({limit:'0'}));
        if(r.status>=200&&r.status<300)return {ok:true,missing:[]};
        if(r.status===404||['42703','42P01','PGRST204','PGRST205'].includes(String((r.body as {code?:unknown})?.code)))return {ok:false,missing:[TABLE],reason:'SCHEMA'};
        return {ok:false,missing:[],reason:'UNAVAILABLE'};
      },
      last: async (accountId,broker,order) => (await rows(query({account_id:eq(accountId),broker:eq(broker),broker_order_id:eq(order),order:'fill_seq.desc',limit:'1'})))[0]??null,
      existing: async i => rows(query({account_id:eq(i.accountId),broker:eq(i.broker),
        or:`(and(broker_order_id.eq.${quoted(i.brokerOrderId)},cumulative_qty.eq.${i.cumulativeQty})${i.execId!=null?`,exec_id.eq.${quoted(i.execId)}`:''})`,limit:'2'})),
      get: async id => (await rows(query({id:eq(id),limit:'1'})))[0]??null,
      insert: async f => {
        const row=Object.fromEntries(Object.entries(fields).map(([key,col])=>[col,f[key as keyof FillRecord]]));
        const r=await request('POST',TABLE,row);
        if(r.status===409)return false;
        if(r.status<200||r.status>=300)fail(r);
        if(!Array.isArray(r.body))throw new JournalError('JOURNAL_UNAVAILABLE');
        if(r.body.length===0)return false;
        const stored=fromRow(r.body[0]);
        if(stored.fillId!==f.fillId||stored.payloadHash!==f.payloadHash||stored.ownerRef!==f.ownerRef||stored.fillSeq!==f.fillSeq)throw new JournalError('JOURNAL_UNAVAILABLE');
        return true;
      },
      mark: async (f,at) => {
        const r=await request('PATCH',query({id:eq(f.fillId),account_id:eq(f.accountId),owner_ref:eq(f.ownerRef),revision:`eq.${f.revision}`,applied:'eq.false'}),{applied:true,applied_at:at,revision:f.revision+1});
        if(r.status<200||r.status>=300)fail(r);
        if(!Array.isArray(r.body))throw new JournalError('JOURNAL_UNAVAILABLE');
        return r.body.length===1;
      },
      pending: async (accountId,owner,after,limit) => rows(query({account_id:eq(accountId),owner_ref:eq(owner),applied:'eq.false',...(after?{id:`gt.${after}`} : {}),order:'id.asc',limit:String(limit)})),
    };
    super('POSTGRES_SUPABASE',true,store,opts.intentLookup,timeoutMs);
  }
}
