import { describe, expect, it, vi, beforeEach } from 'vitest';
import {
  TEN_CAPABILITIES_CONFIG,
  SEED_MARKET_PROVIDERS_MONGO,
} from './fixtures/market-data-catalog-fixtures.js';
import { MarketCredentialsRepository } from '../../projects/rest-api/options_api/src/persistence/marketCredentialsRepository.js';

describe('Task 1.4 — Persistencia sintética local de DATOS_DE_MERCADO (10 capacidades)', () => {
  beforeEach(() => {
    vi.restoreAllMocks();
  });

  it('La matriz cubre exactamente las 10 capacidades previstas sin invención', () => {
    const keys = Object.keys(TEN_CAPABILITIES_CONFIG);
    expect(keys).toHaveLength(10);
    expect(keys).toContain('OPTION_CHAIN');
    expect(keys).toContain('QUOTE');
    expect(keys).toContain('GREEKS');
    expect(keys).toContain('BARS');
    expect(keys).toContain('CORPORATE_ACTIONS');
    expect(keys).toContain('CONTRACT');
    expect(keys).toContain('FUNDAMENTALS');
    expect(keys).toContain('NEWS');
    expect(keys).toContain('OPTION_VOLUME_HISTORY');
    expect(keys).toContain('MACRO_SERIES');
  });

  it('Los proveedores iniciales incluyen adaptadores validados y configuración protegida en MongoDB', async () => {
    const providersMap = new Map(SEED_MARKET_PROVIDERS_MONGO.map(p => [p.code, p]));

    const fakeCollection = {
      findOne: vi.fn(async ({ code }: { code: string }) => providersMap.get(code) ?? null),
      updateOne: vi.fn(async ({ code }: { code: string }, update: any) => {
        const item = providersMap.get(code);
        if (item) {
          item.connectionConfig = item.connectionConfig ?? {};
          if (update.$set) {
            for (const [k, v] of Object.entries(update.$set)) {
              if (k.startsWith('connectionConfig.')) {
                const subKey = k.replace('connectionConfig.', '');
                (item.connectionConfig as any)[subKey] = v;
              } else if (k === 'connectionConfig') {
                Object.assign(item.connectionConfig, v);
              }
            }
          }
          return { matchedCount: 1, modifiedCount: 1 };
        }
        return { matchedCount: 0, modifiedCount: 0 };
      }),
    };

    const fakeDb = {
      collection: vi.fn(() => fakeCollection),
    };

    const repo = new MarketCredentialsRepository(undefined as any, { mongoDb: fakeDb as any });

    // 1. Leer credenciales de Alpaca
    const alpacaCreds = await repo.getGeneralMarketCredentials('ALPACA', 'MONGODB');
    expect(alpacaCreds.apiKey).toBe('SYNTHETIC_ALPACA_KEY');
    expect(alpacaCreds.secretKey).toBe('SYNTHETIC_ALPACA_SECRET');

    // 2. Leer SEC EDGAR (público)
    const secCreds = await repo.getGeneralMarketCredentials('SEC_EDGAR', 'MONGODB');
    expect(secCreds.authType).toBe('PUBLIC_NO_AUTH');
    expect(secCreds.contact).toBe('<contacto-autorizado-pendiente>');

    // 3. Actualizar credenciales en Mongo
    const updateRes = await repo.updateProviderCredentials('FINNHUB', { apiKey: 'NEW_LOCAL_KEY' }, 'MONGODB');
    expect(updateRes.success).toBe(true);

    const updatedFinnhub = await repo.getGeneralMarketCredentials('FINNHUB', 'MONGODB');
    expect(updatedFinnhub.apiKey).toBe('NEW_LOCAL_KEY');
  });

  it('En PostgreSQL / Supabase simula almacenamiento en f2a_market_data_providers.connection_config', async () => {
    const tableData: Record<string, any> = {
      ALPACA: {
        id: '11111111-1111-4111-8111-000000000002',
        code: 'ALPACA',
        connection_config: { apiKey: 'SYNTHETIC_PG_ALPACA', secretKey: 'SYNTHETIC_PG_SECRET' },
      },
      SEC_EDGAR: {
        id: '11111111-1111-4111-8111-000000000006',
        code: 'SEC_EDGAR',
        connection_config: { authType: 'PUBLIC_NO_AUTH' },
      },
    };

    const fakePool = {
      query: vi.fn(async (sql: string, params: any[]) => {
        if (sql.includes('SELECT connection_config')) {
          const code = params[0];
          const row = tableData[code];
          return { rows: row ? [row] : [] };
        }
        if (sql.includes('UPDATE public.f2a_market_data_providers')) {
          const [cfg, code] = params;
          if (tableData[code]) {
            tableData[code].connection_config = JSON.parse(cfg);
            return { rowCount: 1 };
          }
          return { rowCount: 0 };
        }
        return { rows: [] };
      }),
    };

    const repo = new MarketCredentialsRepository(undefined as any, { pgPool: fakePool as any });

    const alpaca = await repo.getGeneralMarketCredentials('ALPACA', 'POSTGRES_SUPABASE');
    expect(alpaca.apiKey).toBe('SYNTHETIC_PG_ALPACA');

    const sec = await repo.getGeneralMarketCredentials('SEC_EDGAR', 'POSTGRES_SUPABASE');
    expect(sec.authType).toBe('PUBLIC_NO_AUTH');

    const updateRes = await repo.updateProviderCredentials('ALPACA', { apiKey: 'PG_KEY_UPDATED' }, 'POSTGRES_SUPABASE');
    expect(updateRes.success).toBe(true);

    const alpacaUpdated = await repo.getGeneralMarketCredentials('ALPACA', 'POSTGRES_SUPABASE');
    expect(alpacaUpdated.apiKey).toBe('PG_KEY_UPDATED');
  });
});
