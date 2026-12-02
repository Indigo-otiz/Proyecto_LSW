import { randomUUID } from 'node:crypto';
import { InMemoryFills, createFillIntentLookup } from '../../projects/rest-api/options_api/src/fills/index.js';
import { InMemoryOrderJournal } from '../../projects/rest-api/options_api/src/journal/index.js';
import * as ledgerApi from '../../projects/rest-api/options_api/src/ledger/index.js';
import { makeIntent, scopeFor } from '../journal/helpers.js';
import { runFillLedgerContract } from './ledgerContract.js';
runFillLedgerContract('memoria',async()=>{
  const j=new InMemoryOrderJournal({datastore:'MONGODB'});const port=new InMemoryFills({datastore:'MONGODB',intentLookup:createFillIntentLookup(j)});
  const ledger=new ledgerApi.InMemoryLedger({datastore:'MONGODB',fillLookup:ledgerApi.createLedgerFillLookup?.(port)});
  return {port,reopen:()=>port,ledger,account:async()=>randomUUID(),intent:async(accountId)=>{const id=randomUUID();await j.append(scopeFor(j),makeIntent(accountId,{id,brokerOrderId:`ord-${id}`}));return id;}};
});
