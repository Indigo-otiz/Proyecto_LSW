import React from 'react';
import type { CoreResultDTO } from '@sixseven/contracts';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';

vi.mock('lightweight-charts', async () => (await import('./mockLightweightCharts')).lightweightChartsMock);

import { AppProvider } from '../../context/AppContext';
import { defaultApiClient } from '../../services/api';
import { CORE_IDS, CORE_LABELS } from '../confluence/confluenceTypes';
import { LocalCoreEvaluationProvider, type AccountEvidence, type CoreEvaluationRequest } from '../confluence/coreProvider';
import { AssetDetailMode2 } from '../screener/AssetDetailMode2';
import { OpportunityScreenerMode1 } from '../screener/OpportunityScreenerMode1';
import { runStagedScan } from '../screener/scanEngine';
import { DEFAULT_FILTERS, type MarketBundle } from '../screener/screenerTypes';
import { ASOF, bundleFixture } from './helpers';

// Todos los datos/cuentas/relojes son sintéticos; no se consulta broker, proveedor o backend real.
const now = () => ASOF;
const mount = (ui: React.ReactElement) => render(<AppProvider>{ui}</AppProvider>);
const datedBundle = (symbol: string) => {
  const bundle = bundleFixture(symbol);
  return { ...bundle, chain: bundle.chain.map((row) => ({ ...row, quoteObservedAt: '2026-11-10T20:59:00.000Z' })) };
};
const account = (symbol = 'AAPL', snapshotId = 'SYNTHETIC_ACCOUNT_1'): AccountEvidence => ({
  snapshotId, accountId: 'TEST_ACCOUNT', symbol, currency: 'USD', origin: 'EDUCATIONAL_SIMULATION',
  educationalAccepted: true, cashBasis: 'USER_INPUT',
  availableCash: { value: 999999, source: 'TEST_USER_INPUT', observedAt: '2026-11-10T20:59:00.000Z' },
  willingToOwn: { value: true, source: 'TEST_USER_INPUT', observedAt: '2026-11-10T20:59:00.000Z' },
  averageCostPerShare: { value: null, source: 'TEST_USER_INPUT', observedAt: '2026-11-10T20:59:00.000Z' },
});
const providerSpy = () => {
  const real = new LocalCoreEvaluationProvider();
  const evaluate = vi.fn((request: CoreEvaluationRequest) => real.evaluate(request));
  return { id: real.id, evaluate };
};

beforeEach(() => {
  localStorage.clear();
  vi.stubGlobal('fetch', vi.fn(async () => new Response('{}', { status: 503 })));
  vi.spyOn(defaultApiClient, 'getCoreFeeds').mockResolvedValue(null);
});
afterEach(() => { cleanup(); vi.restoreAllMocks(); vi.unstubAllGlobals(); });

