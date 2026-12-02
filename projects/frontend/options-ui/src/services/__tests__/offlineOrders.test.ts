import { afterEach, it, expect, vi } from 'vitest';
import { ApiClient } from '../api';
afterEach(() => { vi.restoreAllMocks(); vi.unstubAllGlobals(); });
it('offline order steps never reach the network or create a queued transmission', async () => {
 vi.spyOn(navigator, 'onLine', 'get').mockReturnValue(false);
 const fetchFn = vi.fn(); vi.stubGlobal('fetch', fetchFn); const api = new ApiClient();
 const params = { clientOrderId: 'fixture', accountId: 'fixture', broker: 'ALPACA_PAPER' as const, strategyType: 'COVERED_CALL' as const, symbol: 'SPY', optionSymbol: 'SPY261218C00500000', orderAction: 'SELL_TO_OPEN' as const, contractsCount: 1, strikeCents: 50000, limitPriceCents: 100 };
 for (const result of [await api.createOrderIntent(params), await api.confirmOrderIntent('fixture'), await api.transmitOrderIntent('fixture','fixture')]) expect(result).toMatchObject({ success: false, status: 503, code: 'OFFLINE_ORDER_BLOCKED' });
 expect(fetchFn).not.toHaveBeenCalled();
});
