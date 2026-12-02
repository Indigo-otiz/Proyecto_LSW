import { describe, expect, it, vi } from 'vitest';
import type { Request, Response } from 'express';
import { CspMarketController } from '../../projects/rest-api/options_api/src/controllers/f2a/cspMarketController.js';
import type { CspMarketService } from '../../projects/rest-api/options_api/src/services/f2a/cspMarketService.js';

function response() {
  const result = { status: vi.fn(), json: vi.fn() };
  result.status.mockReturnValue(result);
  return result;
}

describe('DCC — proveedor general habilitado para mercado LIVE', () => {
  it('rechaza una cotización LIVE cuando no hay proveedores registrados', async () => {
    const quote = vi.fn();
    const service = {
      getMarketCapabilities: vi.fn(async () => []),
      getSpotQuote: quote,
    } as unknown as CspMarketService;
    const controller = new CspMarketController(service, 'production');
    const req = {
      params: { symbol: 'AAPL' },
      query: { live: 'true' },
      headers: { 'x-datastore-mode': 'MONGODB' },
    } as unknown as Request;
    const res = response();
    await controller.getQuote(req, res as unknown as Response);
    expect(res.status).toHaveBeenCalledWith(503);
    expect(quote).not.toHaveBeenCalled();
  });

  it('usa el proveedor general de la BD sin pasar credenciales de cuenta privada', async () => {
    const quote = vi.fn(async () => ({ symbol: 'AAPL', spotPriceCents: 10000 }));
    const service = {
      getMarketCapabilities: vi.fn(async () => [{
        capability: 'QUOTE',
        activeProviderCode: 'ALPACA',
        supportedProviders: [{ code: 'ALPACA', displayName: 'Alpaca General' }],
      }]),
      getSpotQuote: quote,
    } as unknown as CspMarketService;
    const controller = new CspMarketController(service, 'production');
    const req = {
      params: { symbol: 'AAPL' },
      query: { live: 'true' },
      headers: {
        'x-datastore-mode': 'MONGODB',
        'apca-api-key-id': 'PRIVATE_ACCOUNT_KEY',
        'apca-api-secret-key': 'PRIVATE_ACCOUNT_SECRET',
      },
    } as unknown as Request;
    const res = response();
    await controller.getQuote(req, res as unknown as Response);
    expect(res.status).toHaveBeenCalledWith(200);
    expect(quote).toHaveBeenCalledWith('AAPL', true, 'ALPACA', 'MONGODB');
    expect(JSON.stringify(quote.mock.calls)).not.toContain('PRIVATE_ACCOUNT');
  });
});
