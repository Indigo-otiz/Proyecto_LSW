// v2-ordenes-paper-desde-modos · D1 · [ORD-UI-01], [ORD-UI-02], [ORD-UI-04], [ORD-UI-05], [ORD-UI-06]. Mesa de Órdenes con un cliente de
// API DOBLE: ninguna red ni broker; la transmisión responde como en la composición real (P-1 cerrada).
import React from 'react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';

const h = vi.hoisted(() => ({
  broker: 'ALPACA_PAPER',
  accounts: [] as Array<{ id: string; broker: string; accountNumber: string }>,
  api: {} as Record<string, ReturnType<typeof vi.fn>>,
}));
vi.mock('../../context/AppContext', () => ({
  useApp: () => ({
    api: h.api, broker: h.broker, balances: { unavailable: true }, isLockedByUnknown: false, refreshState: async () => {},
    userProfile: { globalUserId: 'u', brokerAccounts: h.accounts }, selectedSymbol: 'AAPL', orders: [],
  }),
}));

import { BrokerTradingHub } from '../trading/BrokerTradingHub';
import { orderParamsFromOpportunity } from '../trading/orderParamsFromOpportunity';
import type { OrderPreviewParams } from '../screener/OrderPreviewModal';
import type { Opportunity } from '../screener/screenerTypes';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
const historicalPanelSource = readFileSync(resolve(process.cwd(), 'src/features/backtest/HistoricalSimulationPanel.tsx'), 'utf8'); // vitest corre desde options-ui

const ALPACA = { id: 'acc-alpaca', broker: 'ALPACA_PAPER', accountNumber: 'PA12345678' };
const WEBULL = { id: 'acc-webull', broker: 'WEBULL_PAPER', accountNumber: 'WB87654321' };
const params: OrderPreviewParams = {
  strategyType: 'CASH_SECURED_PUT', underlyingSymbol: 'AAPL', optionSymbol: 'AAPL301220P00200000', strikePriceUSD: 200,
  expirationDate: '2030-12-20', limitPriceUSD: 2.5, contractsCount: 1, estimatedCollateralUSD: 20000,
};
const PREFLIGHT_OK = {
  passed: true, message: 'Preflight superado', observedAt: '2026-11-25T18:00:00.000Z',
  capacity: { kind: 'CASH', required: 2_000_000, verified: 5_000_000, unit: 'USD_CENTS', source: 'MIN_ALPACA_PAPER_CASH_AND_OPTIONS_BUYING_POWER', observedAt: '2026-11-25T18:00:00.000Z' },
  optionsLevel: { required: 1, reported: 3, field: 'options_trading_level' },
};
const setup = (over: Partial<Record<string, ReturnType<typeof vi.fn>>> = {}) => {
  h.api = {
    createOrderIntent: vi.fn(async () => ({ success: true, data: { id: 'intent-1', status: 'CREATED', clientOrderId: 'c-1' } })),
    confirmOrderIntent: vi.fn(async () => ({ success: true, data: { confirmationToken: 'tok', expiresInSeconds: 300, summary: {}, preflight: PREFLIGHT_OK } })),
    transmitOrderIntent: vi.fn(async () => ({ success: false, status: 403, code: 'TRANSMISSION_DISABLED', error: 'Transmisión de órdenes deshabilitada (compuerta P-1).' })),
    submitOrder: vi.fn(),
    ...over,
  };
};
afterEach(() => { cleanup(); vi.useRealTimers(); h.broker = 'ALPACA_PAPER'; h.accounts = []; });

describe('[ORD-UI-04] sin precios fijos en la Mesa de Órdenes', () => {
  it('ORD-UI-04-A sin cotización: no aparece 224.23 ni otro precio; la preparación exige un precio límite', async () => {
    h.accounts = [ALPACA]; setup();
    render(<BrokerTradingHub />);
    expect(document.body.textContent).not.toMatch(/224\.23|210\.00|3\.50/);
    expect((screen.getByLabelText('Precio Spot Actual') as HTMLInputElement).value).toBe('');
    expect((screen.getByLabelText('Precio Límite de Prima (USD / acción)') as HTMLInputElement).value).toBe('');
    fireEvent.change(screen.getByLabelText('Precio Strike ($)'), { target: { value: '200' } });
    fireEvent.change(screen.getByLabelText('Vencimiento'), { target: { value: '2030-12-20' } });
    fireEvent.click(screen.getByRole('button', { name: /Revisar orden y crear intención/ }));
    expect(await screen.findByText(/Indique un precio límite de prima positivo/)).toBeDefined();
    expect(h.api.createOrderIntent).not.toHaveBeenCalled();
  });
});

