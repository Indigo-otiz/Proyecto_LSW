import React from 'react';
import { describe, it, expect, vi } from 'vitest';
import { render, screen, fireEvent, waitFor } from '@testing-library/react';
import { Button } from '../components/Button';
import { Badge } from '../components/Badge';
import { Field } from '../components/Field';
import { AppProvider } from '../context/AppContext';
import { AnalysisView } from '../screens/AnalysisView';
import { PreflightModal } from '../components/PreflightModal';
import { App } from '../App';

describe('Design System Components', () => {
  it('renders Button with variants and handles clicks', () => {
    const handleClick = vi.fn();
    render(<Button variant="primary" onClick={handleClick}>Transmitir Orden</Button>);

    const btn = screen.getByRole('button', { name: /Transmitir Orden/i });
    expect(btn).toBeDefined();
    // UI-1: la acción principal usa el relleno naranja `ss-action` con texto `ss-onAction` (VID-03).
    expect(btn.className).toContain('bg-ss-action');
    expect(btn.className).toContain('text-ss-onAction');

    fireEvent.click(btn);
    expect(handleClick).toHaveBeenCalledTimes(1);
  });

  it('renders Badge with correct colors', () => {
    render(<Badge variant="call">CALL</Badge>);
    const badge = screen.getByText('CALL');
    expect(badge).toBeDefined();
    expect(badge.className).toContain('text-ss-call');
  });

  it('renders Field with prefix, label and value', () => {
    render(<Field label="Strike" prefix="$" value="210.00" readOnly />);
    expect(screen.getByText('Strike')).toBeDefined();
    expect(screen.getByText('$')).toBeDefined();
    const input = screen.getByDisplayValue('210.00') as HTMLInputElement;
    expect(input).toBeDefined();
  });
});

describe('Quantitative Analysis & Simulator View', () => {
  it('renders CSP analysis view with inputs and metrics', async () => {
    render(
      <AppProvider>
        <AnalysisView onNavigateToOrders={vi.fn()} />
      </AppProvider>
    );

    await waitFor(() => {
      expect(screen.getByText(/Análisis de Estrategia/i)).toBeDefined();
      expect(screen.getByText('Cash-Secured Put (CSP)')).toBeDefined();
      expect(screen.getByText('Covered Call (CC)')).toBeDefined();
      expect(screen.getByText('Retorno Capital (ROC)')).toBeDefined();
      expect(screen.getByText('Tasa Anualizada (APR)')).toBeDefined();
    });
  });
});

describe('Preflight Modal Verification', () => {
  it('displays institutional checks and OCC symbol in PreflightModal', async () => {
    render(
      <AppProvider>
        <PreflightModal
          isOpen={true}
          onClose={vi.fn()}
          orderParams={{
            strategyType: 'CASH_SECURED_PUT',
            underlyingSymbol: 'AAPL',
            strikePriceUSD: 210.0,
            contracts: 1,
            limitPriceUSD: 3.5,
            daysToExpiration: 20,
            expirationDate: '2026-11-20',
            requiredCollateralUSD: 21000.0,
          }}
        />
      </AppProvider>
    );

    await waitFor(() => {
      expect(screen.getByText('Revisión Institucional de Orden')).toBeDefined();
      expect(screen.getByText('AAPL261120P00210000')).toBeDefined();
      expect(screen.getByText('$21000.00')).toBeDefined();
      expect(screen.getByText(/Nivel de Opciones/i)).toBeDefined();
    });
  });
});

describe('Authentication & Session Gate View', () => {
  it('renders AuthScreen with datastore choice and registers user', async () => {
    render(
      <AppProvider initialAuthenticated={false}>
        <App initialAuthenticated={false} />
      </AppProvider>
    );

    // v2-bui-pantalla-acceso: textos breves del acceso; la elección de almacén sigue siendo explícita.
    expect(screen.getByRole('heading', { level: 1, name: 'Entiende tus estrategias de opciones' })).toBeDefined();
    expect(screen.getByRole('group', { name: 'Dónde quieres trabajar' })).toBeDefined();
    expect(screen.getByLabelText('PostgreSQL / Supabase')).toBeDefined();
    expect(screen.getByLabelText('MongoDB')).toBeDefined();

    // Click register tab
    const registerTab = screen.getByRole('tab', { name: 'Crear cuenta' });
    fireEvent.click(registerTab);
    expect(registerTab.getAttribute('aria-selected')).toBe('true');
    expect(screen.getByText(/Crea tu usuario de SIXSEVEN/)).toBeDefined();
    expect(screen.getByLabelText('Nombre')).toBeDefined();
  });
});
