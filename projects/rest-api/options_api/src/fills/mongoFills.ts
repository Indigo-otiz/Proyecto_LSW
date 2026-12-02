import type { Db, Document } from 'mongodb';
import { JournalError } from '../journal/errors.js';
import { StoredFills, validateFillRecord } from './common.js';
import type { FillStore } from './common.js';
import type { FillIntentLookup, FillRecord, JournalReadiness } from './types.js';
const SEQ = {accountId:1,broker:1,brokerOrderId:1,fillSeq:1};
const CUM = {accountId:1,broker:1,brokerOrderId:1,cumulativeQty:1};
const EXEC = {accountId:1,broker:1,execId:1};
const PENDING = {accountId:1,ownerRef:1,applied:1,_id:1};
const same = (a: unknown,b: unknown) => JSON.stringify(a)===JSON.stringify(b);
export interface MongoFillsOptions { db: Pick<Db,'collection'|'listCollections'>; collectionName?: string; timeoutMs?: number; intentLookup?: FillIntentLookup }
export class MongoFills extends StoredFills {
  constructor(opts: MongoFillsOptions) {
    if(!opts?.db)throw new JournalError('JOURNAL_CONTRACT');
    const db=opts.db; const name=opts.collectionName??'brokerFills'; const timeoutMs=opts.timeoutMs??3000;
    const col=()=>db.collection<Document>(name);
    const ready=async (): Promise<JournalReadiness> => {
      const collections=await db.listCollections({name},{nameOnly:true,maxTimeMS:timeoutMs}).toArray();
      if(!collections.length)return {ok:false,missing:[name],reason:'SCHEMA'};
      const indexes=await col().indexes({maxTimeMS:timeoutMs}); const missing:string[]=[];
      for(const [label,key,unique,partial] of [['seq',SEQ,true,undefined],['cumulative',CUM,true,undefined],['exec',EXEC,true,{execId:{$type:'string'}}],['pending',PENDING,false,undefined]] as const){
        if(!indexes.some(i=>same(i.key,key)&&(i.unique===true)===unique&&same(i.partialFilterExpression,partial)))missing.push(`${name}:${label}`);
      }
      return missing.length?{ok:false,missing,reason:'SCHEMA'}:{ok:true,missing:[]};
    };
    const ensure=async()=>{const r=await ready();if(!r.ok)throw new JournalError('JOURNAL_NOT_READY');};
    const fromDoc=(d:Document):FillRecord=>{const {_id,...rest}=d;return validateFillRecord({...rest,fillId:String(_id)} as FillRecord);};
    const store:FillStore={
      ready,beforeWrite:ensure,afterWrite:ensure,
      last:async(accountId,broker,brokerOrderId)=>{await ensure();const ds=await col().find({accountId,broker,brokerOrderId},{maxTimeMS:timeoutMs}).sort({fillSeq:-1}).limit(1).toArray();return ds[0]?fromDoc(ds[0]):null;},
      existing:async i=>{await ensure();const $or:Document[]=[{brokerOrderId:i.brokerOrderId,cumulativeQty:i.cumulativeQty}];if(i.execId!=null)$or.push({execId:i.execId});return (await col().find({accountId:i.accountId,broker:i.broker,$or},{maxTimeMS:timeoutMs}).limit(2).toArray()).map(fromDoc);},
      get:async id=>{await ensure();const d=await col().findOne({_id:id as never},{maxTimeMS:timeoutMs});return d?fromDoc(d):null;},
      insert:async f=>{const {fillId,...rest}=f;try{const r=await col().insertOne({_id:fillId as never,...rest});if(!r.acknowledged)throw new JournalError('JOURNAL_UNAVAILABLE');return true;}catch(e){if((e as {code?:number}).code===11000)return false;throw new JournalError('JOURNAL_UNAVAILABLE');}},
      mark:async(f,at)=>{const r=await col().updateOne({_id:f.fillId as never,accountId:f.accountId,ownerRef:f.ownerRef,revision:f.revision,applied:false},{$set:{applied:true,appliedAt:at},$inc:{revision:1}});if(!r.acknowledged)throw new JournalError('JOURNAL_UNAVAILABLE');return r.modifiedCount===1;},
      pending:async(accountId,ownerRef,after,limit)=>{await ensure();return(await col().find({accountId,ownerRef,applied:false,...(after?{_id:{$gt:after as never}}:{})},{maxTimeMS:timeoutMs}).sort({_id:1}).limit(limit).toArray()).map(fromDoc);},
    };
    super('MONGODB',true,store,opts.intentLookup,timeoutMs);
  }
}
