// v2-bui-navegacion-clara (NAV-06, NAV-07): máscara del número de cuenta en la cabecera y aviso UNKNOWN. Datos ficticios.
import React from 'react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen } from '@testing-library/react';

const ctx = vi.hoisted(() => ({ value: {} as Record<string, unknown> }));
vi.mock('../../context/AppContext', () => ({ useApp: () => ctx.value }));

import { Header, maskAccountNumber, maskAliasForHeader } from '../../components/Header';

const base = {
  datastore: 'POSTGRES_SUPABASE', broker: 'ALPACA_PAPER', traderName: 'Persona', theme: 'light', toggleTheme: () => {}, logout: () => {},
  balances: { totalCashUSD: 0, reservedCollateralUSD: 0, freeBuyingPowerUSD: 0, unavailable: true }, isLockedByUnknown: false,
};
const withAccount = (account: Record<string, unknown> | null, extra: Record<string, unknown> = {}) => {
  const profile = { globalUserId: 'u', brokerAccounts: account ? [account] : [] };
  ctx.value = { ...base, userProfile: profile, ...extra };
  return profile;
};
/** Todo lo que el marco expone: texto, atributos (title, aria-*, data-*) y enlaces. */
const exposed = (root: HTMLElement) => [root.textContent ?? '', ...Array.from(root.querySelectorAll('*')).flatMap((el) => Array.from(el.attributes).map((a) => a.value))].join(' | ');
afterEach(() => { cleanup(); vi.restoreAllMocks(); });

describe('NAV-06 · número de cuenta protegido', () => {
  it('máscara: últimos cuatro con número largo, nada con cuatro o menos, nulo si falta', () => {
    expect(maskAccountNumber('PA9F3K7Z4321')).toBe('••••4321');
    expect(maskAccountNumber('1234')).toBe('••••');
    expect(maskAccountNumber('12')).toBe('••••');
    expect(maskAccountNumber('')).toBeNull();
    expect(maskAccountNumber(undefined)).toBeNull();
    expect(maskAliasForHeader('Mi PA9F3K7Z4321', 'PA9F3K7Z4321')).toBe('Mi ••••4321');
  });
  it('cuenta con número largo: la cabecera no expone el número completo en texto ni atributos', () => {
    const account = { id: 'acc-1', broker: 'ALPACA_PAPER', alias: 'Alpaca principal', accountNumber: 'PA9F3K7Z4321' };
    const profile = withAccount(account);
    const { container } = render(<Header />);
    expect(screen.getByTestId('header-account-mask').textContent).toBe('(••••4321)');
    expect(exposed(container)).not.toContain('PA9F3K7Z4321');
    expect(exposed(container)).not.toContain('PA9F3K7Z');
    expect(profile.brokerAccounts[0]).toEqual(account); // valor original intacto
  });
  it('número corto o repetido en el alias: tampoco se revela y el alias original no cambia', () => {
    const account = { id: 'acc-2', broker: 'ALPACA_PAPER', alias: 'Cuenta 7781', accountNumber: '7781' };
    const profile = withAccount(account);
    const { container } = render(<Header />);
    expect(exposed(container)).not.toContain('7781');
    expect(screen.getByTestId('header-account-mask').textContent).toBe('(••••)');
    expect(profile.brokerAccounts[0]!.alias).toBe('Cuenta 7781');
  });
  it('sin cuenta: se conserva el estado sin cuenta, sin identificador de reserva', () => {
    withAccount(null);
    const { container } = render(<Header />);
    expect(screen.getByText('Sin Cuenta Vinculada')).toBeDefined();
    expect(screen.queryByTestId('header-account-mask')).toBeNull();
    expect(exposed(container)).not.toMatch(/••••/);
  });
  it('cuenta sin número: muestra el alias y no inventa una máscara', () => {
    withAccount({ id: 'acc-3', broker: 'ALPACA_PAPER', alias: 'Alpaca', accountNumber: '' });
    render(<Header />);
    expect(screen.getByText('Alpaca')).toBeDefined();
    expect(screen.queryByTestId('header-account-mask')).toBeNull();
  });
});

describe('NAV-07 · aviso UNKNOWN', () => {
  it('se muestra como alerta con su motivo y lleva a Mis órdenes', () => {
    withAccount(null, { isLockedByUnknown: true });
    const toOrders = vi.fn();
    render(<Header onNavigateToOrders={toOrders} />);
    const alert = screen.getByRole('alert');
    expect(alert.textContent).toMatch(/UNKNOWN/);
    expect(alert.textContent).toMatch(/No se permiten nuevas transmisiones hacia el broker hasta su conciliación/);
    fireEvent.click(screen.getByRole('button', { name: 'Ver mis órdenes' }));
    expect(toOrders).toHaveBeenCalledTimes(1);
  });
  it('sin UNKNOWN no hay aviso y la cabecera no anuncia transmisión habilitada', () => {
    withAccount(null, { isLockedByUnknown: false });
    const { container } = render(<Header />);
    expect(screen.queryByRole('alert')).toBeNull();
    expect(container.textContent).not.toMatch(/transmisión habilitada|ARMADO|OK\b/i);
  });
});
