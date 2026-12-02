import { afterEach, expect, it, vi } from 'vitest';
import { mapWebullContract } from '../../projects/rest-api/options_api/src/services/f2a/chainMapping.js';
import { WebullSandboxService } from '../../projects/rest-api/options_api/src/adapters/brokers/webull/webullSandboxService.js';
// Real public market snapshots, GET-only capture; these fixtures do not verify a current live connection.
// Capture file SHA256: 0c1c4ca60a29c80efba660805090b878672fa503aae01c179d7f98fc0eb914e5
const captures = [{"symbol": "AAPL261224P00345000", "bid": "7.50", "ask": "8.50", "strike_price": "345.00", "delta": "-0.403", "imp_vol": "0.245", "quote_time": 1795100791068}, {"symbol": "MSFT261224P00515000", "bid": "14.55", "ask": "16.10", "strike_price": "515.00", "delta": "-0.4366", "imp_vol": "0.3086", "quote_time": 1795100786999}];
afterEach(() => vi.unstubAllGlobals());
it.each(captures)('maps captured Webull OCC, IV and source quote timestamp for $symbol', (row) => {
  const underlying = row.symbol.startsWith('AAPL') ? 'AAPL' : 'MSFT';
  const mapped = mapWebullContract(row, underlying);
  expect(mapped).not.toBeNull();
  expect(mapped?.symbol).toBe(row.symbol);
  expect(mapped?.impliedVolatility).toBeCloseTo(Number(row.imp_vol), 4);
  expect(mapped?.quoteObservedAt).toBe(new Date(Number(row.quote_time)).toISOString());
  expect(mapWebullContract({ ...row, expiration_date: '2000-01-01' }, underlying)).toBeNull();
  expect(mapWebullContract({ ...row, option_type: row.symbol.includes('P') ? 'CALL' : 'PUT' }, underlying)).toBeNull();
  expect(mapWebullContract({ ...row, quote_time: null }, underlying)?.quoteObservedAt).toBeNull();
});
it('preserves stock last_trade_time; absent timestamp remains absent (synthetic HTTP double)', async () => {
  const time = Date.parse('2026-11-18T20:00:00Z');
  const response = (last_trade_time?: number) => new Response(JSON.stringify([{ symbol: 'AAPL', price: '100', last_trade_time }]));
  const fetcher = vi.fn().mockResolvedValueOnce(response(time)).mockResolvedValueOnce(response());
  vi.stubGlobal('fetch', fetcher);
  const service = WebullSandboxService.getInstance();
  expect((await service.getSpotQuote('AAPL', 'SYNTHETIC_KEY', 'SYNTHETIC_SECRET')).timestamp).toBe(new Date(time).toISOString());
  expect((await service.getSpotQuote('AAPL', 'SYNTHETIC_KEY', 'SYNTHETIC_SECRET')).timestamp).toBeNull();
});
