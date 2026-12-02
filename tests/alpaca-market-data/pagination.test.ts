import {it,expect} from 'vitest';
import {available} from '@sixseven/contracts/common';
import {query,context,nativeSymbol,adapter} from './support.js';
it('AMD-09 Solicitud superior al límite interno de 100 rejects INVALID_REQUEST before HTTP',async()=>{
 const a=adapter({snapshots:{}});expect((await a.port.getOptionChain(query({pageSize:101}),context)).error?.reasonCode).toBe('INVALID_REQUEST');expect(a.fetcher).not.toHaveBeenCalled();expect((await a.port.getOptionChain(query({pageSize:100}),context)).status).toBe('SUCCESS');expect(a.fetcher).toHaveBeenCalledTimes(1);
});
it('AMD-09 Continuación manual; AMD-10 Reenvío literal y opaco del token and Cursor de otra consulta',async()=>{
 const token='  eyJopaque+/%=not-decoded  ';const a=adapter({snapshots:{[nativeSymbol]:{latestQuote:{bp:1}}},next_page_token:token});const first=await a.port.getOptionChain(query(),context);if(first.status!=='SUCCESS'||first.data.nextCursor.availability!=='AVAILABLE')throw new Error('expected cursor');expect(a.fetcher).toHaveBeenCalledTimes(1);expect(first.diagnostics?.hasMore).toBe(true);const cursor=first.data.nextCursor.value;expect(cursor.length).toBeLessThanOrEqual(2048);expect(cursor).not.toContain('SYNTHETIC');
 const second=adapter({snapshots:{},next_page_token:null});expect((await second.port.getOptionChain(query({cursor:available(cursor)}),context)).status).toBe('SUCCESS');expect(new URL(String(second.fetcher.mock.calls[0]![0])).searchParams.get('page_token')).toBe(token);
 for(const change of [{pageSize:50},{underlyingSymbol:'QQQ'},{expirationAt:available('2027-01-01T21:00:00Z')}]){const incompatible=adapter({snapshots:{}});expect((await incompatible.port.getOptionChain(query({...change,cursor:available(cursor)}),context)).error?.reasonCode).toBe('INVALID_PAGINATION');expect(incompatible.fetcher).not.toHaveBeenCalled();}
 const feed=adapter({snapshots:{}},{ALPACA_OPTIONS_FEED:'opra'});expect((await feed.port.getOptionChain(query({cursor:available(cursor)}),context)).error?.reasonCode).toBe('INVALID_PAGINATION');expect(feed.fetcher).not.toHaveBeenCalled();
 const repeated=await a.port.getOptionChain(query({cursor:available(cursor)}),context);expect(repeated.error?.reasonCode).toBe('INVALID_PAGINATION');
});
it('AMD-10 Token remoto inválido; AMD-09 Límite excedido o individual paginado reject tokens and excess rows',async()=>{
 for(const token of ['',42,'x'.repeat(2048)])expect((await adapter({snapshots:{},next_page_token:token}).port.getOptionChain(query(),context)).error?.reasonCode).toBe('INVALID_PAGINATION');
 expect((await adapter({snapshots:{a:{},b:{}}}).port.getOptionChain(query({pageSize:1}),context)).error?.reasonCode).toBe('INVALID_PAGINATION');
 for(const cursor of ['', 'x', '!', 'x'.repeat(2049),Buffer.from('{"v":2}').toString('base64url')]){const a=adapter({snapshots:{}});expect((await a.port.getOptionChain(query({cursor:available(cursor)}),context)).error?.reasonCode).toBe('INVALID_PAGINATION');expect(a.fetcher).not.toHaveBeenCalled();}
});