describe('[ORD-UI-02] resumen y confirmación expresa', () => {
  it('muestra cuenta PAPER abreviada, contrato, cantidad × 100, precio, capacidad con fuente y fecha y el plazo del token', async () => {
    h.accounts = [ALPACA]; setup();
    render(<BrokerTradingHub orderParams={params} />);
    fireEvent.click(screen.getByRole('button', { name: /Revisar orden y crear intención/ }));
    const summary = await screen.findByTestId('order-confirmation-summary');
    expect(summary.textContent).toContain('ALPACA_PAPER · PAPER · …5678');
    expect(summary.textContent).toContain('AAPL301220P00200000');
    expect(summary.textContent).toContain('1 × 100');
    expect(summary.textContent).toContain('$2.50 por acción');
    expect(screen.getByTestId('order-preflight-capacity').textContent).toMatch(/Colateral requerido \$20000\.00 · efectivo verificado \$50000\.00 \(fuente MIN_ALPACA_PAPER_CASH_AND_OPTIONS_BUYING_POWER, 2026-11-25T18:00:00\.000Z\)/);
    expect(screen.getByTestId('order-token-expiry').textContent).toMatch(/Confirmación válida durante 30\d s|Confirmación válida durante 2\d\d s/);
    expect(h.api.createOrderIntent).toHaveBeenCalledWith(expect.objectContaining({ optionSymbol: 'AAPL301220P00200000', limitPriceCents: 250, strikeCents: 20000, orderAction: 'SELL_TO_OPEN' }));
  });

  it('ORD-UI-02-A token vencido: tras 300 s no se ofrece transmitir hasta revisar de nuevo', async () => {
    vi.useFakeTimers({ toFake: ['Date', 'setInterval', 'clearInterval'] });
    h.accounts = [ALPACA]; setup();
    render(<BrokerTradingHub orderParams={params} />);
    await act(async () => { fireEvent.click(screen.getByRole('button', { name: /Revisar orden y crear intención/ })); });
    expect(screen.getByRole('button', { name: /Confirmar y Transmitir PAPER/ })).toBeDefined();
    await act(async () => { vi.advanceTimersByTime(301_000); });
    expect(screen.queryByRole('button', { name: /Confirmar y Transmitir PAPER/ })).toBeNull();
    expect(screen.getByTestId('order-token-expiry').textContent).toContain('La confirmación caducó');
  });

  it('preflight fallido en la confirmación: causa concreta y comprobaciones, sin token ni botón de transmitir', async () => {
    h.accounts = [ALPACA];
    setup({ confirmOrderIntent: vi.fn(async () => ({ success: false, status: 422, code: 'INSUFFICIENT_VERIFIED_CASH', error: 'El efectivo verificado no cubre el colateral de la CSP.',
      data: { preflight: { passed: false, code: 'INSUFFICIENT_VERIFIED_CASH', message: 'El efectivo verificado no cubre el colateral de la CSP.',
        checks: [{ id: 'OPTIONS_LEVEL', ok: true, detail: 'Nivel 3 ≥ 1' }, { id: 'CAPACITY', ok: false, detail: 'Efectivo verificado 1500000 < requerido 2000000 (centavos).' }] } } })) });
    render(<BrokerTradingHub orderParams={params} />);
    fireEvent.click(screen.getByRole('button', { name: /Revisar orden y crear intención/ }));
    expect(await screen.findByText(/Efectivo verificado insuficiente para el colateral de la CSP/)).toBeDefined();
    expect(screen.getByTestId('order-preflight-failure').textContent).toMatch(/No cumple: Efectivo verificado 1500000 < requerido 2000000/);
    expect(screen.queryByRole('button', { name: /Confirmar y Transmitir PAPER/ })).toBeNull();
  });
});

