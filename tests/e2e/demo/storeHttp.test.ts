import express from 'express';
import type { Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { ApiClient } from '../../../projects/frontend/options-ui/src/services/api';
import { CspMarketController } from '../../../projects/rest-api/options_api/src/controllers/f2a/cspMarketController';
import { CoreFeedController } from '../../../projects/rest-api/options_api/src/controllers/f2a/coreFeedController';
import { CoreFeedService } from '../../../projects/rest-api/options_api/src/services/f2a/coreFeeds';
import { CspMarketService } from '../../../projects/rest-api/options_api/src/services/f2a/cspMarketService';
import { createMarketRouter } from '../../../projects/rest-api/options_api/src/routes/f2a/marketRouter';
import { supplementaryFromFeeds } from '../../../projects/frontend/options-ui/src/features/screener/feedAdapter';
import { RuntimeSettings } from '../../../projects/rest-api/options_api/src/config/runtimeSettings';

// Puertos de persistencia SIMULADOS; HTTP, ApiClient, controlador y servicio reales. No acredita bases reales.
const reads: string[] = [];
let fail = false, empty = false, server: Server, origin: string;
const nativeFetch = globalThis.fetch;
// Servicio de feeds SIMULADO: resultados sintéticos etiquetados; INSTITUCIONAL sin contrato usa la implementación REAL (no se inventa).
const feedOk = (source: string) => ({ status: 'OK' as const, source, observedAt: '2026-11-10T15:00:00.000Z', payload: { synthetic: true } });
const fundamental = vi.fn(async (..._a: unknown[]) => feedOk('SYNTHETIC_FUNDAMENTAL'));
const noticias = vi.fn(async (..._a: unknown[]) => feedOk('SYNTHETIC_NEWS'));
const institucional = vi.fn(async (..._a: unknown[]) => feedOk('SYNTHETIC_INSTITUTIONAL'));
const optionVolumeHistory = vi.fn(async (..._a: unknown[]) => feedOk('SYNTHETIC_OPTION_VOLUME'));
const feedMocks = [fundamental, noticias, institucional, optionVolumeHistory];
const feedService = { fundamental, noticias, institucional, optionVolumeHistory, institucionalNotRequested: () => CoreFeedService.prototype.institucionalNotRequested() };
beforeAll(async () => {
  const persistence = {
    async getMarketDataProviders(store: string) {
      reads.push(store);
      if (fail) throw new Error('SYNTHETIC_STORE_FAILURE');
      return empty ? [] : [{ code: `SYNTHETIC_${store}`, displayName: 'SIMULADO', enabled: true, capabilities: ['QUOTE'] }];
    },
  };
  const service = new CspMarketService({} as never, new RuntimeSettings({}), persistence as never);
  const app = express(); app.use(express.json());
  app.use('/api/v2/market', createMarketRouter(new CspMarketController(service, 'test')));
  app.get('/api/v2/core-feeds/:symbol', new CoreFeedController(feedService as never).getFeeds);
  await new Promise<void>(resolve => { server = app.listen(0, '127.0.0.1', resolve); });
  origin = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
});
beforeEach(() => {
  reads.length = 0; fail = false; empty = false; feedMocks.forEach(m => m.mockClear());
  vi.stubGlobal('fetch', (url: string, init?: RequestInit) => {
    if (!url.startsWith('/api/v2/')) throw new Error('ONLY_LOCAL_SYNTHETIC_API_ALLOWED');
    return nativeFetch(origin + url, init);
  });
});
afterAll(async () => { vi.unstubAllGlobals(); await new Promise<void>(resolve => server.close(() => resolve())); });
describe('[SINTETICO] ApiClient → HTTP real → controlador → servicio → puertos por almacén', () => {
  it('cambia PostgreSQL → MongoDB → PostgreSQL sin leer el almacén alternativo', async () => {
    const api = new ApiClient('POSTGRES_SUPABASE');
    for (const store of ['POSTGRES_SUPABASE', 'MONGODB', 'POSTGRES_SUPABASE'] as const) {
      api.setDatastore(store);
      const result = await api.getMarketDataProvidersResult();
      expect(result.success).toBe(true);
      expect(result.data.map((p: any) => p.code)).toEqual([`SYNTHETIC_${store}`]);
    }
    expect(reads).toEqual(['POSTGRES_SUPABASE', 'MONGODB', 'POSTGRES_SUPABASE']);
  });
  it('catálogo vacío se distingue del error HTTP y ninguno fabrica proveedores', async () => {
    const api = new ApiClient('MONGODB'); empty = true;
    expect(await api.getMarketDataProvidersResult()).toMatchObject({ success: true, data: [] });
    empty = false; fail = true;
    expect(await api.getMarketDataProvidersResult()).toMatchObject({ success: false, data: [] });
    expect(reads).toEqual(['MONGODB', 'MONGODB']);
  });
  it('fallo de red no devuelve un catálogo exitoso', async () => {
    vi.stubGlobal('fetch', () => Promise.reject(new Error('SYNTHETIC_NETWORK_FAILURE')));
    expect(await new ApiClient('MONGODB').getMarketDataProvidersResult()).toMatchObject({ success: false, data: [] });
    expect(reads).toEqual([]);
  });
  const feeds = (qs: string, headers: Record<string, string> = {}) => nativeFetch(`${origin}/api/v2/core-feeds/AAPL${qs}`, { headers });
  it('[REGRESION #103 H1/H2] sin vencimiento ni contrato: HTTP 200; FUNDAMENTAL y NOTICIAS accesibles; INSTITUCIONAL UNAVAILABLE, no inventado', async () => {
    const response = await feeds('?spot=100', { 'x-datastore-mode': 'MONGODB' });
    expect(response.status).toBe(200);
    const { status, data } = await response.json() as any;
    expect(status).toBe('success');
    expect(data.FUNDAMENTAL).toMatchObject({ status: 'OK', source: 'SYNTHETIC_FUNDAMENTAL' });
    expect(data.NOTICIAS).toMatchObject({ status: 'OK', source: 'SYNTHETIC_NEWS' });
    expect(data.INSTITUCIONAL).toMatchObject({ status: 'UNAVAILABLE', reasonCode: 'INVALID_REQUEST' });
    expect(data.INSTITUCIONAL.payload).toBeUndefined();
    expect(data.OPTION_VOLUME_HISTORY).toBeNull();
    expect(fundamental).toHaveBeenCalledWith('AAPL', 'MONGODB');
    expect(noticias).toHaveBeenCalledWith('AAPL', undefined, expect.any(Object), 'MONGODB');
    expect(institucional).not.toHaveBeenCalled();
    expect(optionVolumeHistory).not.toHaveBeenCalled();
  });
  it('vencimiento vacío equivale a ausente (HTTP 200, sin contrato inventado)', async () => {
    const response = await feeds('?spot=100&expiration=');
    expect(response.status).toBe(200);
    expect(noticias).toHaveBeenCalledWith('AAPL', undefined, expect.any(Object), 'POSTGRES_SUPABASE');
    expect(institucional).not.toHaveBeenCalled();
  });
  it('con contrato, vencimiento y spot explícitos se consultan INSTITUCIONAL y el historial de volumen', async () => {
    const response = await feeds('?spot=100&expiration=2026-12-18&contract=AAPL261218P00100000');
    expect(response.status).toBe(200);
    expect(institucional).toHaveBeenCalledWith('AAPL', '2026-12-18', 'AAPL261218P00100000', 100, 'POSTGRES_SUPABASE');
    expect(optionVolumeHistory).toHaveBeenCalledTimes(1);
  });
  it.each(['2026-13-45x', 'manana', '18-12-2026', '2026/12/18'])('formato de vencimiento explícitamente inválido «%s»: HTTP 400 y ningún feed se consulta', async (bad) => {
    const response = await feeds(`?spot=100&expiration=${encodeURIComponent(bad)}`);
    expect(response.status).toBe(400);
    expect(((await response.json()) as any).status).toBe('error');
    feedMocks.forEach(m => expect(m).not.toHaveBeenCalled());
  });
  it('símbolo con formato inválido: HTTP 400 y ningún feed se consulta', async () => {
    const response = await nativeFetch(`${origin}/api/v2/core-feeds/1BAD!?spot=100`);
    expect(response.status).toBe(400);
    feedMocks.forEach(m => expect(m).not.toHaveBeenCalled());
  });
  it('[REGRESION #103 H3] ApiClient: éxito entrega los feeds; HTTP 400 y fallo de red LANZAN (LOAD_ERROR aguas arriba), nunca null', async () => {
    const api = new ApiClient('POSTGRES_SUPABASE');
    const ok = await api.getCoreFeeds('AAPL', undefined, 100);
    expect(ok?.FUNDAMENTAL).toMatchObject({ status: 'OK' });
    expect(supplementaryFromFeeds(ok).feedDiagnostics?.FUNDAMENTAL).toMatchObject({ status: 'OK', source: 'SYNTHETIC_FUNDAMENTAL' });
    await expect(api.getCoreFeeds('AAPL', '2026-13-45x', 100)).rejects.toThrow(/expiration debe tener formato/);
    vi.stubGlobal('fetch', () => Promise.reject(new Error('SYNTHETIC_NETWORK_FAILURE')));
    let transport: unknown;
    const none = await api.getCoreFeeds('AAPL', undefined, 100).catch((e: unknown) => { transport = e; return null; });
    expect(none).toBeNull();
    expect(supplementaryFromFeeds(none, transport).feedDiagnostics?.FUNDAMENTAL).toMatchObject({ status: 'LOAD_ERROR', message: 'Error de transporte/carga: SYNTHETIC_NETWORK_FAILURE' });
  });
});
