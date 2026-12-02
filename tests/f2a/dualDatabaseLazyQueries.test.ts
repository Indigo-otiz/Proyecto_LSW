import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { DualDatabaseManager } from '../../projects/rest-api/options_api/src/persistence/dualDatabaseManager.js';

describe('DualDatabaseManager — Ejecución perezosa y exclusiva de consultas por datastore (WARNING 01)', () => {
  const originalFetch = global.fetch;

  beforeEach(() => {
    vi.restoreAllMocks();
  });

  afterEach(() => {
    global.fetch = originalFetch;
  });

  it('cuando se especifica datastore POSTGRES_SUPABASE, NUNCA ejecuta getMongoDb', async () => {
    const manager = DualDatabaseManager.getInstance();
    const getMongoDbSpy = vi.spyOn(manager as any, 'getMongoDb');

    // Mock fetch para Supabase
    global.fetch = vi.fn().mockImplementation(async (url: string) => {
      if (url.includes('/f2a_broker_accounts')) {
        return {
          ok: true,
          json: async () => [
            {
              id: 'acc-supa-only',
              broker: 'ALPACA',
              account_number: 'PA-SUPA-1',
              total_cash_cents: 5000000,
              cash_source: 'BROKER',
              is_active: true,
            },
          ],
        };
      }
      return { ok: false, json: async () => ({}) };
    });

    vi.spyOn(manager as any, 'getSupabaseUrl').mockReturnValue('https://mock-supabase.test');
    vi.spyOn(manager as any, 'getSupabaseKey').mockReturnValue('mock-key');

    const res = await manager.getBrokerAccountById('acc-supa-only', 'POSTGRES_SUPABASE');
    expect(res).not.toBeNull();
    expect(res?.accountNumber).toBe('PA-SUPA-1');

    // Verificación clave: getMongoDb jamás debió ser llamado
    expect(getMongoDbSpy).not.toHaveBeenCalled();
  });

  it('cuando se especifica datastore MONGODB, NUNCA ejecuta fetch hacia endpoints de Supabase', async () => {
    const manager = DualDatabaseManager.getInstance();
    const fetchSpy = vi.fn();
    global.fetch = fetchSpy;

    const mockCollection = {
      findOne: vi.fn(async (q: any) => ({
        _id: 'user-mongo-1',
        email: 'mongo@equipo7.com',
        brokerAccounts: [
          {
            id: 'acc-mongo-only',
            broker: 'WEBULL',
            accountNumber: 'WB-MONGO-1',
            totalCashUSD: 25000,
            cashSource: 'BROKER',
            isActive: true,
          },
        ],
      })),
    };

    const mockDb = {
      collection: vi.fn(() => mockCollection),
    };

    vi.spyOn(manager as any, 'getMongoDb').mockResolvedValue(mockDb);
    vi.spyOn(manager as any, 'getSupabaseUrl').mockReturnValue('https://mock-supabase.test');
    vi.spyOn(manager as any, 'getSupabaseKey').mockReturnValue('mock-key');

    const res = await manager.getBrokerAccountById('acc-mongo-only', 'MONGODB');
    expect(res).not.toBeNull();
    expect(res?.accountNumber).toBe('WB-MONGO-1');

    // Verificación clave: fetch hacia Supabase jamás debió ser llamado
    expect(fetchSpy).not.toHaveBeenCalled();
  });
});
