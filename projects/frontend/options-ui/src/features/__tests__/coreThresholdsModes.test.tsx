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
  it('los siete cores con umbrales soportados ofrecen «Configurar»; IA no', () => {
    mount(<CoreThresholdsProvider><OpportunityScreenerMode1 provider={new LocalCoreEvaluationProvider()} now={now}
      loadMarket={async (s) => bundle(s, 90)} /></CoreThresholdsProvider>);
    for (const id of ALL) {
      const expected = ['ESTRATEGIA_PROPIA', 'TECNICO', 'INDICADORES', 'FUNDAMENTAL', 'INSTITUCIONAL', 'NOTICIAS', 'MONTE_CARLO'].includes(id);
      expect(within(screen.getByTestId(`core-${id}`)).queryByRole('button', { name: /Configurar umbrales/ }) !== null, id).toBe(expected);
    }
  });
});

describe('«Configurar» de los cores nuevos en los tres modos', () => {
  const configure = (coreId: string, key: string, value: string) => {
    fireEvent.click(screen.getByTestId(`configure-${coreId}`));
    const dialog = screen.getByRole('dialog');
    fireEvent.change(within(within(dialog).getByTestId(`threshold-field-${key}`)).getByRole('spinbutton'), { target: { value } });
    fireEvent.click(within(dialog).getByRole('button', { name: 'Guardar' }));
  };
  const expectButtons = (inside?: HTMLElement) => {
    for (const id of ALL) {
      const has = (inside ? within(inside).queryByTestId(`configure-${id}`) : screen.queryByTestId(`configure-${id}`)) !== null;
      expect(has, id).toBe(id !== 'IA');
    }
  };

  it('Modo 2: siete cores con «Configurar» en la confluencia; Monte Carlo configurado llega al evaluador', async () => {
    const real = new LocalCoreEvaluationProvider();
    const requests: CoreEvaluationRequest[] = [];
    const provider = { id: real.id, evaluate: vi.fn(async (r: CoreEvaluationRequest) => { requests.push(r); return real.evaluate(r); }) };
    mount(<CoreThresholdsProvider><AssetDetailMode2 initialSymbol="AAPL" provider={provider} loadMarket={async (s) => bundle(s, 90)} now={now}
      autoLoad={false} /></CoreThresholdsProvider>);
    expectButtons(screen.getByTestId('confluence-panel'));
    configure('MONTE_CARLO', 'minPoP', '0.85');
    fireEvent.click(screen.getByRole('button', { name: 'Evaluar' }));
    await waitFor(() => expect(provider.evaluate).toHaveBeenCalled());
    expect(requests.at(-1)!.coreConfig).toEqual({ MONTE_CARLO: { minPoP: 0.85 } });
  }, 60000);

  it('Modo 3: siete cores con «Configurar» en su lista; Noticias configurada llega al evaluador', async () => {
    const opp = await (async () => {
      const out = await runStagedScan(['AAPL'], 'CASH_SECURED_PUT', { ...DEFAULT_FILTERS, minConfluencePct: 0 },
        { loadMarket: async (s: string) => bundle(s, 90), provider: new LocalCoreEvaluationProvider(), selection: { enabled: ['INDICADORES'], weights: {} }, maxFinalists: 5, now, asOf: ASOF } as never,
        () => undefined);
      return out.opportunities[0]!;
    })();
    const real = new LocalCoreEvaluationProvider();
    const requests: CoreEvaluationRequest[] = [];
    const provider = { id: real.id, evaluate: vi.fn(async (r: CoreEvaluationRequest) => { requests.push(r); return real.evaluate(r); }) };
    mount(<CoreThresholdsProvider><StrategyRecommenderMode3 analysisContext={{ opportunity: opp, selection: { enabled: ['INDICADORES'], weights: {} } }}
      provider={provider} loadMarket={async (s) => bundle(s, 90)} now={now} accountsOverride={[]} /></CoreThresholdsProvider>);
    fireEvent.click(screen.getByText('Configurar cores participantes…'));
    expectButtons();
    configure('NOTICIAS', 'lookbackHours', '24');
    fireEvent.click(screen.getByRole('button', { name: /Evaluar cores analíticos/ }));
    await waitFor(() => expect(provider.evaluate).toHaveBeenCalled());
    expect(requests.at(-1)!.coreConfig).toEqual({ NOTICIAS: { lookbackHours: 24 } });
  }, 60000);

  it('Modo 1: la configuración de un core nuevo viaja con el escaneo y a la etapa Monte Carlo', async () => {
    const real = new LocalCoreEvaluationProvider();
    const requests: CoreEvaluationRequest[] = [];
    const provider = { id: real.id, evaluate: vi.fn(async (r: CoreEvaluationRequest) => { requests.push(r); return real.evaluate(r); }) };
    mount(<CoreThresholdsProvider><OpportunityScreenerMode1 provider={provider} now={now} loadMarket={async (s) => bundle(s, 90)} /></CoreThresholdsProvider>);
    fireEvent.click(screen.getByText(/Análisis que participan/));
    expectButtons(screen.getByTestId('core-selector'));
    configure('TECNICO', 'pivotLeft', '2');
    fireEvent.click(screen.getByRole('button', { name: /Iniciar escaneo/ }));
    await waitFor(() => expect(provider.evaluate).toHaveBeenCalled(), { timeout: 30000 });
    expect(requests.every((r) => JSON.stringify(r.coreConfig) === JSON.stringify({ TECNICO: { pivotLeft: 2 } }))).toBe(true);
  }, 90000);
});

