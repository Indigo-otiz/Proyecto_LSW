import { afterEach, describe, expect, it, vi } from 'vitest';
import { ApiClient } from '../../projects/frontend/options-ui/src/services/api.js';

afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

describe('DCC — proveedores generales separados de cuentas de usuario', () => {
  it('no envía credenciales individuales al consultar configuración general de mercado', async () => {
    const api = new ApiClient('MONGODB', 'WEBULL_PAPER');
    api.setActiveCredentials('PRIVATE_USER_KEY', 'PRIVATE_USER_SECRET');
    const spy = vi.fn(async (_url: string, _init?: RequestInit) =>
      new Response(JSON.stringify({ status: 'success', data: [] }), { status: 200 }));
    vi.stubGlobal('fetch', spy);

    expect((await api.getMarketDataProvidersResult()).success).toBe(true);
    expect((await api.getMarketCapabilitiesResult()).success).toBe(true);

    expect(spy).toHaveBeenCalledTimes(2);
    for (const [_url, init] of spy.mock.calls) {
      const headers = (init?.headers ?? {}) as Record<string, string>;
      expect(headers['X-Datastore-Mode']).toBe('MONGODB');
      expect(JSON.stringify(headers)).not.toContain('PRIVATE_USER_KEY');
      expect(JSON.stringify(headers)).not.toContain('PRIVATE_USER_SECRET');
      expect(headers['APCA-API-KEY-ID']).toBeUndefined();
      expect(headers['x-app-key']).toBeUndefined();
    }
  });
});
