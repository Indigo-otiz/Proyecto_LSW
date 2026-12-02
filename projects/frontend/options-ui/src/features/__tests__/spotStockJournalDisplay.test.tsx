import React from 'react';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { render, screen } from '@testing-library/react';

const state = vi.hoisted(() => ({ ctx: null as any }));
vi.mock('../../context/AppContext', () => ({ useApp: () => state.ctx }));

import { OrdersView } from '../../screens/OrdersView';
import { PortfolioView } from '../../screens/PortfolioView';
import { BrokerTradingHub } from '../trading/BrokerTradingHub';

describe('Visualización de órdenes SPOT_STOCK en Journal, Recent Orders y Portfolio', () => {
  beforeEach(() => {
    state.ctx = null;
  });

  const mockSpotOrder = {
    id: 'ord-stk-1234567890',
    clientIntentId: 'ord-stk-1234567890',
    accountReference: 'acc-1',
    broker: 'ALPACA',
    strategyType: 'SPOT_STOCK',
    underlyingSymbol: 'SPY',
    occSymbol: '',
    side: 'BUY',
    quantity: 200,
    limitPriceUSD: 224.23,
    requiredCollateralUSD: 44846.0,
    status: 'CREATED',
    createdAt: '2026-11-24T18:56:13.485Z',
    reconciledFill: false,
  };

  it('OrdersView renderiza el badge SPOT y el símbolo SPY cuando occSymbol está vacío', () => {
    state.ctx = {
      orders: [mockSpotOrder],
      isLockedByUnknown: false,
      refreshState: vi.fn(),
    };

    render(<OrdersView />);

    expect(screen.getByText('SPOT')).toBeDefined();
    expect(screen.queryByText('CC')).toBeNull();
    expect(screen.getByText('SPY')).toBeDefined();
    expect(screen.getByText('SÍMBOLO / OCC')).toBeDefined();
  });

  it('BrokerTradingHub muestra el símbolo SPY en la tabla de órdenes recientes cuando occSymbol está vacío', () => {
    state.ctx = {
      broker: 'ALPACA_PAPER',
      balances: { freeBuyingPowerUSD: 50000 },
      isLockedByUnknown: false,
      api: { createOrderIntent: vi.fn(), confirmOrderIntent: vi.fn(), transmitOrderIntent: vi.fn() },
      refreshState: vi.fn(),
      userProfile: { brokerAccounts: [{ id: 'acc-1', broker: 'ALPACA_PAPER', accountNumber: 'PA-1' }] },
      orders: [mockSpotOrder],
      selectedSymbol: 'SPY',
    };

    render(<BrokerTradingHub />);

    expect(screen.getByText('Órdenes Recientes del Almacén')).toBeDefined();
    expect(screen.getByText('SPY')).toBeDefined();
  });

  it('PortfolioView renderiza badge SPOT, símbolo SPY, cantidad en acciones e importe sin multiplicador x100', () => {
    state.ctx = {
      orders: [{ ...mockSpotOrder, status: 'FILLED' }],
      datastore: 'MONGODB',
      refreshState: vi.fn(),
      userProfile: { brokerAccounts: [{ id: 'acc-1', broker: 'ALPACA_PAPER', accountNumber: 'PA-1' }] },
      balances: { totalCashUSD: 100000, reservedCollateralUSD: 0, freeBuyingPowerUSD: 100000 },
    };

    render(<PortfolioView />);

    expect(screen.getByText('SPOT')).toBeDefined();
    expect(screen.getByText('SPY')).toBeDefined();
    expect(screen.getByText('200 acc.')).toBeDefined();
    expect(screen.queryByText('200 (x100)')).toBeNull();
    expect(screen.getAllByText('$44846.00').length).toBe(2);
    expect(screen.queryByText('$4484600.00')).toBeNull();
  });
});
