import React from 'react';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { fireEvent, render, screen, waitFor } from '@testing-library/react';

// DOBLES: el cliente de API es un simulado. Nada se transmite a un broker ni a una base real (L0–L1).
const ACC_ID = 'a0eebc99-9c0b-4ef8-bb6d-6bb9bd380a11';
const state = vi.hoisted(() => ({ ctx: null as any }));
vi.mock('../../context/AppContext', () => ({ useApp: () => state.ctx }));

import { PreflightModal } from '../../components/PreflightModal';

const params = {
  strategyType: 'CASH_SECURED_PUT' as const, underlyingSymbol: 'AAPL', strikePriceUSD: 210, contracts: 1, limitPriceUSD: 3.5,
  daysToExpiration: 20, expirationDate: '2026-11-20', requiredCollateralUSD: 21000,
};

function setup(over: { broker?: string; accounts?: any[]; transmit?: any; create?: any; balances?: any } = {}) {
  const api = {
    createOrderIntent: vi.fn(over.create ?? (async () => ({ success: true, data: { id: 'intent-1', status: 'CREATED', clientOrderId: 'x' } }))),
    confirmOrderIntent: vi.fn(async () => ({ success: true, data: { confirmationToken: 'tok-1', expiresInSeconds: 300, summary: {} } })),
    transmitOrderIntent: vi.fn(over.transmit ?? (async () => ({ success: true, data: {} }))),
  };
  state.ctx = {
    broker: over.broker ?? 'ALPACA_PAPER', balances: over.balances ?? { freeBuyingPowerUSD: 100000 }, isLockedByUnknown: false, api, refreshState: vi.fn(async () => undefined),
    userProfile: { brokerAccounts: over.accounts ?? [{ id: ACC_ID, broker: over.broker ?? 'ALPACA_PAPER', accountNumber: 'PA-1' }] },
  };
  const onClose = vi.fn();
  const view = render(<PreflightModal isOpen onClose={onClose} orderParams={params} />);
  const show = (isOpen: boolean, orderParams = params) => view.rerender(<PreflightModal isOpen={isOpen} onClose={onClose} orderParams={orderParams} />);
  return { api, onClose, show };
}
const review = async () => { fireEvent.click(screen.getByRole('button', { name: /Revisar orden/i })); await waitFor(() => expect(screen.getByRole('button', { name: /Confirmar y Transmitir PAPER/i })).toBeDefined()); };

