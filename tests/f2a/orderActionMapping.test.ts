import { describe, expect, it, vi } from 'vitest';
import { OrderActionSchema } from '@sixseven/contracts';
import { AlpacaPaperBrokerAdapter } from '../../projects/rest-api/options_api/src/adapters/brokers/alpaca/alpacaPaperAdapter.js';

// Spike upstream (BUY_TO_OPEN vs SELL_TO_OPEN): CC y CSP SOLO abren vendiendo (SELL_TO_OPEN) y se cierran
// comprando (BUY_TO_CLOSE). BUY_TO_OPEN nunca debe poder emitirse desde este flujo.
// SPOT_STOCK utiliza BUY y SELL directos para acciones al contado. DOBLES: nada se transmite.
describe('orderAction de CC/CSP y SPOT_STOCK', () => {
  it('el contrato solo admite SELL_TO_OPEN, BUY_TO_CLOSE, BUY y SELL', () => {
    expect(OrderActionSchema.options).toEqual(['SELL_TO_OPEN', 'BUY_TO_CLOSE', 'BUY', 'SELL']);
    for (const bad of ['BUY_TO_OPEN', 'SELL_TO_CLOSE', 'sell_to_open', '']) expect(OrderActionSchema.safeParse(bad).success).toBe(false);
  });

  const intent = (orderAction: 'SELL_TO_OPEN' | 'BUY_TO_CLOSE') => ({
    id: 'i1', clientOrderId: 'order-action-0001', accountId: 'a', ownerRef: 'u', broker: 'ALPACA', strategyType: 'CASH_SECURED_PUT',
    symbol: 'AAPL', optionSymbol: 'AAPL261120P00220000', orderAction, contractsCount: 1, strikeCents: 22000, limitPriceCents: 350,
    orderType: 'LIMIT', requiredCollateralCents: 2_200_000, requiredShares: 0, status: 'SUBMITTED',
  } as never);
  const creds = { apiKey: 'k', secretKey: 's', paper: true as const };

  it.each([
    ['SELL_TO_OPEN', 'sell', 'sell_to_open'],
    ['BUY_TO_CLOSE', 'buy', 'buy_to_close'],
  ] as const)('Alpaca opciones: %s → side %s / position_intent %s', async (action, side, positionIntent) => {
    const fetchFn = vi.fn(async () => new Response(JSON.stringify({ id: 'BRK', status: 'accepted' }), { status: 200 }));
    await new AlpacaPaperBrokerAdapter({ fetchFn: fetchFn as never }).submitOrder(intent(action), creds);
    const body = JSON.parse((fetchFn.mock.calls[0] as unknown as [string, { body: string }])[1].body);
    expect(body).toMatchObject({ side, position_intent: positionIntent });
    expect(JSON.stringify(body)).not.toContain('buy_to_open');
  });

  const stockIntent = (orderAction: 'BUY' | 'SELL') => ({
    id: 'i2', clientOrderId: 'order-action-stock-0001', accountId: 'a', ownerRef: 'u', broker: 'ALPACA', strategyType: 'SPOT_STOCK',
    symbol: 'AAPL', optionSymbol: '', orderAction, contractsCount: 10, strikeCents: 0, limitPriceCents: 22000,
    orderType: 'LIMIT', requiredCollateralCents: 220000, requiredShares: orderAction === 'SELL' ? 10 : 0, status: 'SUBMITTED',
  } as never);

  it.each([
    ['BUY', 'buy'],
    ['SELL', 'sell'],
  ] as const)('Alpaca spot stock: %s → side %s (sin position_intent)', async (action, side) => {
    const fetchFn = vi.fn(async () => new Response(JSON.stringify({ id: 'BRK', status: 'accepted' }), { status: 200 }));
    await new AlpacaPaperBrokerAdapter({ fetchFn: fetchFn as never }).submitOrder(stockIntent(action), creds);
    const body = JSON.parse((fetchFn.mock.calls[0] as unknown as [string, { body: string }])[1].body);
    expect(body).toMatchObject({ symbol: 'AAPL', qty: '10', side });
    expect(body).not.toHaveProperty('position_intent');
  });
});
