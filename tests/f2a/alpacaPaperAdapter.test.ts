import { describe, it, expect, vi } from 'vitest';
import { AlpacaPaperBrokerAdapter } from '../../projects/rest-api/options_api/src/adapters/brokers/alpaca/alpacaPaperAdapter.js';
import type { BrokerOrderIntent, BrokerCredentials } from '@sixseven/contracts';

describe('F2A AlpacaPaperBrokerAdapter', () => {
  const credentials: BrokerCredentials = {
    apiKey: 'PKTESTKEY12345',
    secretKey: 'SKTESTSECRET67890',
    paper: true,
    baseUrl: 'https://paper-api.alpaca.markets',
  };

  const sampleCspIntent: BrokerOrderIntent = {
    id: 'b1eebc99-9c0b-4ef8-bb6d-6bb9bd380a01',
    clientOrderId: 'csp-alpaca-test-001',
    accountId: 'a0eebc99-9c0b-4ef8-bb6d-6bb9bd380a11',
    ownerRef: 'user-001',
    broker: 'ALPACA',
    strategyType: 'CASH_SECURED_PUT',
    symbol: 'AAPL',
    optionSymbol: 'AAPL260116P00220000',
    orderAction: 'SELL_TO_OPEN',
    contractsCount: 1,
    strikeCents: 22000, // $220.00
    limitPriceCents: 350, // $3.50
    orderType: 'LIMIT',
    requiredCollateralCents: 2200000, // $22,000.00
    requiredShares: 0,
    status: 'CREATED',
    brokerOrderId: null,
    filledQuantity: 0,
    filledAvgPriceCents: null,
    lastErrorMessage: null,
    createdAt: new Date().toISOString(),
    updatedAt: new Date().toISOString(),
  };

  it('getAccount parses active paper account details and options level correctly', async () => {
    const mockFetch = vi.fn().mockResolvedValue({
      ok: true,
      status: 200,
      json: async () => ({
        id: 'alpaca-acc-123',
        account_number: 'PA37W890',
        status: 'ACTIVE',
        currency: 'USD',
        cash: '50000.00',
        buying_power: '100000.00',
        options_trading_level: 2,
        trading_blocked: false,
        account_blocked: false,
        transfers_blocked: false,
      }),
    });

    const adapter = new AlpacaPaperBrokerAdapter({ fetchFn: mockFetch as any });
    const snapshot = await adapter.getAccount(credentials);

    expect(snapshot.accountId).toBe('alpaca-acc-123');
    expect(snapshot.accountNumber).toBe('PA37W890');
    expect(snapshot.status).toBe('ACTIVE');
    expect(snapshot.cashCents).toBe(5000000);
    expect(snapshot.buyingPowerCents).toBe(10000000);
    expect(snapshot.optionsTradingLevel).toBe(2);
    expect(snapshot.tradingBlocked).toBe(false);
  });

  it('preflightOrder passes for valid CSP order with level 2 options and enough buying power', async () => {
    const mockFetch = vi.fn().mockResolvedValue({
      ok: true,
      status: 200,
      json: async () => ({
        id: 'alpaca-acc-123',
        account_number: 'PA37W890',
        status: 'ACTIVE',
        currency: 'USD',
        cash: '50000.00',
        buying_power: '50000.00', // $50,000 > $22,000 required
        options_trading_level: 2,
        trading_blocked: false,
        account_blocked: false,
        transfers_blocked: false,
      }),
    });

    const adapter = new AlpacaPaperBrokerAdapter({ fetchFn: mockFetch as any });
    const preflight = await adapter.preflightOrder(sampleCspIntent, credentials);

    expect(preflight.passed).toBe(true);
    expect(preflight.accountSnapshot?.optionsTradingLevel).toBe(2);
  });

  it('preflightOrder rejects CSP order if options level is less than 2', async () => {
    const mockFetch = vi.fn().mockResolvedValue({
      ok: true,
      status: 200,
      json: async () => ({
        id: 'alpaca-acc-123',
        account_number: 'PA37W890',
        status: 'ACTIVE',
        currency: 'USD',
        cash: '50000.00',
        buying_power: '50000.00',
        options_trading_level: 1, // Only level 1!
        trading_blocked: false,
        account_blocked: false,
        transfers_blocked: false,
      }),
    });

    const adapter = new AlpacaPaperBrokerAdapter({ fetchFn: mockFetch as any });
    const preflight = await adapter.preflightOrder(sampleCspIntent, credentials);

    expect(preflight.passed).toBe(false);
    expect(preflight.reasonCode).toBe('OPTIONS_LEVEL_INSUFFICIENT');
  });

  it('preflightOrder rejects CSP order if broker buying power is insufficient', async () => {
    const mockFetch = vi.fn().mockResolvedValue({
      ok: true,
      status: 200,
      json: async () => ({
        id: 'alpaca-acc-123',
        account_number: 'PA37W890',
        status: 'ACTIVE',
        currency: 'USD',
        cash: '10000.00',
        buying_power: '10000.00', // $10,000 < $22,000 required
        options_trading_level: 2,
        trading_blocked: false,
        account_blocked: false,
        transfers_blocked: false,
      }),
    });

    const adapter = new AlpacaPaperBrokerAdapter({ fetchFn: mockFetch as any });
    const preflight = await adapter.preflightOrder(sampleCspIntent, credentials);

    expect(preflight.passed).toBe(false);
    expect(preflight.reasonCode).toBe('INSUFFICIENT_BUYING_POWER');
  });

  it('submitOrder returns ACCEPTED on 201 response with brokerOrderId', async () => {
    const mockFetch = vi.fn().mockResolvedValue({
      ok: true,
      status: 201,
      json: async () => ({
        id: 'alpaca-order-999',
        client_order_id: sampleCspIntent.clientOrderId,
        status: 'accepted',
      }),
    });

    const adapter = new AlpacaPaperBrokerAdapter({ fetchFn: mockFetch as any });
    const res = await adapter.submitOrder(sampleCspIntent, credentials);

    expect(res.status).toBe('ACCEPTED');
    expect(res.brokerOrderId).toBe('alpaca-order-999');
    expect(res.clientOrderId).toBe(sampleCspIntent.clientOrderId);
  });

  it('submitOrder returns REJECTED on 422 validation failure without retrying', async () => {
    const mockFetch = vi.fn().mockResolvedValue({
      ok: false,
      status: 422,
      json: async () => ({
        message: 'invalid option symbol or outside trading hours',
      }),
    });

    const adapter = new AlpacaPaperBrokerAdapter({ fetchFn: mockFetch as any });
    const res = await adapter.submitOrder(sampleCspIntent, credentials);

    expect(res.status).toBe('REJECTED');
    expect(res.errorMessage).toContain('invalid option symbol');
  });

  it('submitOrder returns UNKNOWN on network timeout or 500 server error', async () => {
    const mockFetch = vi.fn().mockRejectedValue(new Error('ETIMEDOUT: Connection timed out'));

    const adapter = new AlpacaPaperBrokerAdapter({ fetchFn: mockFetch as any });
    const res = await adapter.submitOrder(sampleCspIntent, credentials);

    expect(res.status).toBe('UNKNOWN');
    expect(res.errorMessage).toContain('ETIMEDOUT');
  });

  it('getOrderStatus parses filled order and averages correctly', async () => {
    const mockFetch = vi.fn().mockResolvedValue({
      ok: true,
      status: 200,
      json: async () => ({
        id: 'alpaca-order-999',
        client_order_id: sampleCspIntent.clientOrderId,
        status: 'filled',
        filled_qty: '1',
        filled_avg_price: '3.65',
      }),
    });

    const adapter = new AlpacaPaperBrokerAdapter({ fetchFn: mockFetch as any });
    const status = await adapter.getOrderStatus(sampleCspIntent.clientOrderId, credentials);

    expect(status.status).toBe('FILLED');
    expect(status.brokerOrderId).toBe('alpaca-order-999');
    expect(status.filledQuantity).toBe(1);
    expect(status.filledAvgPriceCents).toBe(365);
  });

  it('getOrderStatus returns UNKNOWN when broker returns 404', async () => {
    const mockFetch = vi.fn().mockResolvedValue({
      ok: false,
      status: 404,
    });

    const adapter = new AlpacaPaperBrokerAdapter({ fetchFn: mockFetch as any });
    const status = await adapter.getOrderStatus(sampleCspIntent.clientOrderId, credentials);

    expect(status.status).toBe('UNKNOWN');
  });
});
