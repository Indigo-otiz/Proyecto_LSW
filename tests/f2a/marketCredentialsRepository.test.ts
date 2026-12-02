import { describe, expect, it, vi, beforeEach } from 'vitest';
import { RuntimeSettings } from '../../projects/rest-api/options_api/src/config/runtimeSettings.js';
import {
  MarketCredentialsRepository,
} from '../../projects/rest-api/options_api/src/persistence/marketCredentialsRepository.js';

describe('MarketCredentialsRepository — Repositorio modular de credenciales de mercado', () => {
  const stores = ['MONGODB', 'POSTGRES_SUPABASE'] as const;

  // Claves contaminantes en variables de entorno simuladas
  const envSettings = new RuntimeSettings({
    ALPACA_API_KEY_ID: 'ENV_POLLUTING_ALPACA_KEY',
    ALPACA_API_SECRET_KEY: 'ENV_POLLUTING_ALPACA_SECRET',
    WEBULL_APP_KEY: 'ENV_POLLUTING_WEBULL_KEY',
    WEBULL_APP_SECRET: 'ENV_POLLUTING_WEBULL_SECRET',
    FINNHUB_API_KEY: 'ENV_POLLUTING_FINNHUB_KEY',
    SUPABASE_URL: 'https://test-credentials.supabase.co',
    SUPABASE_SERVICE_ROLE_KEY: 'test-service-key',
  });

  beforeEach(() => {
    vi.restoreAllMocks();
  });

  describe('Prueba negativa de regresión: Clave en entorno pero ausente en BD activa', () => {
    it.each(stores)(
      '[%s] NO realiza fallback a variables de entorno si la BD no tiene credenciales configuradas',
      async (store) => {
        let repo: MarketCredentialsRepository;

        if (store === 'MONGODB') {
          const fakeCollection = {
            findOne: vi.fn(async () => ({ code: 'ALPACA', connectionConfig: {} })),
            updateOne: vi.fn(),
          };
          const fakeDb = {
            collection: vi.fn(() => fakeCollection),
          };
          repo = new MarketCredentialsRepository(envSettings, { mongoDb: fakeDb as any });
        } else {
          // Supabase REST: retorna fila con connection_config vacío
          vi.stubGlobal('fetch', async (url: string) => {
            if (url.includes('f2a_market_data_providers')) {
              return {
                ok: true,
                json: async () => [{ code: 'ALPACA', connection_config: {} }],
              } as any;
            }
            return { ok: false, status: 404 } as any;
          });
          repo = new MarketCredentialsRepository(envSettings);
        }

        const creds = await repo.getGeneralMarketCredentials('ALPACA', store);

        // NUNCA debe devolver la clave de entorno
        expect(creds.apiKey).toBeUndefined();
        expect(creds.secretKey).toBeUndefined();
        expect(creds.apiKey).not.toBe('ENV_POLLUTING_ALPACA_KEY');
      }
    );

    it.each(stores)(
      '[%s] Proveedor inexistente en BD retorna objeto vacío sin recurrir a entorno',
      async (store) => {
        let repo: MarketCredentialsRepository;

        if (store === 'MONGODB') {
          const fakeDb = {
            collection: vi.fn(() => ({
              findOne: vi.fn(async () => null),
            })),
          };
          repo = new MarketCredentialsRepository(envSettings, { mongoDb: fakeDb as any });
        } else {
          vi.stubGlobal('fetch', async () => ({
            ok: true,
            json: async () => [],
          } as any));
          repo = new MarketCredentialsRepository(envSettings);
        }

        const creds = await repo.getGeneralMarketCredentials('FINNHUB', store);
        expect(creds.apiKey).toBeUndefined();
        expect(creds.apiKey).not.toBe('ENV_POLLUTING_FINNHUB_KEY');
      }
    );
  });

  describe('Lectura exitosa desde base de datos activa', () => {
    it('[MONGODB] Lee connectionConfig guardado en la colección marketDataProviders', async () => {
      const fakeDoc = {
        code: 'FINNHUB',
        enabled: true,
        connectionConfig: {
          apiKey: 'DB_STORED_FINNHUB_KEY',
          baseUrl: 'https://finnhub.io/api/v1',
          authType: 'API_KEY',
        },
      };
      const fakeDb = {
        collection: vi.fn(() => ({
          findOne: vi.fn(async ({ code }: { code: string }) => (code === 'FINNHUB' ? fakeDoc : null)),
        })),
      };
      const repo = new MarketCredentialsRepository(envSettings, { mongoDb: fakeDb as any });

      const creds = await repo.getGeneralMarketCredentials('FINNHUB', 'MONGODB');
      expect(creds.apiKey).toBe('DB_STORED_FINNHUB_KEY');
      expect(creds.baseUrl).toBe('https://finnhub.io/api/v1');
      expect(creds.authType).toBe('API_KEY');
    });

    it('[POSTGRES_SUPABASE] Lee connection_config guardado en f2a_market_data_providers vía REST', async () => {
      vi.stubGlobal('fetch', async (url: string) => {
        if (url.includes('f2a_market_data_providers') && url.includes('code=eq.ALPACA')) {
          return {
            ok: true,
            json: async () => [
              {
                id: '11111111-1111-4111-8111-000000000002',
                code: 'ALPACA',
                connection_config: {
                  apiKey: 'DB_PG_ALPACA_KEY',
                  secretKey: 'DB_PG_ALPACA_SECRET',
                  baseUrl: 'https://data.alpaca.markets',
                },
              },
            ],
          } as any;
        }
        return { ok: false, status: 404 } as any;
      });

      const repo = new MarketCredentialsRepository(envSettings);
      const creds = await repo.getGeneralMarketCredentials('ALPACA', 'POSTGRES_SUPABASE');
      expect(creds.apiKey).toBe('DB_PG_ALPACA_KEY');
      expect(creds.secretKey).toBe('DB_PG_ALPACA_SECRET');
      expect(creds.baseUrl).toBe('https://data.alpaca.markets');
    });

    it('SEC_EDGAR reporta PUBLIC_NO_AUTH incluso sin claves en BD', async () => {
      const fakeDb = {
        collection: vi.fn(() => ({
          findOne: vi.fn(async () => null),
        })),
      };
      const repo = new MarketCredentialsRepository(envSettings, { mongoDb: fakeDb as any });
      const creds = await repo.getGeneralMarketCredentials('SEC_EDGAR', 'MONGODB');
      expect(creds.authType).toBe('PUBLIC_NO_AUTH');
      expect(creds.apiKey).toBeUndefined();
    });
  });

  describe('Actualización de credenciales en base de datos activa', () => {
    it('[MONGODB] updateProviderCredentials actualiza con rutas punteadas sin conflicto ni reemplazo de connectionConfig (CRITICAL 1)', async () => {
      const updateOne = vi.fn(async () => ({ matchedCount: 1, modifiedCount: 1 }));
      const findOne = vi.fn(async () => ({ code: 'FINNHUB', revision: 1, connectionConfig: {} }));
      const fakeDb = {
        collection: vi.fn(() => ({ updateOne, findOne })),
      };
      const repo = new MarketCredentialsRepository(envSettings, { mongoDb: fakeDb as any });

      const res = await repo.updateProviderCredentials(
        'FINNHUB',
        { apiKey: 'NEW_FINNHUB_KEY', secretKey: 'SECRET_123', baseUrl: 'https://finnhub.io' },
        'MONGODB'
      );

      expect(res.success).toBe(true);
      expect(updateOne).toHaveBeenCalledWith(
        { code: 'FINNHUB', revision: 1 },
        expect.objectContaining({
          $set: expect.objectContaining({
            'connectionConfig.apiKey': 'NEW_FINNHUB_KEY',
            'connectionConfig.secretKey': 'SECRET_123',
            'connectionConfig.baseUrl': 'https://finnhub.io',
          }),
          $inc: { revision: 1 },
        })
      );
      // NUNCA debe incluir 'connectionConfig' en el mismo $set que sus hijas punteadas (CRITICAL 1)
      const passedSet = updateOne.mock.calls[0][1].$set;
      expect(passedSet).not.toHaveProperty('connectionConfig');
    });

    it('[MONGODB] CAS por revision detecta conflicto concurrente cuando matchedCount es 0 (CRITICAL 1 & 2)', async () => {
      const updateOne = vi.fn(async () => ({ matchedCount: 0, modifiedCount: 0 }));
      const findOne = vi.fn(async () => ({ code: 'FINNHUB', revision: 3, connectionConfig: {} }));
      const countDocuments = vi.fn(async () => 1); // El documento sí existe
      const fakeDb = {
        collection: vi.fn(() => ({ updateOne, findOne, countDocuments })),
      };
      const repo = new MarketCredentialsRepository(envSettings, { mongoDb: fakeDb as any });

      const res = await repo.updateProviderCredentials(
        'FINNHUB',
        { baseUrl: 'https://finnhub.io/v2' },
        'MONGODB'
      );

      expect(res.success).toBe(false);
      expect(res.conflict).toBe(true);
      expect(res.reasonCode).toBe('CONCURRENCY_CONFLICT');
    });

    it('[POSTGRES_SUPABASE] updateProviderCredentials envía PATCH con CAS de revision y detecta cero filas (CRITICAL 2)', async () => {
      let patchSent = false;
      let sentBody: any = null;
      let patchUrlCalled = '';

      vi.stubGlobal('fetch', async (url: string, init?: RequestInit) => {
        if (url.includes('f2a_market_data_providers')) {
          if (init?.method === 'PATCH') {
            patchSent = true;
            patchUrlCalled = url;
            sentBody = JSON.parse(String(init.body));
            return {
              ok: true,
              json: async () => [{ code: 'ALPACA', connection_config: sentBody.connection_config, revision: sentBody.revision }],
            } as any;
          }
          // GET lectura previa para merge y revision
          return {
            ok: true,
            json: async () => [{ code: 'ALPACA', revision: 2, connection_config: { apiKey: 'EXISTING_KEY' } }],
          } as any;
        }
        return { ok: false, status: 404 } as any;
      });

      const repo = new MarketCredentialsRepository(envSettings);
      const res = await repo.updateProviderCredentials(
        'ALPACA',
        { secretKey: 'NEW_ALPACA_SECRET' },
        'POSTGRES_SUPABASE'
      );

      expect(res.success).toBe(true);
      expect(patchSent).toBe(true);
      expect(patchUrlCalled).toContain('revision=eq.2');
      expect(sentBody.revision).toBe(3);
      expect(sentBody.connection_config).toEqual({
        apiKey: 'EXISTING_KEY',
        secretKey: 'NEW_ALPACA_SECRET',
      });
    });

    it('[POSTGRES_SUPABASE] Detecta conflicto cuando PostgREST retorna 0 filas por modificación concurrente (CRITICAL 2)', async () => {
      vi.stubGlobal('fetch', async (url: string, init?: RequestInit) => {
        if (url.includes('f2a_market_data_providers')) {
          if (init?.method === 'PATCH') {
            // Simulamos que la revision en la BD ya avanzó, por lo que PostgREST actualiza 0 filas y devuelve []
            return {
              ok: true,
              json: async () => [],
            } as any;
          }
          return {
            ok: true,
            json: async () => [{ code: 'ALPACA', revision: 5, connection_config: {} }],
          } as any;
        }
        return { ok: false, status: 404 } as any;
      });

      const repo = new MarketCredentialsRepository(envSettings);
      const res = await repo.updateProviderCredentials(
        'ALPACA',
        { apiKey: 'NEW_KEY' },
        'POSTGRES_SUPABASE'
      );

      expect(res.success).toBe(false);
      expect(res.conflict).toBe(true);
      expect(res.reasonCode).toBe('CONCURRENCY_CONFLICT');
    });

    it('[W-94-PATCH-READ] Falla cerrado si la lectura previa del almacén falla, sin sobrescribir', async () => {
      const updateOne = vi.fn();
      const fakeDb = {
        collection: vi.fn(() => ({
          findOne: vi.fn(async () => {
            throw new Error('Timeout de lectura en base de datos');
          }),
          updateOne,
        })),
      };
      const repo = new MarketCredentialsRepository(envSettings, { mongoDb: fakeDb as any });

      const res = await repo.updateProviderCredentials(
        'ALPACA',
        { contact: 'new@brokerage.com' },
        'MONGODB'
      );

      expect(res.success).toBe(false);
      // No debe ejecutar updateOne si falló la lectura
      expect(updateOne).not.toHaveBeenCalled();
    });

    it('[W-94-UPDATE-PARCIAL] Preserva claves omitidas al actualizar metadatos en MongoDB con rutas punteadas', async () => {
      const updateOne = vi.fn(async () => ({ matchedCount: 1, modifiedCount: 1 }));
      const findOne = vi.fn(async () => ({
        code: 'ALPACA',
        revision: 1,
        connectionConfig: {
          apiKey: 'PERSISTED_ALPACA_KEY',
          secretKey: 'PERSISTED_ALPACA_SECRET',
        },
      }));
      const fakeDb = {
        collection: vi.fn(() => ({ updateOne, findOne })),
      };
      const repo = new MarketCredentialsRepository(envSettings, { mongoDb: fakeDb as any });

      const res = await repo.updateProviderCredentials(
        'ALPACA',
        { baseUrl: 'https://new-endpoint.alpaca.markets' },
        'MONGODB'
      );

      expect(res.success).toBe(true);
      expect(updateOne).toHaveBeenCalledWith(
        { code: 'ALPACA', revision: 1 },
        expect.objectContaining({
          $set: expect.objectContaining({
            'connectionConfig.baseUrl': 'https://new-endpoint.alpaca.markets',
          }),
        })
      );
      // En MongoDB las claves existentes se preservan de forma nativa al actualizar solo connectionConfig.baseUrl
      const setArg = updateOne.mock.calls[0][1].$set;
      expect(setArg).not.toHaveProperty('connectionConfig');
      expect(setArg['connectionConfig.baseUrl']).toBe('https://new-endpoint.alpaca.markets');
    });
  });
});