describe('Estrategia propia: DTE y Delta configurados llegan al evaluador desde los tres modos', () => {
  const BANDS = { dteMin: 35, dteMax: 50, deltaMin: 0.25, deltaMax: 0.3 };
  const configureBands = () => {
    fireEvent.click(screen.getByTestId('configure-ESTRATEGIA_PROPIA'));
    const dialog = screen.getByRole('dialog');
    for (const [key, value] of Object.entries(BANDS)) {
      fireEvent.change(within(within(dialog).getByTestId(`threshold-field-${key}`)).getByRole('spinbutton'), { target: { value: String(value) } });
    }
    fireEvent.click(within(dialog).getByRole('button', { name: 'Guardar' }));
  };
  const spyProvider = () => {
    const real = new LocalCoreEvaluationProvider();
    const requests: CoreEvaluationRequest[] = [];
    return { requests, provider: { id: real.id, evaluate: vi.fn(async (r: CoreEvaluationRequest) => { requests.push(r); return real.evaluate(r); }) } };
  };

  it('Modo 2', async () => {
    const { provider, requests } = spyProvider();
    mount(<CoreThresholdsProvider><AssetDetailMode2 initialSymbol="AAPL" provider={provider} loadMarket={async (s: string) => bundle(s, 90)} now={now} autoLoad={false} /></CoreThresholdsProvider>);
    configureBands();
    fireEvent.click(screen.getByRole('button', { name: 'Evaluar' }));
    await waitFor(() => expect(provider.evaluate).toHaveBeenCalled());
    expect(requests.at(-1)!.coreConfig).toEqual({ ESTRATEGIA_PROPIA: BANDS });
  }, 60000);

  it('Modo 3', async () => {
    const out = await runStagedScan(['AAPL'], 'CASH_SECURED_PUT', { ...DEFAULT_FILTERS, minConfluencePct: 0 },
      { loadMarket: async (s: string) => bundle(s, 90), provider: new LocalCoreEvaluationProvider(), selection: { enabled: ['INDICADORES'], weights: {} }, maxFinalists: 5, now, asOf: ASOF } as never, () => undefined);
    const { provider, requests } = spyProvider();
    mount(<CoreThresholdsProvider><StrategyRecommenderMode3 analysisContext={{ opportunity: out.opportunities[0]!, selection: { enabled: ['ESTRATEGIA_PROPIA'], weights: {} } }}
      provider={provider} loadMarket={async (s: string) => bundle(s, 90)} now={now} accountsOverride={[]} /></CoreThresholdsProvider>);
    fireEvent.click(screen.getByText('Configurar cores participantes…'));
    configureBands();
    fireEvent.click(screen.getByRole('button', { name: /Evaluar cores analíticos/ }));
    await waitFor(() => expect(provider.evaluate).toHaveBeenCalled());
    expect(requests.at(-1)!.coreConfig).toEqual({ ESTRATEGIA_PROPIA: BANDS });
  }, 60000);

  it('Modo 1: el escaneo usa la banda configurada al iniciarlo', async () => {
    const { provider, requests } = spyProvider();
    mount(<CoreThresholdsProvider><OpportunityScreenerMode1 provider={provider} now={now} loadMarket={async (s: string) => bundle(s, 90)} /></CoreThresholdsProvider>);
    fireEvent.click(screen.getByText(/Análisis que participan/));
    configureBands();
    fireEvent.click(screen.getByRole('button', { name: /Iniciar escaneo/ }));
    await waitFor(() => expect(provider.evaluate).toHaveBeenCalled(), { timeout: 30000 });
    expect(requests.every((r) => JSON.stringify(r.coreConfig) === JSON.stringify({ ESTRATEGIA_PROPIA: BANDS }))).toBe(true);
  }, 90000);
});
