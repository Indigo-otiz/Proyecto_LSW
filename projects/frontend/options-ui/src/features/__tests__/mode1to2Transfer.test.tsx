// Continuidad Modo 1 → Modo 2 a través de AnalysisView (navegación real). Modo 1 se sustituye por un doble que pulsa
// «Analizar» con oportunidades producidas por el motor de escaneo real sobre datos SINTÉTICOS; Modo 2 es el real.
import React from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { fireEvent, render, screen, waitFor } from '@testing-library/react';

vi.mock('lightweight-charts', async () => (await import('./mockLightweightCharts')).lightweightChartsMock);

const h = vi.hoisted(() => ({ opportunities: {} as Record<string, unknown> }));
vi.mock('../screener/OpportunityScreenerMode1', () => ({
  OpportunityScreenerMode1: ({ onSelectOpportunity }: { onSelectOpportunity: (...a: unknown[]) => void }) => {
    const selection = { enabled: ['ESTRATEGIA_PROPIA', 'TECNICO', 'INDICADORES', 'FUNDAMENTAL', 'INSTITUCIONAL', 'NOTICIAS', 'MONTE_CARLO'], weights: { TECNICO: 2 } };
    // Rev. 5: Modo 1 no registra aceptaciones CSP; solo entrega la selección (sin declaración).
    const declaration = undefined;
    return (
      <div data-testid="mode1">
        <button type="button" onClick={() => onSelectOpportunity(h.opportunities.AAPL, selection, declaration)}>Analizar AAPL</button>
        <button type="button" onClick={() => onSelectOpportunity(h.opportunities.MSFT, selection, declaration)}>Analizar MSFT</button>
      </div>
    );
  },
}));

import { AppProvider } from '../../context/AppContext';
import { AnalysisView } from '../../screens/AnalysisView';
import { runStagedScan } from '../screener/scanEngine';
import { LocalCoreEvaluationProvider } from '../confluence/coreProvider';
import { DEFAULT_FILTERS } from '../screener/screenerTypes';
import { bundleFixture } from './helpers';

beforeEach(async () => {
  vi.useFakeTimers({ toFake: ['Date'] }); vi.setSystemTime(new Date('2026-11-10T21:00:00.000Z'));
  vi.stubGlobal('fetch', vi.fn(async () => new Response(JSON.stringify({ status: 'error' }), { status: 503 })));
  for (const sym of ['AAPL', 'MSFT']) {
    const out = await runStagedScan([sym], 'CASH_SECURED_PUT', { ...DEFAULT_FILTERS, minAnnualizedPct: 0 },
      { loadMarket: async (s) => bundleFixture(s), provider: new LocalCoreEvaluationProvider(), yieldToUi: async () => {} }, () => {});
    h.opportunities[sym] = out.opportunities[0];
  }
});
afterEach(() => { vi.useRealTimers(); vi.unstubAllGlobals(); });

const ownBox = () => screen.getByLabelText('Activar Estrategia propia') as HTMLInputElement;
const goMode1 = async () => { fireEvent.click(screen.getByRole('tab', { name: /Modo 1/ })); await screen.findByTestId('mode1', {}, { timeout: 15000 }); };

describe('Analizar desde Modo 1 conserva la selección de cores, sin activación (rev. 5)', { timeout: 60000 }, () => {
  it('AAPL y MSFT → Estrategia propia incluida desde Modo 1 para el activo analizado; entrada directa → también seleccionada (rev. 9)', async () => {
    render(<AppProvider><AnalysisView onNavigateToOrders={vi.fn()} initialMode="mode2" /></AppProvider>);
    await screen.findByTestId('mode2', {}, { timeout: 15000 });
    expect(ownBox().checked).toBe(true); // entrada directa: seleccionada por defecto (rev. 9)

    await goMode1();
    fireEvent.click(screen.getByText('Analizar AAPL'));
    await screen.findByTestId('mode2', {}, { timeout: 15000 });
    await waitFor(() => expect(ownBox().checked).toBe(true));
    expect(screen.queryByLabelText('Símbolo de la declaración manual')).toBeNull();
    expect(screen.queryByRole('button', { name: /Activar Estrategia propia para/ })).toBeNull();
    expect(screen.getByTestId('mode2-own-strategy-from-mode1').textContent).toBe('Incluida desde Modo 1 para AAPL.');
    expect(screen.getByTestId('own-ep10-pending').textContent).toContain('es una condición de la orden');
    expect((screen.getByLabelText('Peso Soportes y resistencias') as HTMLInputElement).value).toBe('2');

    await goMode1();
    fireEvent.click(screen.getByText('Analizar MSFT'));
    await screen.findByTestId('mode2', {}, { timeout: 15000 });
    await waitFor(() => expect(screen.getByLabelText('Ticker')).toHaveProperty('value', 'MSFT'));
    await waitFor(() => expect(ownBox().checked).toBe(true)); // sin alcance de símbolos: vale para el activo analizado
    expect(screen.getByTestId('own-auto-scope').textContent).toContain('Evalúa MSFT con el contrato seleccionado');
  });

  it('[M2UX-07] rev. 7: al volver de Modo 1 a un CC en Modo 2 no hay tendencia declarada que conservar ni almacenamiento', async () => {
    const setItem = vi.spyOn(Storage.prototype, 'setItem');
    render(<AppProvider><AnalysisView onNavigateToOrders={vi.fn()} initialMode="mode2" /></AppProvider>);
    await screen.findByTestId('mode2', {}, { timeout: 15000 });
    fireEvent.change(screen.getByLabelText('Estrategia'), { target: { value: 'COVERED_CALL' } });
    expect(screen.queryByLabelText('Tendencia CC manual')).toBeNull();
    await goMode1();
    fireEvent.click(screen.getByRole('tab', { name: /Modo 2/ }));
    await screen.findByTestId('mode2', {}, { timeout: 15000 });
    if ((screen.getByLabelText('Estrategia') as HTMLSelectElement).value !== 'COVERED_CALL') {
      fireEvent.change(screen.getByLabelText('Estrategia'), { target: { value: 'COVERED_CALL' } });
    }
    expect(screen.queryByLabelText('Tendencia CC manual')).toBeNull();
    expect(screen.queryByTestId('trend-choice')).toBeNull();
    expect(setItem.mock.calls.some(([k, v]) => /acceptedAt|USER_INPUT|willingToOwn|ccTrend/.test(String(k) + String(v)))).toBe(false);
  });
});

describe('Estrategia propia: la decisión de la persona se conserva al cambiar de pantalla (rev. 9)', { timeout: 60000 }, () => {
  const goMode2 = async () => { fireEvent.click(screen.getByRole('tab', { name: /Modo 2/ })); await screen.findByTestId('mode2', {}, { timeout: 15000 }); };
  it('Modo 2 (desmarcada a mano) → Modo 1 → Modo 2: sigue desmarcada; al marcarla de nuevo también se conserva', async () => {
    render(<AppProvider><AnalysisView onNavigateToOrders={vi.fn()} initialMode="mode2" /></AppProvider>);
    await screen.findByTestId('mode2', {}, { timeout: 15000 });
    expect(ownBox().checked).toBe(true);
    fireEvent.click(ownBox());
    expect(ownBox().checked).toBe(false);
    await goMode1();
    await goMode2();
    expect(ownBox().checked).toBe(false);
    fireEvent.click(ownBox());
    await goMode1();
    await goMode2();
    expect(ownBox().checked).toBe(true);
  });
});
