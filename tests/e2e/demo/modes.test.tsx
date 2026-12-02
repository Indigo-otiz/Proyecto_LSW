import React from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { AppProvider } from '../../../projects/frontend/options-ui/src/context/AppContext';
import { OpportunityScreenerMode1 } from '../../../projects/frontend/options-ui/src/features/screener/OpportunityScreenerMode1';
import { AssetDetailMode2 } from '../../../projects/frontend/options-ui/src/features/screener/AssetDetailMode2';
import { StrategyRecommenderMode3 } from '../../../projects/frontend/options-ui/src/features/screener/StrategyRecommenderMode3';
import { LocalCoreEvaluationProvider, type CoreEvaluationRequest, type ICoreEvaluationProvider } from '../../../projects/frontend/options-ui/src/features/confluence/coreProvider';
import { WATCHLIST_STORAGE_KEY } from '../../../projects/frontend/options-ui/src/features/screener/watchlistStore';
import { CORE_LABELS } from '../../../projects/frontend/options-ui/src/features/confluence/confluenceTypes';
import { DEMO, CORE_IDS, ASOF, bundleFixture, uiSelections } from './fixtures';

vi.mock('lightweight-charts', async () => (await import('../../../projects/frontend/options-ui/src/features/__tests__/mockLightweightCharts')).lightweightChartsMock);

// React real + evaluadores reales; gráfico y datos externos SIMULADOS. No es un navegador ni un broker real.
beforeEach(() => {
  localStorage.clear();
  localStorage.setItem(WATCHLIST_STORAGE_KEY, JSON.stringify([{ name: 'SYNTHETIC_DEMO', symbols: ['AAPL'] }]));
  vi.stubGlobal('fetch', vi.fn(async () => new Response(JSON.stringify({ status: 'error', error: { message: 'SYNTHETIC_PROVIDER_UNAVAILABLE' } }), { status: 503 })));
});
afterEach(() => { cleanup(); vi.unstubAllGlobals(); vi.restoreAllMocks(); });

function mount(mode: number, enabled: typeof CORE_IDS[number][], reject = false) {
  const calls: CoreEvaluationRequest[] = [];
  const real = new LocalCoreEvaluationProvider();
  const provider: ICoreEvaluationProvider = { id: 'REAL_CORES_SYNTHETIC_MARKET', evaluate: async req => { calls.push(req); return real.evaluate(req); } };
  const loadMarket = async () => { if (reject) throw new Error('SYNTHETIC_MARKET_ERROR'); return bundleFixture('AAPL'); };
  const common = { provider, loadMarket, now: () => ASOF, asOf: ASOF };
  render(<AppProvider>{mode === 1 ? <OpportunityScreenerMode1 {...common} /> : mode === 2
    ? <AssetDetailMode2 {...common} initialSymbol="AAPL" autoLoad={false} initialEnabled={CORE_IDS} />
    : <StrategyRecommenderMode3 {...common} initialEnabled={CORE_IDS} />}</AppProvider>);
  if (mode === 1) {
    fireEvent.change(screen.getByLabelText('Universo'), { target: { value: 'SYNTHETIC_DEMO' } });
    // Rev. 5: Estrategia propia (opcional) se incluye con su casilla, como los demás cores, sin activación previa.
    for (const id of CORE_IDS) {
      const checkbox = within(screen.getByTestId(`core-${id}`)).getByRole('checkbox') as HTMLInputElement;
      if (checkbox.checked !== enabled.includes(id)) fireEvent.click(checkbox);
    }
    fireEvent.change(screen.getByLabelText('Confluencia mínima'), { target: { value: '0' } });
  } else {
    if (mode === 3) fireEvent.click(screen.getByText('Configurar cores participantes…'));
    for (const id of CORE_IDS) {
      const checkbox = screen.getByLabelText(`Activar ${CORE_LABELS[id]}`) as HTMLInputElement;
      if (checkbox.checked !== enabled.includes(id)) fireEvent.click(checkbox);
    }
  }
  return calls;
}
const start = (mode: number) => fireEvent.click(mode === 1 ? screen.getByRole('button', { name: 'Iniciar escaneo' })
  : mode === 2 ? screen.getByText('Evaluar') : screen.getByText(/Evaluar cores analíticos/i));

describe.each([1, 2, 3])('[SINTETICO] modo %i, controles reales y resultados no forzados', mode => {
  it.each(uiSelections)('$label se solicita desde la interfaz y los demás quedan fuera', async ({ enabled }) => {
    const calls = mount(mode, enabled);
    start(mode);
    await waitFor(() => {
      if (mode === 1) expect(screen.getByTestId('scan-status').textContent).toContain('COMPLETE');
      else if (mode === 2) expect(screen.getByText('Re-evaluar')).toBeDefined();
      else expect(screen.getByTestId('analysis-context')).toBeDefined();
    });
    const requested = new Set(calls.flatMap(c => c.only ?? CORE_IDS));
    expect(CORE_IDS.filter(id => requested.has(id))).toEqual(enabled);
    expect(calls.every(c => (c.only ?? CORE_IDS).every(id => enabled.includes(id)))).toBe(true);
  });
  it('cero seleccionados se muestra explícitamente, sin ejecutar cores', async () => {
    const calls = mount(mode, []);
    expect(screen.getByTestId('zero-cores-notice')).toBeDefined();
    start(mode);
    if (mode === 1) await waitFor(() => expect(screen.getByTestId('scan-status').textContent).toContain('COMPLETE'));
    if (mode === 2) await waitFor(() => expect(screen.getByText('Re-evaluar')).toBeDefined());
    if (mode === 3) await waitFor(() => expect(screen.getByTestId('analysis-confluence').textContent).toContain('NO EVALUABLE'));
    expect(calls.every(c => c.only?.length === 0)).toBe(true);
  });
});

it('[SINTETICO] Modo 2 informa error de carga sin presentar una evaluación exitosa', async () => {
  const calls = mount(2, ['INDICADORES'], true); start(2);
  await waitFor(() => expect(screen.getByText(/SYNTHETIC_MARKET_ERROR/)).toBeDefined());
  expect(calls).toEqual([]);
  expect(screen.queryByTestId('confluence-pct')).toBeNull();
});
it('[SINTETICO] Modo 3 identifica explícitamente simulación educativa', () => {
  mount(3, ['INDICADORES']);
  fireEvent.click(screen.getByRole('tab', { name: 'Simulación educativa' }));
  expect(screen.getByRole('tab', { name: 'Simulación educativa' }).getAttribute('aria-selected')).toBe('true');
  expect(DEMO.synthetic).toBe(true);
});