describe('D1-b modos: consumidor real, selección y contexto vigente', () => {
  it('D1-08-B: solo técnico; añadir estrategia la evalúa con only vigente sin recargar mercado', async () => {
    const provider = providerSpy();
    const loadMarket = vi.fn(async (symbol: string) => datedBundle(symbol));
    mount(<AssetDetailMode2 initialSymbol="AAPL" initialEnabled={['TECNICO']} loadMarket={loadMarket} provider={provider} now={now} />);
    await waitFor(() => expect(provider.evaluate).toHaveBeenCalledTimes(1));
    await waitFor(() => expect(screen.getByTestId('core-grid')).toBeDefined());
    expect(provider.evaluate.mock.calls[0]![0].only).toEqual(['TECNICO']);
    expect(within(screen.getByTestId('card-ESTRATEGIA_PROPIA')).getByText('Desactivado')).toBeDefined();
    expect(defaultApiClient.getCoreFeeds).not.toHaveBeenCalled();
    // Estrategia propia es opcional en Modo 2 (rev. 5): marcarla la incluye directamente, sin activación previa.
    fireEvent.click(screen.getByLabelText('Activar Estrategia propia'));
    await waitFor(() => expect(provider.evaluate).toHaveBeenCalledTimes(2));
    const request = provider.evaluate.mock.calls[1]![0];
    expect(request.only).toEqual(['ESTRATEGIA_PROPIA', 'TECNICO']);
    expect(request.asOf).toBe(ASOF);
    expect(loadMarket).toHaveBeenCalledTimes(1);
    await waitFor(() => expect(within(screen.getByTestId('card-ESTRATEGIA_PROPIA')).getByText('UNAVAILABLE')).toBeDefined());
    const results = await provider.evaluate.mock.results[1]!.value;
    expect(results.map((r: CoreResultDTO) => r.coreId)).toEqual(['ESTRATEGIA_PROPIA', 'TECNICO']);
    expect((screen.getByLabelText('Activar Fundamental') as HTMLInputElement).checked).toBe(false);
  });

  it('D1-01-C: selección vacía no prepara feeds ni inventa resultados', async () => {
    const provider = providerSpy();
    mount(<AssetDetailMode2 initialSymbol="AAPL" initialEnabled={[]} loadMarket={async (symbol) => datedBundle(symbol)} provider={provider} now={now} />);
    await waitFor(() => expect(provider.evaluate).toHaveBeenCalledTimes(1));
    expect(provider.evaluate.mock.calls[0]![0].only).toEqual([]);
    expect(await provider.evaluate.mock.results[0]!.value).toEqual([]);
    expect(defaultApiClient.getCoreFeeds).not.toHaveBeenCalled();
  });

  it('D1-07-G / D1-08-B: null contractual conserva UNAVAILABLE C02/MC en modo2, sin fallback', async () => {
    const provider = providerSpy();
    // Evidencia de cuenta ausente inyectada (equivale a no tener cuenta): Estrategia propia participa y queda UNAVAILABLE.
    mount(<AssetDetailMode2 initialSymbol="AAPL" initialEnabled={['ESTRATEGIA_PROPIA', 'MONTE_CARLO']} accountEvidence={null} loadMarket={async (symbol) => bundleFixture(symbol)} provider={provider} now={now} />);
    await waitFor(() => expect(screen.getByTestId('core-grid')).toBeDefined());
    const request = provider.evaluate.mock.calls[0]![0];
    expect(request.option?.observedAt).toBeNull();
    const results = await provider.evaluate.mock.results[0]!.value;
    expect(results).toHaveLength(2);
    for (const result of results) {
      expect(result.status).toBe('UNAVAILABLE');
      expect(JSON.stringify(result.evidence)).toContain('NOT_PROVIDED');
    }
    expect(within(screen.getByTestId('card-MONTE_CARLO')).getByText('UNAVAILABLE')).toBeDefined();
  });

  it('D1-06 / D1-08-C: cambios de cuenta y corte invalidan el contexto, conservando costo null/cashBasis', async () => {
    const provider = providerSpy();
    const loadMarket = vi.fn(async (symbol: string) => datedBundle(symbol));
    const first = account();
    const ui = (evidence: AccountEvidence, asOf: string) => <AppProvider><AssetDetailMode2 initialSymbol="AAPL" initialEnabled={['ESTRATEGIA_PROPIA']} accountEvidence={evidence} asOf={asOf} loadMarket={loadMarket} provider={provider} now={now} /></AppProvider>;
    const view = render(ui(first, ASOF));
    await waitFor(() => expect(provider.evaluate).toHaveBeenCalledTimes(1));
    await waitFor(() => expect(screen.getByTestId('core-grid')).toBeDefined());
    const second = { ...account('AAPL', 'SYNTHETIC_ACCOUNT_2'), cashBasis: 'PLATFORM_LEDGER' as const, educationalAccepted: false };
    const later = '2026-11-10T21:01:00.000Z';
    view.rerender(ui(second, later));
    await waitFor(() => expect(provider.evaluate).toHaveBeenCalledTimes(2));
    const request = provider.evaluate.mock.calls[1]![0];
    expect(request.accountEvidence).toBe(second);
    expect(request.accountEvidence?.averageCostPerShare?.value).toBeNull();
    expect(request.accountEvidence?.cashBasis).toBe('PLATFORM_LEDGER');
    expect(request.asOf).toBe(later);
    expect(loadMarket).toHaveBeenCalledTimes(1);
    await waitFor(() => expect(screen.getByTestId('mode2-cutoff').textContent).toContain(later));
    const results = await provider.evaluate.mock.results[1]!.value;
    expect(results[0]!.status).toBe('UNAVAILABLE');
  });

  it('D1-08-B: una carga anterior que llega tarde no reemplaza identidad ni corte vigentes', async () => {
    const provider = providerSpy();
    let release!: (value: MarketBundle) => void;
    const first = new Promise<MarketBundle>((resolve) => { release = resolve; });
    const loadMarket = vi.fn((symbol: string) => symbol === 'AAPL' ? first : Promise.resolve(datedBundle(symbol)));
    const ui = (symbol: string) => <AppProvider><AssetDetailMode2 initialSymbol={symbol} initialEnabled={['TECNICO']} loadMarket={loadMarket} provider={provider} now={now} /></AppProvider>;
    const view = render(ui('AAPL'));
    await waitFor(() => expect(loadMarket).toHaveBeenCalledWith('AAPL'));
    view.rerender(ui('MSFT'));
    await waitFor(() => expect(screen.getByTestId('core-grid')).toBeDefined());
    expect(provider.evaluate).toHaveBeenCalledTimes(1);
    expect(provider.evaluate.mock.calls[0]![0].symbol).toBe('MSFT');
    await act(async () => { release(datedBundle('AAPL')); await first; });
    expect(provider.evaluate).toHaveBeenCalledTimes(1);
    expect((screen.getByLabelText('Ticker') as HTMLInputElement).value).toBe('MSFT');
    expect(screen.getByTestId('mode2-cutoff').textContent).toContain(ASOF);
  });

  it('D1-08-C: conserva los resultados del escaneo y usa los nuevos datos al pulsar Evaluar', async () => {
    const outcome = await runStagedScan(['AAPL'], 'CASH_SECURED_PUT', { ...DEFAULT_FILTERS, minAnnualizedPct: 0 }, {
      loadMarket: async (symbol) => datedBundle(symbol),
      provider: new LocalCoreEvaluationProvider(), selection: { enabled: ['TECNICO', 'MONTE_CARLO'], weights: {} },
      asOf: ASOF, now, yieldToUi: async () => {},
    }, () => {});
    const inherited = outcome.opportunities[0]!;
    expect(inherited.asOf).toBe(ASOF);
    const provider = providerSpy();
    const laterClock = vi.fn(() => '2026-11-11T21:00:00.000Z');
    const loadMarket = vi.fn(async (symbol: string) => datedBundle(symbol));
    mount(<AssetDetailMode2 initialOpportunity={inherited} initialEnabled={['TECNICO', 'MONTE_CARLO']} loadMarket={loadMarket} provider={provider} now={laterClock} />);
    await waitFor(() => expect(screen.getByTestId('core-grid')).toBeDefined());
    expect(provider.evaluate).not.toHaveBeenCalled();
    expect(loadMarket).not.toHaveBeenCalled();
    expect(defaultApiClient.getCoreFeeds).not.toHaveBeenCalled();
    expect(laterClock).not.toHaveBeenCalled();
    expect(screen.getByTestId('mode2-cutoff').textContent).toContain(ASOF);
    expect(screen.getByTestId('mode2-evaluated-contract').textContent).toContain(inherited.optionSymbol);
    expect(inherited.results.map(r => r.coreId)).toContain('MONTE_CARLO');
    for (const r of inherited.results) expect(within(screen.getByTestId('card-' + r.coreId)).getByText(r.status)).toBeDefined();
    fireEvent.click(screen.getByRole('button', { name: 'Evaluar' }));
    await waitFor(() => expect(screen.getByTestId('mode2-cutoff').textContent).toContain('2026-11-11T21:00:00.000Z'));
    expect(provider.evaluate).toHaveBeenCalledTimes(1);
    const request = provider.evaluate.mock.calls[0]![0];
    expect(request.asOf).toBe('2026-11-11T21:00:00.000Z');
    expect(request.evaluatedAt).toBe(request.asOf);
    expect(request.option?.symbol).toBe(inherited.optionSymbol);
    expect(loadMarket).toHaveBeenCalledTimes(1);
    expect(inherited.asOf).toBe(ASOF);
  });

  it('W-1 / W-2: cambiar cores en oportunidad heredada reutiliza el bundle conservando el corte del escaneo; Evaluar recarga con corte actual y cambios posteriores reutilizan el bundle fresco', async () => {
    const outcome = await runStagedScan(['AAPL'], 'CASH_SECURED_PUT', { ...DEFAULT_FILTERS, minAnnualizedPct: 0 }, {
      loadMarket: async (symbol) => datedBundle(symbol),
      provider: new LocalCoreEvaluationProvider(), selection: { enabled: ['TECNICO'], weights: {} },
      asOf: ASOF, now, yieldToUi: async () => {},
    }, () => {});
    const inherited = outcome.opportunities[0]!;
    expect(inherited.asOf).toBe(ASOF);
    expect(inherited.marketBundle).toBeDefined();

    const provider = providerSpy();
    let currentClock = '2026-11-11T21:00:00.000Z';
    const clock = vi.fn(() => currentClock);
    const loadMarket = vi.fn(async (symbol: string) => datedBundle(symbol));

    mount(<AssetDetailMode2 initialOpportunity={inherited} initialEnabled={['TECNICO']} loadMarket={loadMarket} provider={provider} now={clock} />);
    await waitFor(() => expect(screen.getByTestId('core-grid')).toBeDefined());

    // Estado inicial: no evalúa ni recarga mercado
    expect(provider.evaluate).not.toHaveBeenCalled();
    expect(loadMarket).not.toHaveBeenCalled();
    expect(screen.getByTestId('mode2-cutoff').textContent).toBe(`Corte del escaneo: ${ASOF}`);

    // Paso 1: Conmutar un core (activar INDICADORES).
    // Debe reutilizar el bundle heredado, NO llamar a loadMarket, y conservar el corte del escaneo ASOF (sin clock drift).
    const checkbox = screen.getByRole('checkbox', { name: /Indicadores/i });
    fireEvent.click(checkbox);
    await waitFor(() => expect(provider.evaluate).toHaveBeenCalledTimes(1));

    expect(loadMarket).not.toHaveBeenCalled();
    const req1 = provider.evaluate.mock.calls[0]![0];
    expect(req1.asOf).toBe(ASOF);
    expect(req1.evaluatedAt).toBe(ASOF);
    expect(screen.getByTestId('mode2-cutoff').textContent).toBe(`Corte del escaneo: ${ASOF}`);

    // Paso 2: Pulsar Evaluar.
    // Debe recargar datos frescos desde loadMarket y fijar el corte al reloj actual.
    fireEvent.click(screen.getByRole('button', { name: 'Evaluar' }));
    await waitFor(() => expect(loadMarket).toHaveBeenCalledTimes(1));
    await waitFor(() => expect(provider.evaluate).toHaveBeenCalledTimes(2));

    const req2 = provider.evaluate.mock.calls[1]![0];
    expect(req2.asOf).toBe('2026-11-11T21:00:00.000Z');
    expect(req2.evaluatedAt).toBe('2026-11-11T21:00:00.000Z');
    expect(screen.getByTestId('mode2-cutoff').textContent).toBe('Corte de evaluación: 2026-11-11T21:00:00.000Z');

    // Paso 3: Conmutar core posterior a Evaluar con reloj avanzado.
    // Debe reutilizar el bundle fresco (loadMarket sigue en 1) y conservar el corte fijado en el Paso 2.
    currentClock = '2026-11-12T10:00:00.000Z';
    fireEvent.click(checkbox);
    await waitFor(() => expect(provider.evaluate).toHaveBeenCalledTimes(3));

    expect(loadMarket).toHaveBeenCalledTimes(1); // sin recarga de mercado redundante
    const req3 = provider.evaluate.mock.calls[2]![0];
    expect(req3.asOf).toBe('2026-11-11T21:00:00.000Z'); // conserva el corte del bundle fresco
    expect(req3.evaluatedAt).toBe('2026-11-11T21:00:00.000Z');
    expect(screen.getByTestId('mode2-cutoff').textContent).toBe('Corte de evaluación: 2026-11-11T21:00:00.000Z');
  });

  it('W-3: cuando una evaluación fresca tiene exactamente el mismo timestamp que el escaneo anterior, muestra Corte de evaluación y no Corte del escaneo', async () => {
    const outcome = await runStagedScan(['AAPL'], 'CASH_SECURED_PUT', { ...DEFAULT_FILTERS, minAnnualizedPct: 0 }, {
      loadMarket: async (symbol) => datedBundle(symbol),
      provider: new LocalCoreEvaluationProvider(), selection: { enabled: ['TECNICO'], weights: {} },
      asOf: ASOF, now, yieldToUi: async () => {},
    }, () => {});
    const inherited = outcome.opportunities[0]!;
    expect(inherited.asOf).toBe(ASOF);
    expect(inherited.marketBundle).toBeDefined();

    const provider = providerSpy();
    // Reloj SIEMPRE idéntico a ASOF: timestamps iguales entre el escaneo previo y la evaluación fresca
    const clock = vi.fn(() => ASOF);
    const loadMarket = vi.fn(async (symbol: string) => datedBundle(symbol));

    mount(<AssetDetailMode2 initialOpportunity={inherited} initialEnabled={['TECNICO']} loadMarket={loadMarket} provider={provider} now={clock} />);
    await waitFor(() => expect(screen.getByTestId('core-grid')).toBeDefined());

    // Estado inicial: datos heredados del escaneo
    expect(provider.evaluate).not.toHaveBeenCalled();
    expect(loadMarket).not.toHaveBeenCalled();
    expect(screen.getByTestId('mode2-cutoff').textContent).toBe(`Corte del escaneo: ${ASOF}`);

    // Conmutar core sobre oportunidad heredada: reutiliza bundle y conserva "Corte del escaneo"
    const checkbox = screen.getByRole('checkbox', { name: /Indicadores/i });
    fireEvent.click(checkbox);
    await waitFor(() => expect(provider.evaluate).toHaveBeenCalledTimes(1));
    expect(loadMarket).not.toHaveBeenCalled();
    expect(screen.getByTestId('mode2-cutoff').textContent).toBe(`Corte del escaneo: ${ASOF}`);

    // Pulsar Evaluar: recarga mercado fresco. Aunque el reloj devuelva ASOF (timestamp idéntico),
    // la procedencia es fresca y DEBE mostrar "Corte de evaluación", no "Corte del escaneo".
    fireEvent.click(screen.getByRole('button', { name: 'Evaluar' }));
    await waitFor(() => expect(loadMarket).toHaveBeenCalledTimes(1));
    await waitFor(() => expect(provider.evaluate).toHaveBeenCalledTimes(2));

    const req2 = provider.evaluate.mock.calls[1]![0];
    expect(req2.asOf).toBe(ASOF);
    expect(screen.getByTestId('mode2-cutoff').textContent).toBe(`Corte de evaluación: ${ASOF}`);

    // Conmutar core posterior: reutiliza el bundle fresco (sin llamar loadMarket) y conserva "Corte de evaluación"
    fireEvent.click(checkbox);
    await waitFor(() => expect(provider.evaluate).toHaveBeenCalledTimes(3));
    expect(loadMarket).toHaveBeenCalledTimes(1);
    expect(screen.getByTestId('mode2-cutoff').textContent).toBe(`Corte de evaluación: ${ASOF}`);
  });

  it.each([false, true])('fila anterior sin mercado guardado, con corte histórico explícito %s', async (historical) => {
    const provider = providerSpy();
    const loadMarket = vi.fn(async (symbol: string) => datedBundle(symbol));
    const outcome = await runStagedScan(['MSFT'], 'CASH_SECURED_PUT', { ...DEFAULT_FILTERS, minAnnualizedPct: 0 }, {
      loadMarket, provider: new LocalCoreEvaluationProvider(), selection: { enabled: ['FUNDAMENTAL'], weights: {} },
      asOf: ASOF, now, yieldToUi: async () => {},
    }, () => {});
    const { marketBundle: _originalMarket, ...legacy } = outcome.opportunities[0]!;
    const feedTime = '2026-11-10T21:02:00.000Z';
    const current = '2026-11-10T21:03:00.000Z';
    const unavailable = { status: 'UNAVAILABLE' as const, reasonCode: 'DATA_INCOMPLETE', message: 'Datos insuficientes' };
    vi.mocked(defaultApiClient.getCoreFeeds).mockResolvedValue({
      FUNDAMENTAL: { status: 'OK', source: 'TEST', observedAt: feedTime, payload: { fundamentalInput: {
        source: 'TEST', observedAt: feedTime, publishedAt: '2026-11-09T20:00:00.000Z', periodEnd: '2026-09-30',
        metrics: { eps: 2.5, revenueGrowthYoY: 0.08, debtToEquity: 1.2, operatingMargin: 0.15, currentRatio: 1.5, quickRatio: 1.1 },
      } } },
      INSTITUCIONAL: unavailable, NOTICIAS: unavailable, OPTION_VOLUME_HISTORY: null,
      parameters: { lookbackHours: 72, freshnessLimitSeconds: 86400 },
    });
    loadMarket.mockClear();
    mount(<AssetDetailMode2 initialOpportunity={legacy} initialEnabled={['FUNDAMENTAL']}
      loadMarket={loadMarket} provider={provider} now={() => current} {...(historical ? { asOf: ASOF } : {})} />);
    await waitFor(() => expect(screen.getByTestId('core-grid')).toBeDefined());
    expect(screen.getByTestId('mode2-cutoff').textContent).toContain(ASOF);
    expect(screen.getByText(/Esta fila conserva los resultados/)).toBeDefined();
    expect(loadMarket).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole('button', { name: 'Evaluar' }));
    await waitFor(() => expect(provider.evaluate).toHaveBeenCalledTimes(1));
    const request = provider.evaluate.mock.calls[0]![0];
    expect(request.asOf).toBe(historical ? ASOF : current);
    expect(request.feedDiagnostics?.FUNDAMENTAL?.observedAt).toBe(feedTime);
    const [result] = await provider.evaluate.mock.results[0]!.value;
    if (historical) {
      expect(result?.status).toBe('UNAVAILABLE');
      expect(JSON.stringify(result)).toContain('captura del feed posterior');
    } else {
      expect(result?.status).toBe('PASS');
    }
  });

  it.each([false, true])('fila anterior sin mercado guardado, con corte histórico explícito %s', async (historical) => {
    const provider = providerSpy();
    const loadMarket = vi.fn(async (symbol: string) => datedBundle(symbol));
    const outcome = await runStagedScan(['MSFT'], 'CASH_SECURED_PUT', { ...DEFAULT_FILTERS, minAnnualizedPct: 0 }, {
      loadMarket, provider: new LocalCoreEvaluationProvider(), selection: { enabled: ['FUNDAMENTAL'], weights: {} },
      asOf: ASOF, now, yieldToUi: async () => {},
    }, () => {});
    const { marketBundle: _originalMarket, ...legacy } = outcome.opportunities[0]!;
    const feedTime = '2026-11-10T21:02:00.000Z';
    const current = '2026-11-10T21:03:00.000Z';
    const unavailable = { status: 'UNAVAILABLE' as const, reasonCode: 'DATA_INCOMPLETE', message: 'Datos insuficientes' };
    vi.mocked(defaultApiClient.getCoreFeeds).mockResolvedValue({
      FUNDAMENTAL: { status: 'OK', source: 'TEST', observedAt: feedTime, payload: { fundamentalInput: {
        source: 'TEST', observedAt: feedTime, publishedAt: '2026-11-09T20:00:00.000Z', periodEnd: '2026-09-30',
        metrics: { eps: 2.5, revenueGrowthYoY: 0.08, debtToEquity: 1.2, operatingMargin: 0.15, currentRatio: 1.5, quickRatio: 1.1 },
      } } },
      INSTITUCIONAL: unavailable, NOTICIAS: unavailable, OPTION_VOLUME_HISTORY: null,
      parameters: { lookbackHours: 72, freshnessLimitSeconds: 86400 },
    });
    loadMarket.mockClear();
    mount(<AssetDetailMode2 initialOpportunity={legacy} initialEnabled={['FUNDAMENTAL']}
      loadMarket={loadMarket} provider={provider} now={() => current} {...(historical ? { asOf: ASOF } : {})} />);
    await waitFor(() => expect(screen.getByTestId('core-grid')).toBeDefined());
    expect(screen.getByTestId('mode2-cutoff').textContent).toContain(ASOF);
    expect(screen.getByText(/Esta fila conserva los resultados/)).toBeDefined();
    expect(loadMarket).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole('button', { name: 'Evaluar' }));
    await waitFor(() => expect(provider.evaluate).toHaveBeenCalledTimes(1));
    const request = provider.evaluate.mock.calls[0]![0];
    expect(request.asOf).toBe(historical ? ASOF : current);
    expect(request.feedDiagnostics?.FUNDAMENTAL?.observedAt).toBe(feedTime);
    const [result] = await provider.evaluate.mock.results[0]!.value;
    if (historical) {
      expect(result?.status).toBe('UNAVAILABLE');
      expect(JSON.stringify(result)).toContain('captura del feed posterior');
    } else {
      expect(result?.status).toBe('PASS');
    }
  });

  it('D1-08-B: cambiar la cuenta conserva el símbolo y estrategia ya enviados por el usuario', async () => {
    const provider = providerSpy();
    const loadMarket = vi.fn(async (symbol: string) => datedBundle(symbol));
    const ui = (evidence: AccountEvidence) => <AppProvider><AssetDetailMode2 initialSymbol="AAPL" initialEnabled={['ESTRATEGIA_PROPIA']} accountEvidence={evidence} loadMarket={loadMarket} provider={provider} now={now} /></AppProvider>;
    const view = render(ui(account()));
    await waitFor(() => expect(screen.getByTestId('core-grid')).toBeDefined());
    fireEvent.change(screen.getByLabelText('Ticker'), { target: { value: 'MSFT' } });
    fireEvent.change(screen.getByLabelText('Estrategia'), { target: { value: 'COVERED_CALL' } });
    fireEvent.click(screen.getByText('Evaluar'));
    await waitFor(() => expect(provider.evaluate).toHaveBeenCalledTimes(2));
    await waitFor(() => expect(screen.getByTestId('core-grid')).toBeDefined());
    view.rerender(ui(account('MSFT', 'SYNTHETIC_MSFT_NEW')));
    await waitFor(() => expect(provider.evaluate).toHaveBeenCalledTimes(3));
    const request = provider.evaluate.mock.calls[2]![0];
    expect(request.symbol).toBe('MSFT');
    expect(request.strategy).toBe('COVERED_CALL');
    expect(request.accountEvidence?.symbol).toBe('MSFT');
    expect((screen.getByLabelText('Ticker') as HTMLInputElement).value).toBe('MSFT');
    expect((screen.getByLabelText('Estrategia') as HTMLSelectElement).value).toBe('COVERED_CALL');
  });

  it('D1-08-B / D1-09: editar identidad conserva los controles, casillas y pesos elegidos', async () => {
    const provider = providerSpy();
    const loadMarket = vi.fn(async (symbol: string) => datedBundle(symbol));
    mount(<AssetDetailMode2 initialSymbol="AAPL" initialEnabled={['TECNICO', 'FUNDAMENTAL']} loadMarket={loadMarket} provider={provider} now={now} />);
    await waitFor(() => expect(screen.getByTestId('core-grid')).toBeDefined());
    fireEvent.click(screen.getByLabelText('Activar Fundamental'));
    await waitFor(() => expect(provider.evaluate).toHaveBeenCalledTimes(2));
    await waitFor(() => expect(screen.queryByTestId('mode2-loading')).toBeNull());
    const panel = screen.getByTestId('confluence-panel');
    fireEvent.change(screen.getByLabelText('Peso Soportes y resistencias'), { target: { value: '3' } });
    fireEvent.change(screen.getByLabelText('Ticker'), { target: { value: 'MSFT' } });
    expect(screen.queryByTestId('core-grid')).toBeNull();
    expect(screen.getByTestId('confluence-panel')).toBe(panel);
    expect((screen.getByLabelText('Activar Fundamental') as HTMLInputElement).checked).toBe(false);
    expect((screen.getByLabelText('Peso Soportes y resistencias') as HTMLInputElement).value).toBe('3');
    fireEvent.click(screen.getByText('Evaluar'));
    await waitFor(() => expect(provider.evaluate).toHaveBeenCalledTimes(3));
    await waitFor(() => expect(screen.queryByTestId('mode2-loading')).toBeNull());
    expect(provider.evaluate.mock.calls[2]![0].symbol).toBe('MSFT');
    expect(provider.evaluate.mock.calls[2]![0].only).toEqual(['TECNICO']);
    expect(screen.getByTestId('confluence-panel')).toBe(panel);
    expect((screen.getByLabelText('Activar Fundamental') as HTMLInputElement).checked).toBe(false);
    expect((screen.getByLabelText('Peso Soportes y resistencias') as HTMLInputElement).value).toBe('3');
  });

  it('D1-08-A / D1-09-A: modo1 CSP solo solicita fundamental y resuelve cuenta por símbolo sin votos auxiliares', async () => {
    const provider = providerSpy();
    const accountBySymbol = vi.fn((symbol: string) => account(symbol));
    const unavailable = { status: 'UNAVAILABLE' as const, reasonCode: 'TEST_ONLY', message: 'Sin feed sintético' };
    vi.mocked(defaultApiClient.getCoreFeeds).mockResolvedValue({
      FUNDAMENTAL: { status: 'OK', source: 'TEST_FIXTURE', observedAt: ASOF, payload: { fundamentalInput: {
        source: 'TEST_FIXTURE', observedAt: '2026-11-10T20:59:00.000Z', publishedAt: '2026-11-09T20:00:00.000Z',
        metrics: { eps: 2.5, revenueGrowthYoY: 0.08, debtToEquity: 1.2, operatingMargin: 0.15, currentRatio: 1.5, quickRatio: 1.1 },
      } } },
      INSTITUCIONAL: unavailable, NOTICIAS: unavailable, OPTION_VOLUME_HISTORY: null,
      parameters: { lookbackHours: 24, freshnessLimitSeconds: 3600 },
    });
    mount(<OpportunityScreenerMode1 loadMarket={async (symbol) => datedBundle(symbol)} provider={provider} accountBySymbol={accountBySymbol} now={now} />);
    // Solo ESTRATEGIA_PROPIA: se ajusta cada casilla (Estrategia propia parte desactivada; la evidencia de cuenta está inyectada).
    for (const id of CORE_IDS) { const box = screen.getByLabelText(`Incluir ${CORE_LABELS[id]}`) as HTMLInputElement; if (box.checked !== (id === 'ESTRATEGIA_PROPIA')) fireEvent.click(box); }
    fireEvent.change(screen.getByLabelText('Nombre de watchlist'), { target: { value: 'D1b' } });
    fireEvent.change(screen.getByLabelText('Símbolos de watchlist'), { target: { value: 'AAPL MSFT' } });
    fireEvent.click(screen.getByText('Guardar watchlist'));
    fireEvent.change(screen.getByLabelText('Confluencia mínima'), { target: { value: '0' } });
    fireEvent.click(screen.getByText('Iniciar escaneo'));
    await waitFor(() => expect(screen.getByTestId('scan-status').textContent).toContain('COMPLETE'));
    expect(provider.evaluate).toHaveBeenCalledTimes(2);
    expect(defaultApiClient.getCoreFeeds).toHaveBeenCalledTimes(2);
    expect(accountBySymbol.mock.calls.map(([symbol]) => symbol)).toEqual(['AAPL', 'MSFT']);
    for (const [request] of provider.evaluate.mock.calls) {
      expect(request.only).toEqual(['ESTRATEGIA_PROPIA']);
      expect(request.accountEvidence?.symbol).toBe(request.symbol);
      expect(request.supplementary?.FUNDAMENTAL).toBeDefined();
    }
    for (const result of provider.evaluate.mock.results) expect((await result.value).map((r: CoreResultDTO) => r.coreId)).toEqual(['ESTRATEGIA_PROPIA']);
    expect(screen.getByTestId('scan-counters').textContent).toContain('Activos escaneados 2/2');
    expect((screen.getByLabelText('Incluir Fundamental') as HTMLInputElement).checked).toBe(false);
  });

  it('Modo 2: sin contrato de opciones disponible, solicita feeds sin vencimiento y entrega FUNDAMENTAL y NOTICIAS sin romper contexto', async () => {
    const provider = providerSpy();
    const loadMarket = vi.fn(async (symbol: string) => {
      const b = datedBundle(symbol);
      return { ...b, chain: [] }; // sin contratos en la cadena
    });
    vi.mocked(defaultApiClient.getCoreFeeds).mockResolvedValue({
      FUNDAMENTAL: { status: 'OK', source: 'SEC_EDGAR', observedAt: ASOF, payload: {
        source: 'SEC_EDGAR', observedAt: ASOF,
        metrics: { netIncome: 10000 },
      } },
      INSTITUCIONAL: { status: 'UNAVAILABLE', reasonCode: 'NOT_REQUESTED', message: 'No solicitado' },
      NOTICIAS: { status: 'OK', source: 'FINNHUB', observedAt: ASOF, payload: {
        articles: [{ id: '1', headline: 'Apple Corporate Update', source: 'FINNHUB', publishedAt: ASOF, symbols: ['AAPL'] }],
        sources: [{ source: 'FINNHUB', status: 'OK', observedAt: ASOF }],
        earnings: { status: 'UNKNOWN', dates: [], source: 'NONE', observedAt: ASOF, reason: 'EXPIRATION_NOT_SPECIFIED' },
      } },
      OPTION_VOLUME_HISTORY: null,
      parameters: { lookbackHours: 72, freshnessLimitSeconds: 86400 },
    });

    mount(<AssetDetailMode2 initialSymbol="AAPL" initialEnabled={['FUNDAMENTAL', 'NOTICIAS', 'TECNICO']} loadMarket={loadMarket} provider={provider} now={now} />);
    await waitFor(() => expect(provider.evaluate).toHaveBeenCalledTimes(1));

    expect(defaultApiClient.getCoreFeeds).toHaveBeenCalledWith('AAPL', undefined, expect.any(Number), undefined);
    const req = provider.evaluate.mock.calls[0]![0];
    expect(req.option).toBeNull();
    expect(req.supplementary?.FUNDAMENTAL).toBeDefined();
    expect(req.supplementary?.NOTICIAS).toBeDefined();

    const results = await provider.evaluate.mock.results[0]!.value;
    const fundamentalResult = results.find((r: CoreResultDTO) => r.coreId === 'FUNDAMENTAL');
    const noticiasResult = results.find((r: CoreResultDTO) => r.coreId === 'NOTICIAS');
    const tecnicoResult = results.find((r: CoreResultDTO) => r.coreId === 'TECNICO');

    expect(fundamentalResult).toBeDefined();
    expect(noticiasResult).toBeDefined();
    expect(noticiasResult?.status).toBe('UNAVAILABLE');
    expect(noticiasResult?.explanation).toContain('EXPIRATION_NOT_SPECIFIED');
    expect(tecnicoResult).toBeDefined();
  });
});
