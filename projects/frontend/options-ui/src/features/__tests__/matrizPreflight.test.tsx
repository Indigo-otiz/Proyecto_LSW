// PUENTE modos → preflight → confirmación → envío PAPER (todo con DOBLES del cliente de API: no transmite a ningún broker).
// Prueba que la previsualización de los modos 2 y 3 ya no es un callejón sin salida y que la orden pasa por el flujo existente
// en dos pasos (revisar → confirmar) con la cuenta elegida explícitamente y un único clientOrderId por orden.
import React from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';

vi.mock('lightweight-charts', async () => (await import('./mockLightweightCharts')).lightweightChartsMock);

const state = vi.hoisted(() => ({ ctx: null as any }));
vi.mock('../../context/AppContext', () => ({ useApp: () => state.ctx, AppProvider: ({ children }: { children: unknown }) => children }));

// Los módulos de análisis se sustituyen por un botón que entrega los parámetros de la previsualización a AnalysisView
// (la previsualización real se prueba más abajo con los componentes reales).
const PARAMS = { strategyType: 'CASH_SECURED_PUT' as const, underlyingSymbol: 'AAPL', optionSymbol: 'AAPL261218P00095000', strikePriceUSD: 95, expirationDate: '2026-12-18', daysToExpiration: 38, limitPriceUSD: 1.5, contractsCount: 2, estimatedCollateralUSD: 19000 };
vi.mock('../screener/AssetDetailMode2', () => ({ AssetDetailMode2: (p: { onContinueToOrder?: (x: unknown) => void }) => <button onClick={() => p.onContinueToOrder?.(PARAMS)}>stub-modo2-continuar</button> }));
vi.mock('../screener/StrategyRecommenderMode3', () => ({ StrategyRecommenderMode3: (p: { onContinueToOrder?: (x: unknown) => void }) => <button onClick={() => p.onContinueToOrder?.({ ...PARAMS, strategyType: 'COVERED_CALL', optionSymbol: 'AAPL261218C00110000', strikePriceUSD: 110, estimatedCollateralUSD: 22000 })}>stub-modo3-continuar</button> }));
vi.mock('../screener/OpportunityScreenerMode1', () => ({ OpportunityScreenerMode1: () => <div>stub-modo1</div> }));

import { AnalysisView } from '../../screens/AnalysisView';

const ACC_ALP = 'a0eebc99-9c0b-4ef8-bb6d-6bb9bd380a11';
const ACC_ALP2 = 'b1ffcd99-9c0b-4ef8-bb6d-6bb9bd380a22';

function setup(over: { accounts?: any[]; create?: any; transmit?: any } = {}) {
  const api = {
    calculateSimulation: vi.fn(async () => null),
    createOrderIntent: vi.fn(over.create ?? (async () => ({ success: true, data: { id: 'intent-1', status: 'CREATED', clientOrderId: 'x' } }))),
    confirmOrderIntent: vi.fn(async () => ({ success: true, data: { confirmationToken: 'tok-1', expiresInSeconds: 300, summary: {} } })),
    transmitOrderIntent: vi.fn(
      over.transmit ??
        (async () => ({
          success: true,
          data: {
            submission: { status: 'ACCEPTED', brokerOrderId: 'ord-alpaca-test-123' },
            intent: { status: 'ACCEPTED', brokerOrderId: 'ord-alpaca-test-123' },
          },
        }))
    ),
  };
  state.ctx = {
    strategy: 'CASH_SECURED_PUT', setStrategy: vi.fn(), selectedSymbol: 'AAPL', isLockedByUnknown: false, api, broker: 'ALPACA_PAPER',
    balances: { freeBuyingPowerUSD: 100000 }, refreshState: vi.fn(async () => undefined),
    userProfile: { brokerAccounts: over.accounts ?? [{ id: ACC_ALP, broker: 'ALPACA_PAPER', accountNumber: 'PA-1' }] },
  };
  const onNavigateToOrders = vi.fn();
  render(<AnalysisView initialMode="mode2" onNavigateToOrders={onNavigateToOrders} />);
  return { api, onNavigateToOrders };
}
const review = async () => {
  fireEvent.click(await screen.findByRole('button', { name: /Revisar orden/i }));
  await waitFor(() => expect(screen.getByRole('button', { name: /Confirmar y Transmitir PAPER/i })).toBeDefined());
};

