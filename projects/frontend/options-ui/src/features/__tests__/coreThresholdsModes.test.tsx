/** Grupo 5 de `v2-umbrales-editables-cores`: configuración en los modos ([UMB-ED-06-A], [UMB-ED-07-A]). */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act, cleanup, fireEvent, screen, waitFor, within } from '@testing-library/react';

vi.mock('lightweight-charts', async () => (await import('./mockLightweightCharts')).lightweightChartsMock);

import type { CoreId } from '@sixseven/contracts';
import { defaultApiClient } from '../../services/api';
import { CORE_LABELS } from '../confluence/confluenceTypes';
import { CoreThresholdsProvider } from '../confluence/CoreThresholdsContext';
import { LocalCoreEvaluationProvider, type CoreEvaluationRequest } from '../confluence/coreProvider';
import { AssetDetailMode2 } from '../screener/AssetDetailMode2';
import { OpportunityScreenerMode1 } from '../screener/OpportunityScreenerMode1';
import { StrategyRecommenderMode3 } from '../screener/StrategyRecommenderMode3';
import { runStagedScan } from '../screener/scanEngine';
import { DEFAULT_FILTERS } from '../screener/screenerTypes';
import { ALL, ASOF, accountFor, bundle, feedsFor, mount, now } from './matrizFixtures';

beforeEach(() => {
  localStorage.clear();
  vi.stubGlobal('fetch', vi.fn(async () => new Response('{}', { status: 503 })));
  vi.spyOn(defaultApiClient, 'getCoreFeeds').mockImplementation(async (symbol: string, _e?: string, _s?: number, contract?: string) => feedsFor(symbol, contract));
});
afterEach(() => { cleanup(); vi.restoreAllMocks(); vi.unstubAllGlobals(); });

/** Proveedor real con una puerta: la primera evaluación espera hasta `release()`. */
function gatedProvider() {
  const real = new LocalCoreEvaluationProvider();
  const requests: CoreEvaluationRequest[] = [];
  let release!: () => void;
  const gate = new Promise<void>((resolve) => { release = resolve; });
  let first = true;
  const evaluate = vi.fn(async (r: CoreEvaluationRequest) => {
    requests.push(r);
    if (first) { first = false; await gate; }
    return real.evaluate(r);
  });
  return { provider: { id: real.id, evaluate }, requests, release };
}

function configureIndicators(rsiLower: string) {
  fireEvent.click(screen.getByTestId('configure-INDICADORES'));
  const dialog = screen.getByRole('dialog');
  fireEvent.change(within(within(dialog).getByTestId('threshold-field-rsiLower')).getByRole('spinbutton'), { target: { value: rsiLower } });
  fireEvent.click(within(dialog).getByRole('button', { name: 'Guardar' }));
}

describe('UMB-ED-06-A Modo 1: una configuración por escaneo', () => {
  it('un cambio a mitad no altera el escaneo en curso y se aplica al siguiente, incluida la etapa Monte Carlo', async () => {
    const { provider, requests, release } = gatedProvider();
    mount(<CoreThresholdsProvider><OpportunityScreenerMode1 provider={provider} now={now}
      loadMarket={async (s) => bundle(s, s === 'AAA' ? 90 : 110)} accountBySymbol={(s: string) => accountFor(s, 'CASH_SECURED_PUT')} /></CoreThresholdsProvider>);
    fireEvent.change(screen.getByLabelText('Nombre de watchlist'), { target: { value: 'W' } });
    fireEvent.change(screen.getByLabelText('Símbolos de watchlist'), { target: { value: 'AAA BBB' } });
    fireEvent.click(screen.getByText('Guardar watchlist'));
    fireEvent.change(screen.getByLabelText('Confluencia mínima'), { target: { value: '0' } });
    for (const id of ALL) { const box = screen.getByLabelText(`Incluir ${CORE_LABELS[id]}`) as HTMLInputElement; if (box.checked !== (['INDICADORES', 'MONTE_CARLO'] as CoreId[]).includes(id)) fireEvent.click(box); }

    fireEvent.click(screen.getByText('Iniciar escaneo'));
    await waitFor(() => expect(requests.length).toBeGreaterThan(0));
    configureIndicators('30');
    await act(async () => { release(); });
    await waitFor(() => expect(screen.getByTestId('scan-status').textContent).toContain('COMPLETE'), { timeout: 60000 });
    expect(requests.length).toBeGreaterThan(1);
    expect(requests.some((r) => r.only?.includes('MONTE_CARLO'))).toBe(true);
    for (const r of requests) expect(r.coreConfig).toBeUndefined();
    expect(screen.getByTestId('thresholds-changed')).toBeDefined();

    const before = requests.length;
    fireEvent.click(screen.getByText('Iniciar escaneo'));
    await waitFor(() => expect(screen.getByTestId('scan-status').textContent).toContain('COMPLETE'), { timeout: 60000 });
    await waitFor(() => expect(screen.queryByTestId('thresholds-changed')).toBeNull());
    const second = requests.slice(before);
    expect(second.some((r) => r.only?.includes('MONTE_CARLO'))).toBe(true);
    for (const r of second) expect(r.coreConfig).toEqual({ INDICADORES: { rsiLower: 30 } });
  }, 90000);

  it('el motor de escaneo pasa la configuración a todas las llamadas y la guarda en la oportunidad', async () => {
    const real = new LocalCoreEvaluationProvider();
    const seen: CoreEvaluationRequest[] = [];
    const outcome = await runStagedScan(['AAA'], 'CASH_SECURED_PUT', { ...DEFAULT_FILTERS, minAnnualizedPct: 0, minConfluencePct: 0 }, {
      loadMarket: async (s) => bundle(s, 90), provider: { id: real.id, evaluate: async (r) => { seen.push(r); return real.evaluate(r); } },
      selection: { enabled: ['INDICADORES', 'MONTE_CARLO'], weights: {} }, coreConfig: { INDICADORES: { rsiLower: 30 } },
      asOf: ASOF, now, yieldToUi: async () => {},
    }, () => {});
    expect(seen.length).toBeGreaterThan(1);
    for (const r of seen) expect(r.coreConfig).toEqual({ INDICADORES: { rsiLower: 30 } });
    expect(outcome.opportunities[0]!.coreConfig).toEqual({ INDICADORES: { rsiLower: 30 } });
  }, 30000);
});

