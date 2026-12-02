import React from 'react';
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { render, screen, fireEvent } from '@testing-library/react';

vi.mock('lightweight-charts', async () => (await import('./mockLightweightCharts')).lightweightChartsMock);

import { AppProvider } from '../../context/AppContext';
import { AnalysisView } from '../../screens/AnalysisView';

beforeEach(() => {
  vi.stubGlobal('fetch', vi.fn(async () => new Response(JSON.stringify({ status: 'error' }), { status: 503 })));
});
afterEach(() => vi.unstubAllGlobals());

const mount = (props: Partial<React.ComponentProps<typeof AnalysisView>> = {}) =>
  render(<AppProvider><AnalysisView onNavigateToOrders={vi.fn()} {...props} /></AppProvider>);

describe('AnalysisView integra los tres modos y la Mesa de Órdenes (task 7.1)', { timeout: 60000 }, () => {
  it('ofrece la Mesa de Órdenes por defecto, los tres modos y la Simulación histórica', async () => {
    mount();
    expect(await screen.findByText('Resumen de Liquidación y Riesgo', {}, { timeout: 15000 })).toBeDefined();
    const tabs = screen.getAllByRole('tab').map((t) => t.textContent);
    expect(tabs).toEqual(['Mesa de Órdenes', 'Modo 1 · Buscar oportunidades', 'Modo 2 · Analizar un activo', 'Modo 3 · Comparar estrategias', 'Simulación histórica']);
    expect(screen.getByRole('tab', { name: 'Mesa de Órdenes' }).getAttribute('aria-selected')).toBe('true');
  });

  it('cambia entre modos y vuelve a la Mesa de Órdenes sin perder la vista', async () => {
    mount();
    fireEvent.click(screen.getByRole('tab', { name: /Modo 1/ }));
    expect(await screen.findByTestId('mode1', {}, { timeout: 15000 })).toBeDefined();
    expect(screen.queryByText('Resumen de Liquidación y Riesgo')).toBeNull();
    fireEvent.click(screen.getByRole('tab', { name: /Modo 3/ }));
    expect(await screen.findByTestId('mode3', {}, { timeout: 15000 })).toBeDefined();
    fireEvent.click(screen.getByRole('tab', { name: /Modo 2/ }));
    expect(await screen.findByTestId('mode2', {}, { timeout: 15000 })).toBeDefined();
    fireEvent.click(screen.getByRole('tab', { name: 'Mesa de Órdenes' }));
    expect(await screen.findByText('Resumen de Liquidación y Riesgo', {}, { timeout: 15000 })).toBeDefined();
  });

  it('abre la Simulación histórica dentro de Estrategias sin añadir destinos a la navegación global', async () => {
    mount();
    fireEvent.click(screen.getByRole('tab', { name: 'Simulación histórica' }));
    expect(await screen.findByRole('region', { name: 'Simulación histórica' }, { timeout: 15000 })).toBeDefined();
    expect(screen.getByRole('tab', { name: 'Posición única' })).toBeDefined();
  });

  it('puede abrirse directamente en un modo (navegación desde otras vistas)', async () => {
    mount({ initialMode: 'mode3' });
    expect(await screen.findByTestId('mode3', {}, { timeout: 15000 })).toBeDefined();
  });

  it('los modos nuevos no montan el flujo de transmisión (PreflightModal) del simulador', async () => {
    mount({ initialMode: 'mode1' });
    await screen.findByTestId('mode1', {}, { timeout: 15000 });
    expect(screen.queryByText('Revisión Institucional de Orden')).toBeNull();
  });
});
