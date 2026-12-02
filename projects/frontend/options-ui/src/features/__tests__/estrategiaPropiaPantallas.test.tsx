// v2-integridad-estrategia-propia-cartera · rev. 9 — la decisión de la persona sobre Estrategia propia en Modo 1 se conserva
// al pasar por otra pantalla y volver. Componentes reales sobre `fetch` doble; sin red, cuentas ni órdenes.
import React from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { fireEvent, render, screen } from '@testing-library/react';

vi.mock('lightweight-charts', async () => (await import('./mockLightweightCharts')).lightweightChartsMock);

import { AppProvider } from '../../context/AppContext';
import { AnalysisView } from '../../screens/AnalysisView';

beforeEach(() => { vi.stubGlobal('fetch', vi.fn(async () => new Response(JSON.stringify({ status: 'error' }), { status: 503 }))); });
afterEach(() => { vi.unstubAllGlobals(); });

const box = () => screen.getByLabelText('Incluir Estrategia propia') as HTMLInputElement;
const tab = async (name: RegExp, testId: string) => { fireEvent.click(screen.getByRole('tab', { name })); await screen.findByTestId(testId, {}, { timeout: 15000 }); };

describe('Modo 1 ↔ otra pantalla: Estrategia propia', { timeout: 60000 }, () => {
  it('inicia seleccionada; desmarcada a mano se conserva al ir a Modo 2 y volver; marcada de nuevo también', async () => {
    render(<AppProvider><AnalysisView onNavigateToOrders={vi.fn()} initialMode="mode1" /></AppProvider>);
    await screen.findByTestId('mode1', {}, { timeout: 15000 });
    expect(box().checked).toBe(true);
    fireEvent.click(box());
    expect(box().checked).toBe(false);
    await tab(/Modo 2/, 'mode2');
    expect((screen.getByLabelText('Activar Estrategia propia') as HTMLInputElement).checked).toBe(false); // Modo 2 respeta la decisión
    await tab(/Modo 1/, 'mode1');
    expect(box().checked).toBe(false);
    fireEvent.click(box());
    await tab(/Modo 2/, 'mode2');
    await tab(/Modo 1/, 'mode1');
    expect(box().checked).toBe(true);
  });
});