describe('[ORD-UI-05] causa visible de la transmisión no disponible', () => {
  it.each([
    ['TRANSMISSION_DISABLED', /compuerta P-1 del servidor está cerrada/],
    ['BROKER_NOT_ENABLED_FOR_OPTIONS', /solo CC\/CSP en Alpaca PAPER están habilitadas/],
  ])('ORD-UI-05-A %s: explica la causa, conserva la intención sin enviar y no ofrece habilitar la transmisión', async (code, text) => {
    h.accounts = [ALPACA];
    setup({ transmitOrderIntent: vi.fn(async () => ({ success: false, status: 403, code, error: 'denegado por el servidor' })) });
    render(<BrokerTradingHub orderParams={params} />);
    fireEvent.click(screen.getByRole('button', { name: /Revisar orden y crear intención/ }));
    // Espera ampliada: en CI la primera ejecución supera el límite de 1000 ms de findBy* (run 45752564699).
    fireEvent.click(await screen.findByLabelText('Acepto la obligación de asignación', {}, { timeout: 5000 }));
    fireEvent.click(screen.getByRole('button', { name: /Confirmar y Transmitir PAPER/ }));
    expect(await screen.findByText(text, {}, { timeout: 5000 })).toBeDefined();
    expect(screen.getByTestId('order-confirmation-summary')).toBeDefined(); // la intención sigue preparada, no se envió
    expect(screen.queryByRole('button', { name: /habilitar|abrir (la )?compuerta|activar transmisi/i })).toBeNull();
    expect(h.api.submitOrder).not.toHaveBeenCalled(); // el envío heredado no se usa
  });
});

describe('[ORD-UI-06] aceptación de la obligación de asignación en la confirmación de la orden', () => {
  it('ORD-UI-06-A CSP: el resumen muestra la obligación concreta y no se puede transmitir sin aceptarla', async () => {
    h.accounts = [ALPACA]; setup();
    render(<BrokerTradingHub orderParams={params} />);
    fireEvent.click(screen.getByRole('button', { name: /Revisar orden y crear intención/ }));
    const acceptance = await screen.findByTestId('order-assignment-acceptance');
    expect(acceptance.textContent).toContain('obligación de comprar 100 acciones de AAPL a $200.00');
    expect(acceptance.textContent).toContain('colateral $20,000.00 USD');
    const box = screen.getByLabelText('Acepto la obligación de asignación') as HTMLInputElement;
    expect(box.checked).toBe(false); // nunca viene marcada ni se hereda del análisis
    const transmit = screen.getByRole('button', { name: /Confirmar y Transmitir PAPER/ }) as HTMLButtonElement;
    expect(transmit.disabled).toBe(true);
    fireEvent.click(transmit);
    expect(h.api.transmitOrderIntent).not.toHaveBeenCalled();
    fireEvent.click(box);
    expect(transmit.disabled).toBe(false);
    fireEvent.click(transmit);
    await waitFor(() => expect(h.api.transmitOrderIntent).toHaveBeenCalledTimes(1)); // y la compuerta P-1 responde 403
  });

  it('ORD-UI-06-B CC: la obligación es entregar las acciones al strike', async () => {
    h.accounts = [ALPACA]; setup();
    render(<BrokerTradingHub orderParams={{ ...params, strategyType: 'COVERED_CALL', optionSymbol: 'AAPL301220C00250000', strikePriceUSD: 250, estimatedCollateralUSD: 0 }} />);
    fireEvent.click(screen.getByRole('button', { name: /Revisar orden y crear intención/ }));
    expect((await screen.findByTestId('order-assignment-acceptance')).textContent).toContain('obligación de entregar 100 acciones de AAPL a $250.00');
  });

  it('ORD-UI-06-C una nueva intención exige aceptar de nuevo', async () => {
    h.accounts = [ALPACA];
    let n = 0;
    setup({ createOrderIntent: vi.fn(async () => ({ success: true, data: { id: `intent-${++n}`, status: 'CREATED', clientOrderId: `c-${n}` } })) });
    render(<BrokerTradingHub orderParams={params} />);
    fireEvent.click(screen.getByRole('button', { name: /Revisar orden y crear intención/ }));
    fireEvent.click(await screen.findByLabelText('Acepto la obligación de asignación'));
    fireEvent.click(screen.getByRole('button', { name: 'Modificar Parámetros' }));
    fireEvent.click(await screen.findByRole('button', { name: /Revisar orden y crear intención/ }));
    await waitFor(() => expect(h.api.createOrderIntent).toHaveBeenCalledTimes(2));
    expect((await screen.findByLabelText('Acepto la obligación de asignación') as HTMLInputElement).checked).toBe(false);
  });
});