describe('UMB-ED-07-A resultados heredados del escaneo', () => {
  async function inherited() {
    const outcome = await runStagedScan(['AAA'], 'CASH_SECURED_PUT', { ...DEFAULT_FILTERS, minAnnualizedPct: 0, minConfluencePct: 0 }, {
      loadMarket: async (s) => bundle(s, 90), provider: new LocalCoreEvaluationProvider(),
      selection: { enabled: ['INDICADORES'], weights: {} }, asOf: ASOF, now, yieldToUi: async () => {},
    }, () => {});
    return outcome.opportunities[0]!;
  }

  it('Modo 2: avisa que la configuración es distinta de la del escaneo y re-evalúa con la guardada', async () => {
    const opp = await inherited();
    const real = new LocalCoreEvaluationProvider();
    const requests: CoreEvaluationRequest[] = [];
    const provider = { id: real.id, evaluate: vi.fn(async (r: CoreEvaluationRequest) => { requests.push(r); return real.evaluate(r); }) };
    mount(<CoreThresholdsProvider><AssetDetailMode2 initialOpportunity={opp} initialEnabled={['INDICADORES']} provider={provider}
      loadMarket={async (s) => bundle(s, 90)} now={now} /></CoreThresholdsProvider>);
    await waitFor(() => expect(screen.getByTestId('core-grid')).toBeDefined());
    expect(screen.queryByTestId('thresholds-changed')).toBeNull();
    configureIndicators('30');
    expect(screen.getByTestId('thresholds-changed').textContent).toContain('distinta de la del escaneo');
    expect(provider.evaluate).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole('button', { name: 'Evaluar' }));
    await waitFor(() => expect(provider.evaluate).toHaveBeenCalledTimes(1));
    expect(requests[0]!.coreConfig).toEqual({ INDICADORES: { rsiLower: 30 } });
    await waitFor(() => expect(screen.queryByTestId('thresholds-changed')).toBeNull());
    await waitFor(() => expect(screen.getByTestId('user-modified-INDICADORES')).toBeDefined());
  }, 60000);

  it('Modo 3: avisa ante resultados heredados con otra configuración', async () => {
    const opp = await inherited();
    mount(<CoreThresholdsProvider><StrategyRecommenderMode3 analysisContext={{ opportunity: opp, selection: { enabled: ['INDICADORES'], weights: {} } }}
      provider={new LocalCoreEvaluationProvider()} loadMarket={async (s) => bundle(s, 90)} now={now} accountsOverride={[]} /></CoreThresholdsProvider>);
    expect(screen.queryByTestId('thresholds-changed')).toBeNull();
    fireEvent.click(screen.getByText('Configurar cores participantes…'));
    configureIndicators('30');
    expect(screen.getByTestId('thresholds-changed').textContent).toContain('distinta de la del escaneo');
  }, 60000);

  it('Modo 3: la re-evaluación usa la configuración guardada', async () => {
    const opp = await inherited();
    const real = new LocalCoreEvaluationProvider();
    const requests: CoreEvaluationRequest[] = [];
    const provider = { id: real.id, evaluate: vi.fn(async (r: CoreEvaluationRequest) => { requests.push(r); return real.evaluate(r); }) };
    mount(<CoreThresholdsProvider><StrategyRecommenderMode3 analysisContext={{ opportunity: opp, selection: { enabled: ['INDICADORES'], weights: {} } }}
      provider={provider} loadMarket={async (s) => bundle(s, 90)} now={now} accountsOverride={[]} /></CoreThresholdsProvider>);
    fireEvent.click(screen.getByText('Configurar cores participantes…'));
    configureIndicators('30');
    fireEvent.click(screen.getByRole('button', { name: /Evaluar cores analíticos/ }));
    await waitFor(() => expect(provider.evaluate).toHaveBeenCalled());
    expect(requests.at(-1)!.coreConfig).toEqual({ INDICADORES: { rsiLower: 30 } });
    await waitFor(() => expect(screen.queryByTestId('thresholds-changed')).toBeNull());
  }, 60000);
});

describe('UMB-ED-01-B Modo 1: lista propia de cores', () => {
  it('solo FUNDAMENTAL, INSTITUCIONAL e INDICADORES ofrecen «Configurar»', () => {
    mount(<CoreThresholdsProvider><OpportunityScreenerMode1 provider={new LocalCoreEvaluationProvider()} now={now}
      loadMarket={async (s) => bundle(s, 90)} /></CoreThresholdsProvider>);
    for (const id of ALL) {
      const expected = ['FUNDAMENTAL', 'INSTITUCIONAL', 'INDICADORES'].includes(id);
      expect(within(screen.getByTestId(`core-${id}`)).queryByRole('button', { name: /Configurar umbrales/ }) !== null, id).toBe(expected);
    }
  });
});