beforeEach(() => { state.ctx = null; });
afterEach(() => cleanup());

describe('modos → preflight existente (AnalysisView)', () => {
  it('Modo 2: continuar abre el preflight con los parámetros del contrato; revisar crea UNA intención y pide el token; no transmite', async () => {
    const { api } = setup();
    fireEvent.click(await screen.findByText('stub-modo2-continuar'));
    await review();
    expect(api.createOrderIntent).toHaveBeenCalledTimes(1);
    expect(api.createOrderIntent.mock.calls[0]![0]).toMatchObject({ accountId: ACC_ALP, optionSymbol: 'AAPL261218P00095000', orderAction: 'SELL_TO_OPEN', contractsCount: 2, strikeCents: 9500, limitPriceCents: 150 });
    expect(api.confirmOrderIntent).toHaveBeenCalledWith('intent-1');
    expect(api.transmitOrderIntent).not.toHaveBeenCalled(); // la confirmación del usuario es un paso aparte
  });

  it('solo la confirmación explícita transmite, con el token del servidor, y navega a Órdenes', async () => {
    const { api, onNavigateToOrders } = setup();
    fireEvent.click(await screen.findByText('stub-modo2-continuar'));
    await review();
    fireEvent.click(screen.getByLabelText('Acepto la obligación de asignación')); // [ORD-UI-06]
    fireEvent.click(screen.getByRole('button', { name: /Confirmar y Transmitir PAPER/i }));
    await waitFor(() => expect(api.transmitOrderIntent).toHaveBeenCalledWith('intent-1', 'tok-1', undefined));
    await waitFor(() => expect(onNavigateToOrders).toHaveBeenCalled());
  });

  it('transmisión rechazada (REJECTED) muestra error y no navega a Órdenes', async () => {
    const transmit = vi.fn(async () => ({
      success: true,
      data: {
        submission: { status: 'REJECTED', errorMessage: 'Fondos insuficientes en el broker' },
        intent: { status: 'REJECTED', lastErrorMessage: 'Fondos insuficientes en el broker' },
      },
    }));
    const { onNavigateToOrders } = setup({ transmit });
    fireEvent.click(await screen.findByText('stub-modo2-continuar'));
    await review();
    fireEvent.click(screen.getByLabelText('Acepto la obligación de asignación')); // [ORD-UI-06]
    fireEvent.click(screen.getByRole('button', { name: /Confirmar y Transmitir PAPER/i }));
    await waitFor(() => expect(screen.getByText(/Orden rechazada por el broker/i)).toBeDefined());
    expect(screen.getByText(/Fondos insuficientes en el broker/i)).toBeDefined();
    expect(onNavigateToOrders).not.toHaveBeenCalled();
  });

  it('transmisión con resultado UNKNOWN muestra advertencia y no navega a Órdenes', async () => {
    const transmit = vi.fn(async () => ({
      success: true,
      data: {
        submission: { status: 'UNKNOWN', errorMessage: 'Gateway timeout' },
        intent: { status: 'UNKNOWN', lastErrorMessage: 'Gateway timeout' },
      },
    }));
    const { onNavigateToOrders } = setup({ transmit });
    fireEvent.click(await screen.findByText('stub-modo2-continuar'));
    await review();
    fireEvent.click(screen.getByLabelText('Acepto la obligación de asignación')); // [ORD-UI-06]
    fireEvent.click(screen.getByRole('button', { name: /Confirmar y Transmitir PAPER/i }));
    await waitFor(() => expect(screen.getByText(/Estado incierto en el broker/i)).toBeDefined());
    expect(screen.getByText(/Gateway timeout/i)).toBeDefined();
    expect(onNavigateToOrders).not.toHaveBeenCalled();
  });

  it('Modo 3 (Covered Call): el preflight recibe la estrategia y el contrato CALL; cancelar no crea ninguna orden', async () => {
    const { api } = setup();
    fireEvent.click(screen.getByRole('tab', { name: /Modo 3/ }));
    fireEvent.click(await screen.findByText('stub-modo3-continuar'));
    await screen.findByRole('button', { name: /Revisar orden/i });
    expect(document.body.textContent).toMatch(/COVERED CALL/);
    expect(document.body.textContent).toContain('$110.00');
    expect(api.createOrderIntent).not.toHaveBeenCalled(); // abrir el preflight no crea ninguna orden
    fireEvent.click(screen.getByRole('button', { name: /Cancelar|Cerrar/i }));
    expect(api.createOrderIntent).not.toHaveBeenCalled();
  });

  it('con dos cuentas del mismo broker el usuario debe elegir cuál; no se toma una por defecto', async () => {
    const { api } = setup({ accounts: [{ id: ACC_ALP, broker: 'ALPACA_PAPER', accountNumber: 'PA-1' }, { id: ACC_ALP2, broker: 'ALPACA_PAPER', accountNumber: 'PA-2' }] });
    fireEvent.click(await screen.findByText('stub-modo2-continuar'));
    fireEvent.click(await screen.findByRole('button', { name: /Revisar orden/i }));
    await new Promise((r) => setTimeout(r, 50));
    expect(api.createOrderIntent).not.toHaveBeenCalled();
  });

  it('un reintento tras un fallo de red reutiliza el clientOrderId (protección contra órdenes duplicadas)', async () => {
    const create = vi.fn().mockResolvedValueOnce({ success: false, error: 'timeout' })
      .mockResolvedValue({ success: true, data: { id: 'intent-1', status: 'CREATED', clientOrderId: 'x' } });
    const { api } = setup({ create });
    fireEvent.click(await screen.findByText('stub-modo2-continuar'));
    fireEvent.click(await screen.findByRole('button', { name: /Revisar orden/i }));
    await waitFor(() => expect(screen.getByText(/timeout/)).toBeDefined());
    await review();
    expect(api.createOrderIntent).toHaveBeenCalledTimes(2);
    const [first, second] = api.createOrderIntent.mock.calls.map((c: any[]) => c[0].clientOrderId);
    expect(first).toBe(second);
  });

  it('modificar parámetros tras un fallo genera un nuevo clientOrderId (evita ClientOrderIdConflictError)', async () => {
    const create = vi.fn().mockResolvedValueOnce({ success: false, error: 'network error' })
      .mockResolvedValue({ success: true, data: { id: 'intent-2', status: 'CREATED', clientOrderId: 'y' } });
    const { api } = setup({ create });
    fireEvent.click(await screen.findByText('stub-modo2-continuar'));
    fireEvent.click(await screen.findByRole('button', { name: /Revisar orden/i }));
    await waitFor(() => expect(screen.getByText(/network error/)).toBeDefined());

    // Cambiar la cantidad de contratos de 2 a 5
    const contractsInput = screen.getByDisplayValue(2);
    fireEvent.change(contractsInput, { target: { value: '5' } });

    await review();
    expect(api.createOrderIntent).toHaveBeenCalledTimes(2);
    const [first, second] = api.createOrderIntent.mock.calls.map((c: any[]) => c[0].clientOrderId);
    expect(first).not.toBe(second);
  });

  it('sin ninguna cuenta del broker no se inventa una: no hay llamadas de creación', async () => {
    const { api } = setup({ accounts: [] });
    fireEvent.click(await screen.findByText('stub-modo2-continuar'));
    fireEvent.click(await screen.findByRole('button', { name: /Revisar orden/i }));
    await waitFor(() => expect(screen.getByText(/No hay una cuenta vinculada de/)).toBeDefined());
    expect(api.createOrderIntent).not.toHaveBeenCalled();
  });
});

// ---- previsualización REAL (componente real): la salida hacia el preflight es opcional y entrega los parámetros exactos
describe('OrderPreviewModal: salida opcional hacia el preflight', () => {
  it('con onContinue muestra «Continuar a preflight y confirmación» y entrega los parámetros; sin él sigue de solo lectura', async () => {
    const { OrderPreviewModal } = await import('../screener/OrderPreviewModal');
    const onContinue = vi.fn();
    const view = render(<OrderPreviewModal isOpen onClose={() => undefined} params={PARAMS} freeBuyingPowerUSD={50000} onContinue={onContinue} />);
    expect(within(screen.getByTestId('order-preview-modal')).getAllByRole('button')).toHaveLength(3);
    fireEvent.click(screen.getByText('Continuar a preflight y confirmación'));
    expect(onContinue).toHaveBeenCalledWith(PARAMS);
    view.rerender(<OrderPreviewModal isOpen onClose={() => undefined} params={PARAMS} freeBuyingPowerUSD={50000} />);
    expect(within(screen.getByTestId('order-preview-modal')).getAllByRole('button')).toHaveLength(2);
  });
});