describe('3.5 / 3.3 orden en dos pasos: revisar → confirmar, sin envío automático', () => {
  beforeEach(() => { state.ctx = null; });

  it('revisar crea la intención y pide la confirmación al servidor, pero NO transmite', async () => {
    const { api } = setup();
    expect(screen.queryByRole('button', { name: /Confirmar y Transmitir PAPER/i })).toBeNull(); // solo existe tras revisar
    await review();
    expect(api.createOrderIntent).toHaveBeenCalledTimes(1);
    expect(api.createOrderIntent.mock.calls[0]![0]).toMatchObject({ accountId: ACC_ID, optionSymbol: 'AAPL261120P00210000', orderAction: 'SELL_TO_OPEN', contractsCount: 1, strikeCents: 21000, limitPriceCents: 350 });
    expect(api.confirmOrderIntent).toHaveBeenCalledWith('intent-1');
    expect(api.transmitOrderIntent).not.toHaveBeenCalled();
  });

  it('solo la acción explícita de confirmar transmite, con el token del servidor', async () => {
    const { api, onClose } = setup();
    await review();
    fireEvent.click(screen.getByRole('button', { name: /Confirmar y Transmitir PAPER/i }));
    await waitFor(() => expect(api.transmitOrderIntent).toHaveBeenCalledWith('intent-1', 'tok-1', undefined));
    await waitFor(() => expect(onClose).toHaveBeenCalled());
  });

  it('un reintento de la misma orden reutiliza el clientOrderId (no crea dos intenciones)', async () => {
    const create = vi.fn()
      .mockResolvedValueOnce({ success: false, error: 'timeout' })
      .mockResolvedValue({ success: true, data: { id: 'intent-1', status: 'CREATED', clientOrderId: 'x' } });
    const { api } = setup({ create });
    fireEvent.click(screen.getByRole('button', { name: /Revisar orden/i }));
    await waitFor(() => expect(screen.getByText(/timeout/)).toBeDefined());
    await review();
    expect(api.createOrderIntent).toHaveBeenCalledTimes(2);
    const [first, second] = api.createOrderIntent.mock.calls.map((c: any[]) => c[0].clientOrderId);
    expect(first).toBe(second);
  });

  it('sin ninguna cuenta no se inventa una: no hay llamadas al servidor', async () => {
    const { api } = setup({ accounts: [] });
    fireEvent.click(screen.getByRole('button', { name: /Revisar orden/i }));
    await waitFor(() => expect(screen.getByText(/No hay una cuenta vinculada de/)).toBeDefined());
    expect(api.createOrderIntent).not.toHaveBeenCalled();
  });

  it('una cuenta del broker con identificador inválido no se usa ni se reemplaza', async () => {
    const { api } = setup({ accounts: [{ id: 'not-a-uuid', broker: 'ALPACA_PAPER', accountNumber: 'PA-1' }] });
    fireEvent.click(screen.getByRole('button', { name: /Revisar orden/i }));
    await waitFor(() => expect(screen.getByText(/no tiene un identificador válido/)).toBeDefined());
    expect(api.createOrderIntent).not.toHaveBeenCalled();
  });

  it('IBKR exige elegir el canal antes de transmitir y lo envía sin normalizar', async () => {
    const { api } = setup({ broker: 'IBKR_GATEWAY' });
    await review();
    fireEvent.click(screen.getByRole('button', { name: /Confirmar y Transmitir PAPER/i }));
    await waitFor(() => expect(screen.getByText(/Elija el canal de IBKR/)).toBeDefined());
    expect(api.transmitOrderIntent).not.toHaveBeenCalled();
    fireEvent.change(screen.getByLabelText('Canal IBKR'), { target: { value: 'TWS' } });
    fireEvent.click(screen.getByRole('button', { name: /Confirmar y Transmitir PAPER/i }));
    await waitFor(() => expect(api.transmitOrderIntent).toHaveBeenCalledWith('intent-1', 'tok-1', 'TWS'));
  });

  it('con la transmisión deshabilitada (P-1) lo dice y no la presenta como enviada', async () => {
    const { api, onClose } = setup({ transmit: async () => ({ success: false, status: 403, code: 'TRANSMISSION_DISABLED', error: 'x' }) });
    await review();
    fireEvent.click(screen.getByRole('button', { name: /Confirmar y Transmitir PAPER/i }));
    await waitFor(() => expect(screen.getByText(/transmisión de órdenes está deshabilitada/i)).toBeDefined());
    expect(api.transmitOrderIntent).toHaveBeenCalledTimes(1);
    expect(onClose).not.toHaveBeenCalled();
  });
});

describe('C-UI-CUENTA: la cuenta corresponde al broker elegido y a la selección explícita del usuario', () => {
  const OTHER = 'b0eebc99-9c0b-4ef8-bb6d-6bb9bd380a22';
  const THIRD = 'c0eebc99-9c0b-4ef8-bb6d-6bb9bd380a33';

  it('solo hay una cuenta VÁLIDA de otro broker: no se sustituye, se bloquea con diagnóstico y no se llama al servidor', async () => {
    const { api } = setup({ broker: 'ALPACA_PAPER', accounts: [{ id: OTHER, broker: 'WEBULL_PAPER', accountNumber: 'WB-1' }] });
    fireEvent.click(screen.getByRole('button', { name: /Revisar orden/i }));
    await waitFor(() => expect(screen.getByText(/No hay una cuenta vinculada de ALPACA_PAPER/)).toBeDefined());
    expect(api.createOrderIntent).not.toHaveBeenCalled();
    expect(api.confirmOrderIntent).not.toHaveBeenCalled();
  });

  it('con cuentas de dos brokers usa exactamente la del broker elegido, con ese broker en la orden', async () => {
    const { api } = setup({ broker: 'ALPACA_PAPER', accounts: [
      { id: OTHER, broker: 'WEBULL_PAPER', accountNumber: 'WB-1' },
      { id: ACC_ID, broker: 'ALPACA_PAPER', accountNumber: 'PA-1' },
    ] });
    await review();
    expect(api.createOrderIntent.mock.calls[0]![0]).toMatchObject({ accountId: ACC_ID, broker: 'ALPACA_PAPER' });
  });

  it('con varias cuentas del mismo broker exige elegir; sin elegir no se crea nada y la elegida es la que se usa', async () => {
    const { api } = setup({ broker: 'ALPACA_PAPER', accounts: [
      { id: ACC_ID, broker: 'ALPACA_PAPER', accountNumber: 'PA-1', alias: 'Primera' },
      { id: THIRD, broker: 'ALPACA_PAPER', accountNumber: 'PA-2', alias: 'Segunda' },
    ] });
    fireEvent.click(screen.getByRole('button', { name: /Revisar orden/i }));
    await waitFor(() => expect(screen.getByText(/Elija la cuenta de broker/)).toBeDefined());
    expect(api.createOrderIntent).not.toHaveBeenCalled(); // no toma la primera por defecto
    fireEvent.change(screen.getByLabelText('Cuenta de broker'), { target: { value: THIRD } });
    await review();
    expect(api.createOrderIntent.mock.calls[0]![0]).toMatchObject({ accountId: THIRD });
  });
});

