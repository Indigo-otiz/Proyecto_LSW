import React from 'react';
import { describe, it, expect, vi } from 'vitest';
import { render, screen, fireEvent, waitFor } from '@testing-library/react';
import { AppProvider } from '../../context/AppContext';
import { ChainView } from '../../screens/ChainView';
import type { OptionQuote, ChainStrikeRow } from '../../types';

vi.mock('../../components/TradingViewChart', () => ({
  TradingViewChart: () => <div data-testid="tv-chart" />,
}));

describe('ChainView Dual Actions (Evaluar vs Operar)', () => {
  const dummyQuote: OptionQuote = {
    symbol: 'AAPL261120C00210000',
    underlying: 'AAPL',
    strike: 210,
    expiration: '2026-11-20',
    optionType: 'CALL',
    bid: 3.4,
    ask: 3.6,
    mid: 3.5,
    iv: 0.25,
    delta: 0.45,
    openInterest: 100,
    volume: 50,
  };

  const dummyPutQuote: OptionQuote = {
    symbol: 'AAPL261120P00210000',
    underlying: 'AAPL',
    strike: 210,
    expiration: '2026-11-20',
    optionType: 'PUT',
    bid: 1.1,
    ask: 1.3,
    mid: 1.2,
    iv: 0.22,
    delta: -0.25,
    openInterest: 80,
    volume: 30,
  };

  const dummyStrikes: ChainStrikeRow[] = [
    {
      strike: 210,
      call: dummyQuote,
      put: dummyPutQuote,
    },
  ];

  it('renderiza botones duales "Evaluar" y "Operar CC" / "Operar CSP" para cada strike', async () => {
    vi.stubGlobal('fetch', vi.fn(async (url: string) => {
      if (url.includes('/market/quotes')) {
        // R2: cotización con el contrato real del servidor (céntimos, símbolo, fuente y fecha original). La versión
        // anterior de este doble no traía spotPriceCents y la vista entregaba un spot 0 que esta prueba aceptaba.
        return new Response(JSON.stringify({
          status: 'success',
          data: { symbol: 'AAPL', spotPriceCents: 22000, bidCents: null, askCents: null, source: 'ALPACA_LIVE_FEED',
            timestamp: '2026-11-20T15:00:00.000Z', observedAt: '2026-11-20T15:00:00.000Z', capturedAt: '2026-11-20T15:00:02.000Z' },
        }), { status: 200, headers: { 'Content-Type': 'application/json' } });
      }
      if (url.includes('/expirations')) {
        return new Response(JSON.stringify({
          status: 'success',
          data: ['2026-11-20'],
        }), { status: 200, headers: { 'Content-Type': 'application/json' } });
      }
      if (url.includes('/market/chain')) {
        return new Response(JSON.stringify({
          status: 'success',
          source: 'ALPACA',
          data: [
            {
              strikeCents: 21000,
              call: {
                symbol: 'AAPL261120C00210000',
                underlying: 'AAPL',
                strikeCents: 21000,
                expirationDate: '2026-11-20',
                bidCents: 340,
                askCents: 360,
                midCents: 350,
                impliedVolatility: 0.25,
                delta: 0.45,
              },
              put: {
                symbol: 'AAPL261120P00210000',
                underlying: 'AAPL',
                strikeCents: 21000,
                expirationDate: '2026-11-20',
                bidCents: 110,
                askCents: 130,
                midCents: 120,
                impliedVolatility: 0.22,
                delta: -0.25,
              },
            },
          ],
        }), { status: 200, headers: { 'Content-Type': 'application/json' } });
      }
      return new Response(JSON.stringify({ status: 'success', data: {} }), { status: 200 });
    }));

    const onEval = vi.fn();
    const onOrder = vi.fn();

    render(
      <AppProvider>
        <ChainView
          onSelectOptionForEvaluation={onEval}
          onSelectOptionForOrder={onOrder}
        />
      </AppProvider>
    );

    // Wait for the chain rows to render
    await waitFor(() => {
      expect(screen.getAllByText('Evaluar').length).toBeGreaterThan(0);
      expect((screen.getAllByText('Evaluar')[0] as HTMLButtonElement).disabled).toBe(false); // spot verificable cargado
    });

    const evalButtons = screen.getAllByText('Evaluar');
    const operateCcButton = screen.getByText('Operar CC');
    const operateCspButton = screen.getByText('Operar CSP');

    expect(operateCcButton).toBeDefined();
    expect(operateCspButton).toBeDefined();
    expect(evalButtons.length).toBe(2); // One for Call, one for Put

    // Click "Evaluar" on call
    fireEvent.click(evalButtons[0]);
    expect(onEval).toHaveBeenCalledTimes(1);
    expect(onEval).toHaveBeenCalledWith(expect.objectContaining({ strike: 210 }), 220);

    // Click "Operar CC"
    fireEvent.click(operateCcButton);
    expect(onOrder).toHaveBeenCalledTimes(1);
    expect(onOrder).toHaveBeenCalledWith(expect.objectContaining({ strike: 210, optionType: 'CALL' }), 220);

    // Click "Operar CSP"
    fireEvent.click(operateCspButton);
    expect(onOrder).toHaveBeenCalledTimes(2);
    expect(onOrder).toHaveBeenLastCalledWith(expect.objectContaining({ strike: 210, optionType: 'PUT' }), 220);

    vi.unstubAllGlobals();
  });
});
