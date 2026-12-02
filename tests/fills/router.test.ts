import { describe, expect, it, vi } from 'vitest';
import * as api from '../../projects/rest-api/options_api/src/fills/index.js';
import { codeOf } from '../journal/helpers.js';
describe('router FillPort aislado',()=>{
  it('existe como contrato propio del puerto, sin cambiar el router del journal',()=>expect(api.createFillRouter).toBeTypeOf('function'));
  it('solo selecciona el almacen autenticado; sanea lectura fallida y rechaza memoria sin opt-in',async()=>{
    const pg=new api.InMemoryFills({datastore:'POSTGRES_SUPABASE'}); const mg=new api.InMemoryFills({datastore:'MONGODB'});
    const touched=vi.spyOn(mg,'ready'); const principal={email:'owner@example.invalid',datastore:'POSTGRES_SUPABASE' as const,sid:'sid'};
    const router=api.createFillRouter({mode:'isolated',ports:{POSTGRES_SUPABASE:pg,MONGODB:mg},allowNonDurable:true});
    const {port,scope}=await router.portFor(principal);expect(port.datastore).toBe('POSTGRES_SUPABASE');expect(touched).not.toHaveBeenCalled();
    expect(await codeOf(router.portFor(principal,{requestedDatastore:'MONGODB'}))).toBe('JOURNAL_CONTRACT');
    vi.spyOn(pg,'getById').mockRejectedValue(new Error('https://user:SECRET@external.invalid'));
    const e=await port.getById(scope,'11111111-1111-4111-8111-111111111111').catch(e=>e);
    expect(e.code).toBe('JOURNAL_UNAVAILABLE');expect(`${e.message}${e.stack}${JSON.stringify(e)}`).not.toMatch(/SECRET|external.invalid/);
    const strict=api.createFillRouter({mode:'isolated',ports:{POSTGRES_SUPABASE:pg}});
    expect(await codeOf(strict.portFor(principal))).toBe('JOURNAL_NOT_READY');
  });
});