describe('W-PREFLIGHT-UI: ninguna comprobación se muestra aprobada sin respuesta real', () => {
  it('antes de revisar, nivel de opciones, pata única e intención figuran como no verificados (sin ✓ fijos)', async () => {
    setup();
    expect(screen.getByText(/Nivel de Opciones .* no verificado/i)).toBeDefined();
    expect(screen.getByText(/Restricción de pata única: no verificada/i)).toBeDefined();
    expect(screen.getByText(/Intención pendiente de crear y revisar/i)).toBeDefined();
    expect(screen.queryByText(/Idempotencia garantizada/i)).toBeNull();
    await review();
    expect(screen.getByText(/Intención creada y confirmada por el servidor/i)).toBeDefined();
  });
});

describe('C-UI-REAPERTURA: el token y la intención revisados no sobreviven a cerrar ni a cambiar de orden', () => {
  it('revisar A → cerrar → abrir B: no ofrece transmitir y nunca usa el token de A', async () => {
    const { api, show } = setup();
    await review();
    show(false);
    show(true, { ...params, underlyingSymbol: 'MSFT', strikePriceUSD: 400 });
    expect(screen.queryByRole('button', { name: /Confirmar y Transmitir PAPER/i })).toBeNull();
    expect(screen.getByRole('button', { name: /Revisar orden/i })).toBeDefined();
    expect(api.transmitOrderIntent).not.toHaveBeenCalled();
    await review(); // B se revisa por su cuenta: crea SU intención y SU token
    expect(api.createOrderIntent).toHaveBeenCalledTimes(2);
    expect(api.createOrderIntent.mock.calls[1]![0]).toMatchObject({ symbol: 'MSFT', optionSymbol: 'MSFT261120P00400000' });
    const ids = api.createOrderIntent.mock.calls.map((c: any[]) => c[0].clientOrderId);
    expect(ids[0]).not.toBe(ids[1]); // otra orden, otra identidad
  });

  it('cambiar los parámetros con el modal abierto también vuelve a la revisión', async () => {
    const { api, show } = setup();
    await review();
    show(true, { ...params, contracts: 3, requiredCollateralUSD: 63000 });
    expect(screen.queryByRole('button', { name: /Confirmar y Transmitir PAPER/i })).toBeNull();
    expect(api.transmitOrderIntent).not.toHaveBeenCalled();
  });

  it('cambiar de estrategia con el modal abierto exige revisar de nuevo', async () => {
    const { show } = setup();
    await review();
    show(true, { ...params, strategyType: 'COVERED_CALL' as any });
    expect(screen.queryByRole('button', { name: /Confirmar y Transmitir PAPER/i })).toBeNull();
  });

  it('un reintento real de la MISMA orden A tras cerrar conserva el clientOrderId (idempotencia)', async () => {
    const { api, show } = setup();
    await review();
    show(false);
    show(true);
    expect(screen.queryByRole('button', { name: /Confirmar y Transmitir PAPER/i })).toBeNull();
    await review();
    const [first, second] = api.createOrderIntent.mock.calls.map((c: any[]) => c[0].clientOrderId);
    expect(first).toBe(second);
  });

  it('la estimación de efectivo no se presenta como verificada', () => {
    setup();
    expect(screen.getByText(/Estimación local NO verificada/)).toBeDefined();
    expect(screen.queryByText(/Poder de compra disponible/)).toBeNull();
  });
});

describe('W-PREFLIGHT-CUENTA: la estimación global de efectivo no bloquea la revisión; decide el servidor', () => {
  it('con poder de compra global menor que el colateral igual permite revisar y crea la intención', async () => {
    const { api } = setup({ balances: { freeBuyingPowerUSD: 1 } });
    const btn = screen.getByRole('button', { name: /Revisar orden/i }) as HTMLButtonElement;
    expect(btn.disabled).toBe(false);
    await review();
    expect(api.createOrderIntent).toHaveBeenCalledTimes(1);
  });
});
