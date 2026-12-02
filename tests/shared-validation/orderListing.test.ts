import {afterEach,beforeAll,describe,it,expect,vi} from 'vitest';
import type {Request,Response} from 'express';
import {OrderIntentController} from '../../projects/rest-api/options_api/dist/controllers/f2a/orderIntentController.js';
import {OrderIntentService} from '../../projects/rest-api/options_api/dist/services/f2a/orderIntentService.js';
import {InMemoryF2ARepository} from '../../projects/rest-api/options_api/dist/repositories/f2a/inMemoryF2aRepository.js';
import {DualDatabaseManager} from '../../projects/rest-api/options_api/dist/persistence/dualDatabaseManager.js';
import {UNCONFIGURED_SHARED_PERSISTENCE} from '../../projects/rest-api/options_api/dist/services/f2a/sharedPersistencePort.js';
import type {BrokerOrderIntent} from '@sixseven/contracts';
import {legacyController} from './legacyControllers.js';
let Legacy:typeof OrderIntentController;
beforeAll(async()=>{Legacy=(await legacyController('orderIntentController')).OrderIntentController;});
afterEach(()=>vi.restoreAllMocks());
describe('combined order listing',()=>{
 for(const accountId of [undefined,'account'])for(const failPersistent of [false,true]){
  it(`preserves HTTP listing, account=${accountId}, persistent failure=${failPersistent}`,async()=>{
   for(const Controller of [Legacy,OrderIntentController]){
    const memory=[{id:'m1',clientOrderId:'same',source:'memory'},{id:'m2',source:'memory'},{source:'missing-key'}];
    const persisted=[{id:'p1',clientOrderId:'same',source:'db'},{id:'m2',source:'db'},{id:'p3',clientOrderId:'new',source:'db'},{source:'missing-key'},{id:'different',clientOrderId:'new'}];
    const listOrderIntents=vi.fn();failPersistent?listOrderIntents.mockRejectedValue(new Error('db unavailable')):listOrderIntents.mockResolvedValue(persisted);
    const port={...UNCONFIGURED_SHARED_PERSISTENCE,listOrderIntents};
    vi.spyOn(DualDatabaseManager,'getInstance').mockReturnValue(port as unknown as DualDatabaseManager);
    const repo=new InMemoryF2ARepository();
    const listByAccount=vi.spyOn(repo,'listByAccount').mockResolvedValue(memory as unknown as BrokerOrderIntent[]);
    const service=new OrderIntentService(repo,repo,repo,undefined,undefined,port);
    const controller=new Controller(service);let code=0,payload:unknown;const next=vi.fn();
    const response={status(n:number){code=n;return this;},json(value:unknown){payload=value;return this;}};
    await controller.listIntents({query:accountId?{accountId}:{}} as unknown as Request,response as unknown as Response,next);
    expect(code).toBe(200);expect(payload).toEqual({success:true,data:failPersistent?[memory[0],memory[1]]:[memory[0],memory[1],persisted[2]]});
    expect(listByAccount).toHaveBeenCalledExactlyOnceWith(accountId||'');expect(listOrderIntents).toHaveBeenCalledExactlyOnceWith(accountId);expect(next).not.toHaveBeenCalled();vi.restoreAllMocks();
   }
  });
 }
 it('keeps local list semantics and forwards memory failures without calling persistence',async()=>{
  for(const Controller of [Legacy,OrderIntentController]){
   const repo=new InMemoryF2ARepository(),failure=new Error('memory failure');
   vi.spyOn(repo,'listByAccount').mockRejectedValue(failure);
   const port={...UNCONFIGURED_SHARED_PERSISTENCE,listOrderIntents:vi.fn().mockResolvedValue([])};
   vi.spyOn(DualDatabaseManager,'getInstance').mockReturnValue(port as unknown as DualDatabaseManager);
   const service=new OrderIntentService(repo,repo,repo,undefined,undefined,port);
   const next=vi.fn();await new Controller(service).listIntents({query:{}} as unknown as Request,{} as Response,next);
   expect(next).toHaveBeenCalledExactlyOnceWith(failure);expect(port.listOrderIntents).not.toHaveBeenCalled();
   await expect(service.listIntents('local')).rejects.toBe(failure);vi.restoreAllMocks();
  }
 });
});
