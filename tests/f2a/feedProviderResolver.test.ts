import { describe, expect, it, vi } from 'vitest';
import { RuntimeSettings } from '../../projects/rest-api/options_api/src/config/runtimeSettings.js';
import { createCatalogFeedResolver } from '../../projects/rest-api/options_api/src/services/f2a/feedProviderResolver.js';
import { CoreFeedService } from '../../projects/rest-api/options_api/src/services/f2a/coreFeeds.js';

const stores = ['MONGODB', 'POSTGRES_SUPABASE'] as const;
const settings = new RuntimeSettings({ FINNHUB_API_KEY: 'SYNTHETIC_SERVER_TOKEN' });
const eligible = [{ code: 'FINNHUB', displayName: 'Finnhub' }];

describe.each(stores)('resolver general de feeds — %s', (store) => {
  it('no consume un default no habilitado aunque exista un token del servidor', async () => {
    // getMarketCapabilities excluye de supportedProviders proveedores deshabilitados/incompatibles/ausentes.
    const credentials = vi.fn(async () => ({}));
    const fetcher = vi.fn();
    const db = {
      getMarketCapabilities: vi.fn(async () => [{ capability: 'FUNDAMENTALS', activeProviderCode: 'FINNHUB', supportedProviders: [] }]),
      getGeneralMarketCredentials: credentials,
    };
    const service = new CoreFeedService({ providers: createCatalogFeedResolver(db, settings), fetcher });
    expect(await service.fundamental('AAPL', store)).toMatchObject({ status: 'UNAVAILABLE', reasonCode: 'PROVIDER_NOT_CONFIGURED' });
    expect(credentials).not.toHaveBeenCalled();
    expect(fetcher).not.toHaveBeenCalled();
    expect(db.getMarketCapabilities).toHaveBeenCalledWith(store);
  });

  it('consulta preferencia y credencial solo del almacén solicitado, sin elegir otra alternativa', async () => {
    const db = {
      getMarketCapabilities: vi.fn(async () => [{ capability: 'FUNDAMENTALS', activeProviderCode: 'FINNHUB', supportedProviders: eligible }]),
      getGeneralMarketCredentials: vi.fn(async () => ({ apiKey: 'SYNTHETIC_STORE_TOKEN' })),
    };
    expect(await createCatalogFeedResolver(db, settings).resolve('FUNDAMENTALS', store)).toEqual({
      ok: true, providerCode: 'FINNHUB', credentials: { apiKey: 'SYNTHETIC_STORE_TOKEN', secretKey: undefined },
    });
    expect(db.getMarketCapabilities.mock.calls).toEqual([[store]]);
    expect(db.getGeneralMarketCredentials.mock.calls).toEqual([['FINNHUB', store]]);
  });

  it('sin preferencia no elige la primera alternativa ni usa el token del servidor', async () => {
    const credentials = vi.fn(async () => ({}));
    const resolver = createCatalogFeedResolver({
      getMarketCapabilities: async () => [{ capability: 'FUNDAMENTALS', activeProviderCode: '', supportedProviders: eligible }],
      getGeneralMarketCredentials: credentials,
    }, settings);
    expect(await resolver.resolve('FUNDAMENTALS', store)).toEqual({ ok: false, reason: 'NOT_CONFIGURED' });
    expect(credentials).not.toHaveBeenCalled();
  });

  it.each(['preferencia', 'credencial'])('error de %s se informa como STORE_UNAVAILABLE sin secreto', async (failure) => {
    const resolver = createCatalogFeedResolver({
      getMarketCapabilities: async () => {
        if (failure === 'preferencia') throw new Error('SYNTHETIC_PRIVATE_ERROR');
        return [{ capability: 'FUNDAMENTALS', activeProviderCode: 'FINNHUB', supportedProviders: eligible }];
      },
      getGeneralMarketCredentials: async () => { throw new Error('SYNTHETIC_PRIVATE_ERROR'); },
    }, settings);
    expect(await resolver.resolve('FUNDAMENTALS', store)).toEqual({ ok: false, reason: 'STORE_UNAVAILABLE' });
  });
});