describe('[ORD-UI-01] flujo compartido desde los tres modos', () => {
  const opp = (over: Partial<Opportunity> = {}) => ({
    id: 'o1', symbol: 'AAPL', strategy: 'CASH_SECURED_PUT', optionSymbol: 'AAPL301220P00200000', optionType: 'PUT', strike: 200,
    expirationDate: '2030-12-20', dte: 1486, spot: 355.14, premium: 2.5, contract: null, ...over,
  }) as unknown as Opportunity;
  it('ORD-UI-01-A Modo 1: la oportunidad produce los mismos parámetros que la Mesa usa desde Modos 2 y 3', () => {
    expect(orderParamsFromOpportunity(opp(), 2, '2026-11-25T18:00:00.000Z')).toEqual({
      strategyType: 'CASH_SECURED_PUT', underlyingSymbol: 'AAPL', optionSymbol: 'AAPL301220P00200000', strikePriceUSD: 200,
      expirationDate: '2030-12-20', daysToExpiration: 1486, limitPriceUSD: 2.5, contractsCount: 2, estimatedCollateralUSD: 40000,
    });
  });
  it('sin contrato, sin prima de la cadena o con el contrato vencido no hay orden que preparar', () => {
    const now = '2026-11-25T18:00:00.000Z';
    expect(orderParamsFromOpportunity(opp({ optionSymbol: null }), 1, now)).toBeNull();
    expect(orderParamsFromOpportunity(opp({ premium: null }), 1, now)).toBeNull();
    expect(orderParamsFromOpportunity(opp({ expirationDate: '2026-11-24' }), 1, now)).toBeNull();
  });
  it('ORD-UI-01-B sesión Webull con una Alpaca vinculada: la Mesa solo propone la cuenta Webull', () => {
    h.broker = 'WEBULL_PAPER'; h.accounts = [WEBULL, ALPACA]; setup();
    render(<BrokerTradingHub orderParams={params} />);
    expect(document.body.textContent).toContain('WB87654321');
    expect(document.body.textContent).not.toContain('PA12345678');
  });
  it('ORD-UI-01-B varias cuentas del broker de la sesión: hay que elegir una de forma explícita', async () => {
    h.accounts = [ALPACA, { ...ALPACA, id: 'acc-alpaca-2', accountNumber: 'PA99990000' }]; setup();
    render(<BrokerTradingHub orderParams={params} />);
    expect((screen.getByLabelText('Cuenta de la orden') as HTMLSelectElement).value).toBe('');
    fireEvent.click(screen.getByRole('button', { name: /Revisar orden y crear intención/ }));
    expect(await screen.findByText(/Elija la cuenta de broker/)).toBeDefined();
    expect(h.api.createOrderIntent).not.toHaveBeenCalled();
  });
  it('ORD-UI-01-C la Simulación histórica no tiene acceso al flujo de orden', () => {
    expect(historicalPanelSource).not.toMatch(/OrderPreviewModal|BrokerTradingHub|onContinueToOrder|onPrepareOrder|createOrderIntent|Preparar orden/);
  });
});

describe('[ORD-UI-07] resultado de la transmisión tal como lo informa el broker', () => {
  const MARKET_CLOSED = { isOpen: false, nextOpen: '2026-11-27T09:30:00-05:00', nextClose: '2026-11-27T13:00:00-05:00', observedAt: '2026-11-26T14:50:41-05:00', source: 'ALPACA_PAPER_CLOCK' };
  const run = async (transmit: ReturnType<typeof vi.fn>, extra: Partial<Record<string, ReturnType<typeof vi.fn>>> = {}) => {
    h.accounts = [ALPACA];
    setup({
      confirmOrderIntent: vi.fn(async () => ({ success: true, data: { confirmationToken: 'tok', expiresInSeconds: 300, summary: {}, preflight: { ...PREFLIGHT_OK, market: MARKET_CLOSED } } })),
      transmitOrderIntent: transmit, ...extra,
    });
    render(<BrokerTradingHub orderParams={params} />);
    fireEvent.click(screen.getByRole('button', { name: /Revisar orden y crear intención/ }));
    expect((await screen.findByTestId('order-market-clock', {}, { timeout: 5000 })).textContent).toMatch(/Mercado cerrado según el broker · próxima apertura 2026-11-27T09:30/);
    expect(screen.getByTestId('order-confirmation-summary').textContent).toContain('SELL_TO_OPEN');
    fireEvent.click(await screen.findByLabelText('Acepto la obligación de asignación'));
    fireEvent.click(screen.getByRole('button', { name: /Confirmar y Transmitir PAPER/ }));
  };
  const sent = (submission: Record<string, unknown>) => vi.fn(async () => ({ success: true, data: { intent: { status: submission.status }, submission } }));

  it('recibida con mercado cerrado y estado en cola: muestra el ID, el estado del broker y «pendiente por horario»; permite consultar el estado', async () => {
    const reconcile = vi.fn(async () => ({ success: true, data: { reconciliation: { status: 'ACCEPTED', rawStatus: 'accepted', filledQuantity: 0 } } }));
    await run(sent({ status: 'ACCEPTED', brokerOrderId: 'alp-123', rawStatus: 'accepted', provenance: 'BROKER_RESPONSE' }), { reconcileOrderIntent: reconcile });
    const panel = await screen.findByTestId('order-result');
    expect(panel.textContent).toContain('Orden recibida por ALPACA');
    expect(screen.getByTestId('order-result-id').textContent).toContain('alp-123');
    expect(screen.getByTestId('order-result-pending-schedule').textContent).toMatch(/Pendiente por horario.*«accepted».*próxima apertura 2026-11-27/);
    fireEvent.click(screen.getByRole('button', { name: /Consultar estado en ALPACA/ }));
    expect((await screen.findByTestId('order-result-status')).textContent).toMatch(/Estado en ALPACA: accepted/);
    expect(reconcile).toHaveBeenCalledWith('intent-1');
  });
  it('recibida y ejecutada («filled»): no se afirma que esté pendiente por horario', async () => {
    await run(sent({ status: 'ACCEPTED', brokerOrderId: 'alp-9', rawStatus: 'filled', provenance: 'BROKER_RESPONSE' }));
    await screen.findByTestId('order-result');
    expect(screen.queryByTestId('order-result-pending-schedule')).toBeNull();
  });
  it('rechazada por Alpaca: muestra código y motivo del broker', async () => {
    await run(sent({ status: 'REJECTED', reasonCode: 'BROKER_REJECTED', errorMessage: 'insufficient options buying power', rawStatus: '403', provenance: 'BROKER_RESPONSE' }));
    const panel = await screen.findByTestId('order-result');
    expect(panel.textContent).toContain('Orden rechazada por ALPACA');
    expect(panel.textContent).toContain('BROKER_REJECTED');
    expect(screen.getByText(/Orden rechazada por el broker ALPACA \[BROKER_REJECTED · HTTP 403\]: insufficient options buying power/)).toBeDefined();
    expect(screen.queryByRole('button', { name: /Consultar estado/ })).toBeNull();
  });
  it('broker inalcanzable (resultado local): se dice que la orden NO salió de SIXSEVEN y no se ofrece consultar un ID inexistente', async () => {
    await run(sent({ status: 'REJECTED', reasonCode: 'NOT_SENT_UNREACHABLE', errorMessage: 'Broker inalcanzable; la orden no se envió', provenance: 'LOCAL' }));
    const panel = await screen.findByTestId('order-result');
    expect(panel.textContent).toContain('la solicitud no salió de SIXSEVEN');
    expect(screen.getByText(/La orden NO salió de SIXSEVEN \[NOT_SENT_UNREACHABLE\]/)).toBeDefined();
    expect(screen.queryByTestId('order-result-id')).toBeNull();
    expect(screen.queryByRole('button', { name: /Consultar estado/ })).toBeNull();
  });
  it('resultado ambiguo (UNKNOWN): no se anuncia como enviada ni rechazada; permite consultar el estado', async () => {
    await run(sent({ status: 'UNKNOWN', errorMessage: 'Gateway timeout' }));
    const panel = await screen.findByTestId('order-result');
    expect(panel.textContent).toContain('Resultado no confirmado por el broker');
    expect(screen.getByRole('button', { name: /Consultar estado en ALPACA/ })).toBeDefined();
    expect(screen.queryByText(/Orden recibida/)).toBeNull();
  });
  it('envío bloqueado localmente (403): el panel de resultado no aparece y la intención sigue preparada', async () => {
    await run(vi.fn(async () => ({ success: false, status: 403, code: 'TRANSMISSION_DISABLED', error: 'denegado' })));
    expect(await screen.findByText(/compuerta P-1 del servidor está cerrada/)).toBeDefined();
    expect(screen.queryByTestId('order-result')).toBeNull();
    expect(screen.getByTestId('order-confirmation-summary')).toBeDefined();
  });
});
