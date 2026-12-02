import React from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { fireEvent, render, screen, waitFor, within } from '@testing-library/react';

vi.mock('lightweight-charts', async () => (await import('./mockLightweightCharts')).lightweightChartsMock);

import type { CoreId, CoreResultDTO } from '@sixseven/contracts';
import { AppProvider } from '../../context/AppContext';
import { OpportunityScreenerMode1 } from '../screener/OpportunityScreenerMode1';
import { AssetDetailMode2 } from '../screener/AssetDetailMode2';
import { StrategyRecommenderMode3 } from '../screener/StrategyRecommenderMode3';
import { CORE_IDS, type ConfluenceWeights } from '../confluence/confluenceTypes';
import { computeConfluence } from '../confluence/confluenceAdapter';
import { pickCandidate, runStagedScan } from '../screener/scanEngine';
import { rankOpportunities, type CoreSelection } from '../screener/ranking';
import { DEFAULT_FILTERS, type ChainRowInput, type MarketBundle, type Opportunity } from '../screener/screenerTypes';
import { defaultApiClient } from '../../services/api';
import { LocalCoreEvaluationProvider, type CoreEvaluationRequest, type ICoreEvaluationProvider } from '../confluence/coreProvider';
import { bundleFixture, d1bCcRequest, d1bCspRequest, dto, syntheticCandles } from './helpers';

const wrap = (ui: React.ReactElement) => render(<AppProvider>{ui}</AppProvider>);

const mockRow = (strike: number, delta: number, dteDays = 38, type: 'PUT' | 'CALL' = 'PUT'): ChainRowInput => {
  const d = new Date('2026-11-10T21:00:00.000Z');
  d.setDate(d.getDate() + dteDays);
  const expiration = d.toISOString().slice(0, 10);
  return {
    strike,
    expiration,
    optionType: type,
    symbol: `OPT_${strike}_${type}_${expiration}`,
    bid: 1.5,
    ask: 1.7,
    mid: 1.6,
    iv: 0.32,
    delta,
    quoteObservedAt: '2026-11-10T21:00:00.000Z',
  };
};

const createMockProvider = (calls: CoreEvaluationRequest[] = []): ICoreEvaluationProvider => ({
  id: 'MOCK_PROVIDER',
  evaluate: async (req) => {
    calls.push(req);
    const active = req.only ?? CORE_IDS;
    return active.map((id) => dto(id, 'PASS', 0.85, { symbol: req.symbol, strategy: req.strategy, asOf: req.asOf }));
  },
});

beforeEach(() => {
  localStorage.clear();
  vi.stubGlobal('fetch', vi.fn(async () => new Response('{}', { status: 503 })));
});
afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

describe('1. Desacoplamiento de selección de contrato y ESTRATEGIA_PROPIA en scanEngine', () => {
  const asOf = '2026-11-10T21:00:00.000Z';
  const spotPrice = 100;

  it('pickCandidate con requireStrategyPropiaBands=true descarta contratos fuera de [30, 45] DTE o fuera de [0.20, 0.35] Delta', () => {
    // Cadena con solo contrato en 60 DTE y delta -0.15 (fuera de bandas estándar de Estrategia Propia)
    const chain = [mockRow(85, -0.15, 60, 'PUT')];
    const candidate = pickCandidate(chain, 'CASH_SECURED_PUT', spotPrice, asOf, { requireStrategyPropiaBands: true });
    expect(candidate).toBeNull();
  });

  it('pickCandidate con requireStrategyPropiaBands=false selecciona el mejor contrato disponible aunque esté fuera de 30-45 DTE o 0.20-0.35 Delta', () => {
    const chain = [mockRow(85, -0.15, 60, 'PUT')];
    const candidate = pickCandidate(chain, 'CASH_SECURED_PUT', spotPrice, asOf, { requireStrategyPropiaBands: false });
    expect(candidate).not.toBeNull();
    expect(candidate?.row.strike).toBe(85);
    expect(candidate?.row.delta).toBe(-0.15);
  });

  it('runStagedScan con ESTRATEGIA_PROPIA desactivada evalúa activos con contratos no estándar sin eliminarlos', async () => {
    const nonStandardBundle: MarketBundle = {
      symbol: 'ALT',
      fetchedAt: asOf,
      spot: { price: 100, source: 'TEST', observedAt: asOf, priceBasis: 'LAST_TRADE', feed: 'TEST', tradeObservedAt: asOf, quoteObservedAt: null, capturedAt: asOf },
      candles: { bars: syntheticCandles(), timeframe: '1Day', source: 'ALPACA', asOf },
      chain: [mockRow(85, -0.15, 60, 'PUT')],
      chainSource: 'TEST',
      errors: [],
    };

    const calls: CoreEvaluationRequest[] = [];
    const p = createMockProvider(calls);
    const dummyFilters = {
      ...DEFAULT_FILTERS,
      minConfluencePct: 0,
      minAnnualizedPct: 0,
    };

    // Ejecución con ESTRATEGIA_PROPIA DESACTIVADA (solo TECNICO)
    const scanStateWithoutEP = await runStagedScan(
      ['ALT'],
      'CASH_SECURED_PUT',
      dummyFilters,
      {
        loadMarket: async () => nonStandardBundle,
        provider: p,
        now: () => asOf,
        selection: { enabled: ['TECNICO'], weights: {} },
        yieldToUi: async () => {},
      },
      () => {},
    );

    expect(scanStateWithoutEP.skipped.length).toBe(0);
    expect(scanStateWithoutEP.opportunities.length).toBe(1);
    expect(scanStateWithoutEP.opportunities[0]!.symbol).toBe('ALT');
    expect(calls.length).toBe(1);
    expect(calls[0]!.only).toEqual(['TECNICO']);

    // Ejecución con solo ESTRATEGIA_PROPIA ACTIVADA: debe omitirse por falta de contrato en bandas
    const scanStateWithEP = await runStagedScan(
      ['ALT'],
      'CASH_SECURED_PUT',
      dummyFilters,
      {
        loadMarket: async () => nonStandardBundle,
        provider: p,
        now: () => asOf,
        selection: { enabled: ['ESTRATEGIA_PROPIA'], weights: {} },
        yieldToUi: async () => {},
      },
      () => {},
    );

    expect(scanStateWithEP.opportunities.length).toBe(0);
    expect(scanStateWithEP.skipped.length).toBe(1);
    expect(scanStateWithEP.skipped[0]!.reason).toContain('30–45 DTE');

    // Ejecución mixta (ESTRATEGIA_PROPIA + TECNICO): preserva el activo con contract: null y rótulo sin contrato evaluable
    const scanStateMixed = await runStagedScan(
      ['ALT'],
      'CASH_SECURED_PUT',
      dummyFilters,
      {
        loadMarket: async () => nonStandardBundle,
        provider: p,
        now: () => asOf,
        selection: { enabled: ['ESTRATEGIA_PROPIA', 'TECNICO'], weights: {} },
        yieldToUi: async () => {},
      },
      () => {},
    );

    expect(scanStateMixed.skipped.length).toBe(0);
    expect(scanStateMixed.opportunities.length).toBe(1);
    expect(scanStateMixed.opportunities[0]!.contract).toBeNull();
    expect(scanStateMixed.opportunities[0]!.confluenceLabel).toBe('Sin contrato evaluable');
  });
});

describe('2. Independencia analítica de los siete cores (individuales, pares y completo)', () => {
  const baseScores: Record<CoreId, number> = {
    ESTRATEGIA_PROPIA: 0.9,
    TECNICO: 0.8,
    INDICADORES: 0.7,
    FUNDAMENTAL: 0.6,
    INSTITUCIONAL: 0.75,
    NOTICIAS: 0.85,
    MONTE_CARLO: 0.95,
    IA: 0.88,
  };

  const analyticalCores = CORE_IDS.filter((id) => id !== 'IA');

  const results: CoreResultDTO[] = CORE_IDS.map((id) =>
    dto(id, 'PASS', baseScores[id], {
      symbol: 'AAPL',
      strategy: 'CASH_SECURED_PUT',
      asOf: '2026-11-10T21:00:00.000Z',
      ...(id === 'IA' ? {
        evidence: [
          {
            metric: 'AI_APPLIED_CONFIG',
            observedValue: JSON.stringify({
              activeCoreIds: analyticalCores,
              coreWeights: {},
            }),
            thresholdValue: 'Configuración aplicada',
            interpretation: 'Cores activos y ponderaciones configuradas',
          },
        ],
      } : {}),
    }),
  );

  it.each(analyticalCores)('cada uno de los siete cores analíticos funciona de forma 100% individual (%s)', (coreId) => {
    const summary = computeConfluence(results, [coreId], {});
    expect(summary.state).toBe('EVALUABLE');
    expect(summary.enabledCount).toBe(1);
    expect(summary.evaluableCount).toBe(1);
    // Score debe coincidir exactamente con el score individual de ese core (peso 1 / peso 1)
    expect(summary.confluencePct).toBeCloseTo(baseScores[coreId] * 100, 1);
  });

  it('el core IA no opera como core aislado y se neutraliza si su configuración no es verificable (C-12)', () => {
    const unverifiedIa = dto('IA', 'PASS', 0.88, { symbol: 'AAPL', strategy: 'CASH_SECURED_PUT', asOf: '2026-11-10T21:00:00.000Z', evidence: [] });
    const summary = computeConfluence([...results.filter((r) => r.coreId !== 'IA'), unverifiedIa], CORE_IDS, {});
    const iaRow = summary.rows.find((r) => r.coreId === 'IA');
    expect(iaRow?.neutralized).toBe(true);
    expect(iaRow?.neutralizationReason).toBe('STALE_CONFIG');
    expect(iaRow?.effectiveWeight).toBe(0);
  });

  it('evaluación de pares de cores combina únicamente los dos cores activos', () => {
    const pair: [CoreId, CoreId] = ['TECNICO', 'FUNDAMENTAL'];
    const summary = computeConfluence(results, pair, { TECNICO: 2, FUNDAMENTAL: 1 });
    expect(summary.state).toBe('EVALUABLE');
    expect(summary.evaluableCount).toBe(2);
    // (0.8 * 2 + 0.6 * 1) / 3 = 2.2 / 3 = 73.333%
    expect(summary.confluencePct).toBeCloseTo((2.2 / 3) * 100, 1);
  });

  it('evaluación completa de los siete cores pondera los siete sin omitir ninguno', () => {
    const summary = computeConfluence(results, CORE_IDS, {});
    expect(summary.state).toBe('EVALUABLE');
    expect(summary.evaluableCount).toBe(CORE_IDS.length);
    const sum = Object.values(baseScores).reduce((a, b) => a + b, 0);
    const avgPct = (sum / CORE_IDS.length) * 100;
    expect(summary.confluencePct).toBeCloseTo(avgPct, 1);
  });

  it('un core desactivado no aporta puntuación ni altera el cálculo', () => {
    const activeWithoutNews = analyticalCores.filter((id) => id !== 'NOTICIAS');
    const summary = computeConfluence(results, activeWithoutNews, {});
    expect(summary.evaluableCount).toBe(analyticalCores.length - 1);
    expect(summary.rows.find((r) => r.coreId === 'NOTICIAS')).toBeUndefined();
  });
});

describe('3. Modo 1: Gestión de 0 cores seleccionados', () => {
  it('deseleccionar todos los cores muestra aviso explícito y confluencia NO_EVALUABLE', async () => {
    const calls: CoreEvaluationRequest[] = [];
    const p = createMockProvider(calls);
    const loadMarket = async (s: string) => bundleFixture(s);

    wrap(<OpportunityScreenerMode1 loadMarket={loadMarket} provider={p} onSelectOpportunity={() => {}} />);

    // Desactivar todos los cores marcados usando sus checkboxes (Estrategia propia parte desmarcada: es opcional)
    for (const coreId of CORE_IDS) {
      const checkbox = within(screen.getByTestId(`core-${coreId}`)).getByRole('checkbox') as HTMLInputElement;
      if (checkbox.checked) fireEvent.click(checkbox);
    }

    // Debe mostrar la advertencia
    const zeroNotice = screen.getByTestId('zero-cores-notice');
    expect(zeroNotice.textContent).toContain('Elige al menos un análisis');
  });
});

describe('4. Modo 2: Configuración de cores antes de Evaluar e invocación exclusiva de activos', () => {
  it('permite cambiar cores antes de presionar «Evaluar» y solo invoca los cores habilitados', async () => {
    const calls: CoreEvaluationRequest[] = [];
    const p = createMockProvider(calls);
    const loadMarket = async (s: string) => bundleFixture(s);

    // autoLoad=false para probar explícitamente la selección previa a evaluar
    wrap(
      <AssetDetailMode2
        initialSymbol="NVDA"
        autoLoad={false}
        provider={p}
        loadMarket={loadMarket}
        initialEnabled={['TECNICO', 'INDICADORES', 'MONTE_CARLO']}
      />,
    );

    // El panel de confluencia y selección está presente antes de pulsar Evaluar
    expect(screen.getByTestId('confluence-panel')).toBeDefined();

    // Desactivar Monte Carlo antes de evaluar
    fireEvent.click(screen.getByLabelText('Activar Monte Carlo (PoP)'));

    // Presionar Evaluar
    fireEvent.click(screen.getByText('Evaluar'));

    await waitFor(() => expect(screen.getByTestId('confluence-pct')).toBeDefined(), { timeout: 15000 });
    expect(calls.length).toBe(1);
    // Solo deben haberse solicitado TECNICO e INDICADORES
    expect(calls[0]!.only).toEqual(['TECNICO', 'INDICADORES']);

    // Cores desactivados se rotulan como Desactivado en la rejilla
    expect(within(screen.getByTestId('card-MONTE_CARLO')).getByText('Desactivado')).toBeDefined();
    expect(within(screen.getByTestId('card-FUNDAMENTAL')).getByText('Desactivado')).toBeDefined();
  });
});

describe('5. Modo 3: Evaluación autónoma de cores y estricta separación de viabilidad de cartera', () => {
  it('ejecuta evaluación autónoma de cores para el ticker ingresado sin requerir Modo 1 o 2', async () => {
    const calls: CoreEvaluationRequest[] = [];
    const p = createMockProvider(calls);
    const loadMarket = async (s: string) => bundleFixture(s);

    wrap(
      <StrategyRecommenderMode3
        provider={p}
        loadMarket={loadMarket}
        initialEnabled={['TECNICO', 'FUNDAMENTAL']}
      />,
    );

    // Presionar Evaluar cores analíticos
    fireEvent.click(screen.getByText(/Evaluar cores analíticos/i));

    await waitFor(() => expect(screen.getByTestId('analysis-context')).toBeDefined(), { timeout: 15000 });
    expect(screen.getByTestId('analysis-confluence').textContent).toContain('Confluencia');
    expect(calls.length).toBe(1);
    expect(calls[0]!.symbol).toBe('AAPL');
    expect(calls[0]!.only).toEqual(['TECNICO', 'FUNDAMENTAL']);
  });

  it('cambiar de ticker en Modo 3 invalida la evaluación previa de cores', async () => {
    const calls: CoreEvaluationRequest[] = [];
    const p = createMockProvider(calls);
    const loadMarket = async (s: string) => bundleFixture(s);

    wrap(<StrategyRecommenderMode3 provider={p} loadMarket={loadMarket} />);

    fireEvent.click(screen.getByText(/Evaluar cores analíticos/i));
    await waitFor(() => expect(screen.getByTestId('analysis-context')).toBeDefined(), { timeout: 15000 });

    // Cambiar ticker
    fireEvent.change(screen.getByLabelText('Ticker'), { target: { value: 'MSFT' } });
    expect(screen.queryByTestId('analysis-context')).toBeNull();
  });

  it('Modo 3 UI integrada: discrimina NOT_PROVIDED frente a LOAD_ERROR sin emitir "Error ... null"', async () => {
    const calls: CoreEvaluationRequest[] = [];
    const p = createMockProvider(calls);
    const loadMarket = async (s: string) => bundleFixture(s);

    // 1. Omisión voluntaria: getCoreFeeds resuelve null (sin error de red)
    const spy = vi.spyOn(defaultApiClient, 'getCoreFeeds').mockResolvedValueOnce(null);

    const { unmount } = wrap(
      <StrategyRecommenderMode3
        provider={p}
        loadMarket={loadMarket}
        initialEnabled={['FUNDAMENTAL', 'NOTICIAS']}
      />,
    );

    fireEvent.click(screen.getByText(/Evaluar cores analíticos/i));
    await waitFor(() => expect(screen.getByTestId('analysis-context')).toBeDefined(), { timeout: 15000 });

    expect(calls.length).toBe(1);
    expect(calls[0]!.feedDiagnostics?.FUNDAMENTAL?.status).toBe('NOT_PROVIDED');
    expect(calls[0]!.feedDiagnostics?.FUNDAMENTAL?.message).toContain('El consumidor recibió null sin detalle');
    expect(calls[0]!.feedDiagnostics?.FUNDAMENTAL?.message).not.toContain('null sin detalle: null');

    unmount();

    // 2. Fallo real HTTP / red: getCoreFeeds rechaza con Error
    spy.mockRejectedValueOnce(new Error('503 Service Unavailable'));
    const calls2: CoreEvaluationRequest[] = [];
    const p2 = createMockProvider(calls2);

    wrap(
      <StrategyRecommenderMode3
        provider={p2}
        loadMarket={loadMarket}
        initialEnabled={['FUNDAMENTAL', 'NOTICIAS']}
      />,
    );

    fireEvent.click(screen.getByText(/Evaluar cores analíticos/i));
    await waitFor(() => expect(screen.getByTestId('analysis-context')).toBeDefined(), { timeout: 15000 });

    expect(calls2.length).toBe(1);
    expect(calls2[0]!.feedDiagnostics?.FUNDAMENTAL?.status).toBe('LOAD_ERROR');
    expect(calls2[0]!.feedDiagnostics?.FUNDAMENTAL?.message).toBe('Error de transporte/carga: 503 Service Unavailable');
    expect(calls2[0]!.feedDiagnostics?.FUNDAMENTAL?.message).not.toContain('Error de transporte/carga: null');
    expect(calls2[0]!.feedDiagnostics?.FUNDAMENTAL?.message).toBe('Error de transporte/carga: 503 Service Unavailable');
    expect(calls2[0]!.feedDiagnostics?.FUNDAMENTAL?.message).not.toContain('Error de transporte/carga: null');

    spy.mockRestore();
  });

  it('S-1: ApiClient.getCoreFeeds lanza Error ante HTTP !ok (ej. 503) y rechazo de red en fetch', async () => {
    const fetchSpy = vi.spyOn(globalThis, 'fetch');

    // 1. HTTP 503 con cuerpo JSON de error: lanza Error con el mensaje
    fetchSpy.mockResolvedValueOnce(new Response(JSON.stringify({ error: { message: '503 Service Unavailable' } }), {
      status: 503,
      headers: { 'Content-Type': 'application/json' },
    }));
    await expect(defaultApiClient.getCoreFeeds('AAPL')).rejects.toThrow('503 Service Unavailable');

    // 2. HTTP 500 sin cuerpo de error: lanza Error HTTP 500
    fetchSpy.mockResolvedValueOnce(new Response('', { status: 500 }));
    await expect(defaultApiClient.getCoreFeeds('AAPL')).rejects.toThrow('Error HTTP 500');

    // 3. Fallo de red (fetch rechaza): lanza Error con el mensaje original
    fetchSpy.mockRejectedValueOnce(new Error('fetch failed: network timeout'));
    await expect(defaultApiClient.getCoreFeeds('AAPL')).rejects.toThrow('fetch failed: network timeout');

    // 4. Éxito: HTTP 200 con status success retorna datos
    const mockData = { FUNDAMENTAL: { status: 'OK' } } as any;
    fetchSpy.mockResolvedValueOnce(new Response(JSON.stringify({ status: 'success', data: mockData }), {
      status: 200,
      headers: { 'Content-Type': 'application/json' },
    }));
    const res = await defaultApiClient.getCoreFeeds('AAPL');
    expect(res).toEqual(mockData);

    // 5. Respuesta sin data o no success: retorna null (omisión voluntaria, no error)
    fetchSpy.mockResolvedValueOnce(new Response(JSON.stringify({ status: 'empty' }), {
      status: 200,
      headers: { 'Content-Type': 'application/json' },
    }));
    const resEmpty = await defaultApiClient.getCoreFeeds('AAPL');
    expect(resEmpty).toBeNull();

    fetchSpy.mockRestore();
  });

  it('la viabilidad de cartera no es alterada por la confluencia de cores', () => {
    // Cartera con 0 acciones y 0 efectivo: CC y CSP deben ser no viables independientemente del score analítico
    const opp: Opportunity = {
      id: 'o-1', symbol: 'TEST', strategy: 'COVERED_CALL', optionSymbol: 'TEST_C', optionType: 'CALL', strike: 100,
      expirationDate: '2026-12-18', dte: 38, spot: 95, spotSource: 's', spotObservedAt: '2026-11-10T21:00:00.000Z',
      asOf: '2026-11-10T21:00:00.000Z', premium: 2, premiumNetUSD: 200, rocAnnualizedPct: 15, delta: 0.3, iv: 0.25,
      confluencePct: 100, confluenceState: 'EVALUABLE', confluenceLabel: 'Confluencia perfecta', popPct: 85,
      monteCarloStatus: 'PASS', finalist: true, contract: {} as never,
      results: CORE_IDS.map((id) => dto(id, 'PASS', 1.0, { symbol: 'TEST', strategy: 'COVERED_CALL', asOf: '2026-11-10T21:00:00.000Z' })),
    };

    wrap(
      <StrategyRecommenderMode3
        analysisContext={{ opportunity: opp, selection: { enabled: CORE_IDS, weights: {} } }}
      />,
    );

    // Cambiar a simulación educativa para probar con 0 acciones libres
    fireEvent.click(screen.getByRole('tab', { name: 'Simulación educativa' }));
    fireEvent.change(screen.getByLabelText('Acciones'), { target: { value: '0' } });
    fireEvent.change(screen.getByLabelText('Efectivo libre'), { target: { value: '0' } });
    fireEvent.click(screen.getByText('Evaluar cartera'));

    expect(screen.getByTestId('cc-card').textContent).toContain('BLOCKED');
  });

  it('Modo 3: respuestas antiguas o lentas no sobrescriben la sesión si el ticker o cuenta cambió (requestSeq/coreSeq)', async () => {
    let resolveSlowEvaluate: (res: CoreResultDTO[]) => void = () => {};
    const slowEvaluatePromise = new Promise<CoreResultDTO[]>((resolve) => {
      resolveSlowEvaluate = resolve;
    });

    const calls: CoreEvaluationRequest[] = [];
    const provider: ICoreEvaluationProvider = {
      id: 'SLOW_PROVIDER',
      evaluate: async (req) => {
        calls.push(req);
        if (req.symbol === 'SLOW') {
          return slowEvaluatePromise;
        }
        return [dto('TECNICO', 'PASS', 0.9, { symbol: req.symbol })];
      },
    };

    const loadMarket = async (s: string) => bundleFixture(s);
    wrap(<StrategyRecommenderMode3 provider={provider} loadMarket={loadMarket} initialEnabled={['TECNICO']} />);

    // Iniciar con ticker SLOW
    fireEvent.change(screen.getByLabelText('Ticker'), { target: { value: 'SLOW' } });
    fireEvent.click(screen.getByText(/Evaluar cores analíticos \(SLOW\)/i));

    // Esperar a que loadMarket resuelva y comience provider.evaluate para SLOW (que queda pendiente)
    await waitFor(() => expect(calls.length).toBe(1));
    expect(calls[0]!.symbol).toBe('SLOW');

    // El usuario cambia inmediatamente de ticker a FAST antes de que resuelva SLOW
    fireEvent.change(screen.getByLabelText('Ticker'), { target: { value: 'FAST' } });

    // Ahora resuelve la promesa rezagada de SLOW
    resolveSlowEvaluate([dto('TECNICO', 'PASS', 0.1, { symbol: 'SLOW' })]);
    await new Promise((r) => setTimeout(r, 20));

    // El resultado obsoleto de SLOW no debe aparecer ni reactivar loading
    expect(screen.queryByTestId('analysis-context')).toBeNull();
  });

  it('Modo 3: evaluación autónoma nueva prevalece sobre el análisis heredado de Modo 1/2 para el mismo símbolo', async () => {
    const inheritedOpp: Opportunity = {
      id: 'inherited-aapl', symbol: 'AAPL', strategy: 'CASH_SECURED_PUT', optionSymbol: 'AAPL_P', optionType: 'PUT',
      strike: 100, expirationDate: '2026-12-18', dte: 38, spot: 105, spotSource: 'TEST', spotObservedAt: '2026-11-10T21:00:00.000Z',
      asOf: '2026-11-10T21:00:00.000Z', premium: 2, premiumNetUSD: 200, rocAnnualizedPct: 15, delta: -0.25, iv: 0.3,
      confluencePct: 50.0, confluenceState: 'EVALUABLE', confluenceLabel: 'Confluencia media', popPct: null,
      monteCarloStatus: 'NOT_RUN', finalist: false, contract: null,
      results: [dto('TECNICO', 'PASS', 0.5, { symbol: 'AAPL', asOf: '2026-11-10T21:00:00.000Z' })],
    };

    // Proveedor que devuelve un resultado fresco del 95%
    const p: ICoreEvaluationProvider = {
      id: 'FRESH_PROVIDER',
      evaluate: async (req) => [dto('TECNICO', 'PASS', 0.95, { symbol: req.symbol, asOf: req.asOf })],
    };
    const loadMarket = async (s: string) => bundleFixture(s);

    wrap(
      <StrategyRecommenderMode3
        analysisContext={{ opportunity: inheritedOpp, selection: { enabled: ['TECNICO'], weights: {} } }}
        provider={p}
        loadMarket={loadMarket}
        initialEnabled={['TECNICO']}
      />,
    );

    // Inicialmente muestra la confluencia heredada (50.0%)
    expect(screen.getByTestId('analysis-confluence').textContent).toContain('50.0%');

    // Usuario pulsa evaluar cores analíticos
    fireEvent.click(screen.getByText(/Evaluar cores analíticos \(AAPL\)/i));

    // La evaluación nueva prevalece sobre la heredada
    await waitFor(() => {
      expect(screen.getByTestId('analysis-confluence').textContent).toContain('95.0%');
    });
  });

  it('Modo 1: activo sin cadena es evaluado con LocalCoreEvaluationProvider real cuando cores no requieren contrato (C-1)', async () => {
    const asOf = '2026-11-10T21:00:00.000Z';
    const noChainBundle: MarketBundle = {
      symbol: 'SPOTONLY',
      fetchedAt: asOf,
      spot: { price: 150, source: 'TEST', observedAt: asOf, priceBasis: 'LAST_TRADE', feed: 'TEST', tradeObservedAt: asOf, quoteObservedAt: null, capturedAt: asOf },
      candles: { bars: syntheticCandles(260, asOf, 150), timeframe: '1Day', source: 'ALPACA', asOf },
      chain: [], // Sin cadena de opciones en absoluto
      chainSource: 'TEST',
      errors: [],
    };

    const realProvider = new LocalCoreEvaluationProvider();

    // 1. En COVERED_CALL con TECNICO, el core evalúa resistencia sobre el spot sin requerir contrato de opción:
    const ccOutcome = await runStagedScan(
      ['SPOTONLY'],
      'COVERED_CALL',
      { ...DEFAULT_FILTERS, strategy: 'COVERED_CALL', minConfluencePct: 0, minAnnualizedPct: 15 },
      {
        loadMarket: async () => noChainBundle,
        provider: realProvider,
        selection: { enabled: ['TECNICO'], weights: {} },
        yieldToUi: async () => {},
        now: () => asOf,
        asOf,
      },
      () => {},
    );

    expect(ccOutcome.skipped).toHaveLength(0);
    expect(ccOutcome.opportunities).toHaveLength(1);
    const ccOpp = ccOutcome.opportunities[0]!;
    expect(ccOpp.contract).toBeNull();
    expect(ccOpp.optionSymbol).toBeNull();
    expect(ccOpp.results[0]!.coreId).toBe('TECNICO');
    expect(ccOpp.results[0]!.status).not.toBe('UNAVAILABLE');
    expect(ccOpp.confluenceState).toBe('EVALUABLE');

    // 2. En CASH_SECURED_PUT con INDICADORES, el core de indicadores evalúa velas/spot sin requerir contrato:
    const cspOutcome = await runStagedScan(
      ['SPOTONLY'],
      'CASH_SECURED_PUT',
      { ...DEFAULT_FILTERS, strategy: 'CASH_SECURED_PUT', minConfluencePct: 0, minAnnualizedPct: 15 },
      {
        loadMarket: async () => noChainBundle,
        provider: realProvider,
        selection: { enabled: ['INDICADORES'], weights: {} },
        yieldToUi: async () => {},
        now: () => asOf,
        asOf,
      },
      () => {},
    );

    expect(cspOutcome.skipped).toHaveLength(0);
    expect(cspOutcome.opportunities).toHaveLength(1);
    const cspOpp = cspOutcome.opportunities[0]!;
    expect(cspOpp.contract).toBeNull();
    expect(cspOpp.results[0]!.coreId).toBe('INDICADORES');
    expect(cspOpp.results[0]!.status).not.toBe('UNAVAILABLE');
    expect(cspOpp.confluenceState).toBe('EVALUABLE');

    // 3. C-1: En CASH_SECURED_PUT con TECNICO, el análisis de soporte exige intrínsecamente un strike:
    const cspTechOutcome = await runStagedScan(
      ['SPOTONLY'],
      'CASH_SECURED_PUT',
      { ...DEFAULT_FILTERS, strategy: 'CASH_SECURED_PUT', minConfluencePct: 0, minAnnualizedPct: 15 },
      {
        loadMarket: async () => noChainBundle,
        provider: realProvider,
        selection: { enabled: ['TECNICO'], weights: {} },
        yieldToUi: async () => {},
        now: () => asOf,
        asOf,
      },
      () => {},
    );
    // 3. H5: En CASH_SECURED_PUT con solo TECNICO, el activo sin cadena se preserva en opportunities con contract: null:
    expect(cspTechOutcome.skipped).toHaveLength(0);
    expect(cspTechOutcome.opportunities).toHaveLength(1);
    const cspTechOpp = cspTechOutcome.opportunities[0]!;
    expect(cspTechOpp.contract).toBeNull();
    expect(cspTechOpp.confluenceLabel).toBe('Sin contrato evaluable');
    expect(cspTechOpp.results[0]!.coreId).toBe('TECNICO');
  });

  it('Modo 3: LocalCoreEvaluationProvider real con ESTRATEGIA_PROPIA reporta UNAVAILABLE cuando faltan datos/evidencias de cuenta', async () => {
    const realProvider = new LocalCoreEvaluationProvider();
    const loadMarket = async (s: string) => bundleFixture(s);

    wrap(
      <StrategyRecommenderMode3
        provider={realProvider}
        loadMarket={loadMarket}
        initialEnabled={['ESTRATEGIA_PROPIA']}
        accountsOverride={[{ id: 'acc-1', alias: 'Mi Cuenta', broker: 'ALPACA' }]}
      />,
    );

    // En cuenta conectada sin saldo de broker evaluado, evaluar cores con ESTRATEGIA_PROPIA real
    fireEvent.click(screen.getByText(/Evaluar cores analíticos \(AAPL\)/i));

    await waitFor(() => expect(screen.getByTestId('analysis-context')).toBeDefined(), { timeout: 15000 });
    // LocalCoreEvaluationProvider ejecuta el plugin real y reporta NO EVALUABLE / UNAVAILABLE porque faltan observaciones de cuenta verificadas
    expect(screen.getByTestId('analysis-confluence').textContent).toContain('NO EVALUABLE');
  });

  it('Modo 3: LocalCoreEvaluationProvider real con ESTRATEGIA_PROPIA y evidencia educativa auténtica evalúa a través de reglas reales', async () => {
    const realProvider = new LocalCoreEvaluationProvider();
    const loadMarket = async (s: string) => bundleFixture(s);

    const asOf = '2026-10-26T21:00:00.000Z';
    const field = <T,>(value: T) => ({ value, source: 'USER_INPUT', observedAt: '2026-10-26T20:59:00.000Z' });
    const authenticEvidence = {
      snapshotId: 'D1B-EDUCATIONAL-SNAPSHOT',
      accountId: 'EDUCATIONAL_SIMULATION',
      symbol: 'AAPL',
      currency: 'USD' as const,
      origin: 'EDUCATIONAL_SIMULATION' as const,
      educationalAccepted: true,
      cashBasis: 'USER_INPUT' as const,
      availableCash: field(15000),
      willingToOwn: field(true),
      availableShares: field(100),
      averageCostPerShare: field(95),
    };

    wrap(
      <StrategyRecommenderMode3
        provider={realProvider}
        loadMarket={loadMarket}
        initialEnabled={['ESTRATEGIA_PROPIA']}
        accountEvidence={authenticEvidence}
        asOf={asOf}
        now={() => asOf}
      />,
    );

    fireEvent.click(screen.getByText(/Evaluar cores analíticos \(AAPL\)/i));

    await waitFor(() => expect(screen.getByTestId('analysis-context')).toBeDefined(), { timeout: 15000 });
    // Con evidencia válida, el core propio real evalúa produciendo confluencia numérica o diagnóstico según reglas cuantitativas reales
    expect(screen.getByTestId('analysis-confluence').textContent).toMatch(/(Confluencia \d+\.\d+%|NO EVALUABLE)/);
  });

  it('Modo 3: pesos editados en ConfluenceToggles recalculan de inmediato la confluencia mostrada sin bucles', async () => {
    const asOf = '2026-11-10T21:00:00.000Z';
    const p: ICoreEvaluationProvider = {
      id: 'WEIGHTS_PROVIDER',
      evaluate: async (req) => [
        dto('TECNICO', 'PASS', 1.0, { symbol: req.symbol, asOf: req.asOf }),
        dto('FUNDAMENTAL', 'FAIL', 0.0, { symbol: req.symbol, asOf: req.asOf }),
      ],
    };
    const loadMarket = async (s: string) => bundleFixture(s);

    wrap(
      <StrategyRecommenderMode3
        provider={p}
        loadMarket={loadMarket}
        initialEnabled={['TECNICO', 'FUNDAMENTAL']}
        asOf={asOf}
        now={() => asOf}
      />,
    );

    fireEvent.click(screen.getByText(/Evaluar cores analíticos \(AAPL\)/i));
    await waitFor(() => expect(screen.getByTestId('analysis-context')).toBeDefined(), { timeout: 15000 });

    // Pesos iniciales (1, 1): confluencia = 50.0%
    expect(screen.getByTestId('analysis-confluence').textContent).toContain('50.0%');

    // Abrir configuración de cores y cambiar peso de Análisis Técnico a 3
    fireEvent.click(screen.getByText('Configurar cores participantes…'));
    const techWeightInput = screen.getByLabelText(/Peso Soportes y resistencias/i);
    fireEvent.change(techWeightInput, { target: { value: '3' } });

    // Con pesos (3, 1), (1.0*3 + 0.0*1)/4 = 75.0%
    await waitFor(() => {
      expect(screen.getByTestId('analysis-confluence').textContent).toContain('75.0%');
    });
  });

  it('LocalCoreEvaluationProvider: no asume willingToOwn; la aceptación es informativa y no cambia el resultado ([EP-10] rev. 6)', async () => {
    const provider = new LocalCoreEvaluationProvider();

    const base = d1bCspRequest();
    const reqWithoutWilling: CoreEvaluationRequest = {
      ...base,
      accountEvidence: {
        ...base.accountEvidence!,
        willingToOwn: null,
      },
    };

    const resWithout = await provider.evaluate(reqWithoutWilling);
    expect(resWithout[0]!.coreId).toBe('ESTRATEGIA_PROPIA');
    const acceptance = resWithout[0]!.evidence.find((e) => e.metric === 'EP-10.willingToOwn');
    // Nunca se inventa: consta como NOT_PROVIDED, sin outcome, como condición de la orden.
    expect(acceptance).toMatchObject({ observedValue: 'NOT_PROVIDED', thresholdValue: 'ORDER_CONFIRMATION' });
    expect(acceptance && 'outcome' in acceptance).toBe(false);

    const reqWithWilling: CoreEvaluationRequest = {
      ...base,
      accountEvidence: {
        ...base.accountEvidence!,
        willingToOwn: { value: true, source: 'USER_INPUT', observedAt: base.asOf },
      },
    };

    const resWith = await provider.evaluate(reqWithWilling);
    expect(resWith[0]!.status).toBe(resWithout[0]!.status);
    expect(resWithout[0]!.status).toBe('PASS');
  });

  it('Modo 3: no pide aceptación de asignación en el análisis y el proveedor recibe willingToOwn null', async () => {
    const realProvider = new LocalCoreEvaluationProvider();
    const requests: CoreEvaluationRequest[] = [];
    const provider: ICoreEvaluationProvider = { id: realProvider.id, evaluate: (req) => { requests.push(req); return realProvider.evaluate(req); } };
    const loadMarket = async (s: string) => bundleFixture(s);
    const asOf = '2026-10-26T21:00:00.000Z';

    wrap(
      <StrategyRecommenderMode3
        provider={provider}
        loadMarket={loadMarket}
        initialEnabled={['ESTRATEGIA_PROPIA']}
        asOf={asOf}
        now={() => asOf}
      />,
    );

    fireEvent.click(screen.getByRole('tab', { name: 'Simulación educativa' }));
    fireEvent.change(screen.getByLabelText('Efectivo libre'), { target: { value: '25000' } });
    expect(screen.queryByRole('checkbox', { name: /Disposición a poseer|aceptación de asignación/i })).toBeNull();
    expect(screen.getByTestId('mode3-ep10-order-confirmation').textContent).toContain('es una condición de la orden');

    fireEvent.click(screen.getByText(/Evaluar cores analíticos \(AAPL\)/i));
    await waitFor(() => expect(screen.getByTestId('analysis-context')).toBeDefined(), { timeout: 15000 });
    const own = requests.filter((r) => r.only?.includes('ESTRATEGIA_PROPIA') ?? true);
    expect(own.length).toBeGreaterThan(0);
    for (const r of own) expect(r.accountEvidence?.willingToOwn ?? null).toBeNull();
  });

  it('Modo 3: alterar entradas de cuenta educativa invalida la evaluación previa de cores', async () => {
    const realProvider = new LocalCoreEvaluationProvider();
    const loadMarket = async (s: string) => bundleFixture(s);
    const asOf = '2026-10-26T21:00:00.000Z';

    wrap(
      <StrategyRecommenderMode3
        provider={realProvider}
        loadMarket={loadMarket}
        initialEnabled={['ESTRATEGIA_PROPIA']}
        asOf={asOf}
        now={() => asOf}
      />,
    );

    fireEvent.click(screen.getByRole('tab', { name: 'Simulación educativa' }));
    fireEvent.change(screen.getByLabelText('Efectivo libre'), { target: { value: '25000' } });

    fireEvent.click(screen.getByText(/Evaluar cores analíticos \(AAPL\)/i));
    await waitFor(() => expect(screen.getByTestId('analysis-context')).toBeDefined(), { timeout: 15000 });

    // Modificar el saldo en efectivo invalida la evaluación vigente (no hay aceptación en el análisis que retirar)
    fireEvent.change(screen.getByLabelText('Efectivo libre'), { target: { value: '1000' } });
    expect(screen.queryByTestId('analysis-context')).toBeNull();
  });

  it('Modo 1 y Ranking: activo sin cadena conserva estado explícito nulo (no ceros numéricos) y se ordena al final por RoC', async () => {
    const asOf = '2026-11-10T21:00:00.000Z';
    const noChainBundle: MarketBundle = {
      symbol: 'NOCHAIN',
      fetchedAt: asOf,
      spot: { price: 100, source: 'TEST', observedAt: asOf, priceBasis: 'LAST_TRADE', feed: 'TEST', tradeObservedAt: asOf, quoteObservedAt: null, capturedAt: asOf },
      candles: { bars: syntheticCandles(260, asOf, 100), timeframe: '1Day', source: 'ALPACA', asOf },
      chain: [],
      chainSource: 'TEST',
      errors: [],
    };
    const withChainBundle: MarketBundle = {
      ...bundleFixture('WITHCHAIN'),
      chain: [mockRow(105, 0.25, 38, 'CALL')],
    };

    const p: ICoreEvaluationProvider = {
      id: 'TECH_PROVIDER',
      evaluate: async (req) => [dto('TECNICO', 'PASS', req.symbol === 'NOCHAIN' ? 0.9 : 0.6, { symbol: req.symbol, strategy: req.strategy, asOf: req.asOf })],
    };

    const outcome = await runStagedScan(
      ['NOCHAIN', 'WITHCHAIN'],
      'COVERED_CALL',
      { ...DEFAULT_FILTERS, strategy: 'COVERED_CALL', minConfluencePct: 0, minAnnualizedPct: 0 },
      {
        loadMarket: async (s) => (s === 'NOCHAIN' ? noChainBundle : withChainBundle),
        provider: p,
        selection: { enabled: ['TECNICO'], weights: {} },
        yieldToUi: async () => {},
        now: () => asOf,
        asOf,
      },
      () => {},
    );

    const noChainOpp = outcome.opportunities.find((o) => o.symbol === 'NOCHAIN')!;
    const withChainOpp = outcome.opportunities.find((o) => o.symbol === 'WITHCHAIN')!;

    // Distinción estricta de ausencia de contrato vs valor financiero 0:
    expect(noChainOpp.contract).toBeNull();
    expect(noChainOpp.optionSymbol).toBeNull();
    expect(noChainOpp.strike).toBeNull();
    expect(noChainOpp.premium).toBeNull();
    expect(noChainOpp.premiumNetUSD).toBeNull();
    expect(noChainOpp.rocAnnualizedPct).toBeNull();
    expect(noChainOpp.dte).toBeNull();
    expect(noChainOpp.delta).toBeNull();
    expect(noChainOpp.iv).toBeNull();

    // El activo con contrato sí tiene valores numéricos definidos:
    expect(withChainOpp.contract).not.toBeNull();
    expect(withChainOpp.rocAnnualizedPct).toBeGreaterThan(0);

    // Orden por confluencia: NOCHAIN (90%) va primero porque TECNICO en COVERED_CALL no requiere contrato
    const rankedByConfluence = rankOpportunities(outcome.opportunities, { enabled: ['TECNICO'], weights: {} }, 'confluence', {
      ...DEFAULT_FILTERS,
      strategy: 'COVERED_CALL',
      minConfluencePct: 0,
      minAnnualizedPct: 0,
    });
    expect(rankedByConfluence.ranked[0]!.opportunity.symbol).toBe('NOCHAIN');

    // Orden por RoC: NOCHAIN (roc === null) se coloca al final (nulos al final), nunca falsamente clasificado como 0%
    const rankedByRoc = rankOpportunities(outcome.opportunities, { enabled: ['TECNICO'], weights: {} }, 'roc', {
      ...DEFAULT_FILTERS,
      strategy: 'COVERED_CALL',
      minConfluencePct: 0,
      minAnnualizedPct: 0,
    });
    expect(rankedByRoc.ranked[0]!.opportunity.symbol).toBe('WITHCHAIN');
    expect(rankedByRoc.ranked[1]!.opportunity.symbol).toBe('NOCHAIN');
  });

  it('W-1 y S-3: filtro minAnnualizedPct se desacopla cuando cores no requieren opción, y filas sin contrato pasan a notEvaluable si sí se requiere opción', () => {
    const lowRocOpp: Opportunity = {
      id: 'LOWROC-OPT',
      symbol: 'LOWROC',
      strategy: 'CASH_SECURED_PUT',
      optionSymbol: 'LOWROC261125P00095000',
      optionType: 'PUT',
      strike: 95,
      expirationDate: '2026-11-25',
      dte: 30,
      spot: 100,
      spotSource: 'TEST',
      spotObservedAt: '2026-10-26T21:00:00.000Z',
      asOf: '2026-10-26T21:00:00.000Z',
      premium: 0.1,
      premiumNetUSD: 10,
      contract: { symbol: 'LOWROC261125P00095000', optionType: 'PUT', strike: 95, expirationDate: '2026-11-25', bid: 0.05, ask: 0.15, mid: 0.1, iv: 0.2, delta: -0.2, source: 'TEST', observedAt: '2026-10-26T21:00:00.000Z' },
      delta: -0.2,
      iv: 0.2,
      rocAnnualizedPct: 1.0, // Muy bajo RoC (1%), menor que minAnnualizedPct (15%)
      popPct: null,
      results: [
        dto('INDICADORES', 'PASS', 0.8, { symbol: 'LOWROC', strategy: 'CASH_SECURED_PUT', asOf: '2026-10-26T21:00:00.000Z' }),
        dto('ESTRATEGIA_PROPIA', 'PASS', 0.8, { symbol: 'LOWROC', strategy: 'CASH_SECURED_PUT', asOf: '2026-10-26T21:00:00.000Z' }),
      ],
      confluencePct: 80,
      confluenceState: 'EVALUABLE',
      confluenceLabel: 'Favorable',
      monteCarloStatus: 'NOT_RUN',
      finalist: false,
    };

    const noChainOpp: Opportunity = {
      id: 'NOCHAIN-SIN_CONTRATO',
      symbol: 'NOCHAIN',
      strategy: 'CASH_SECURED_PUT',
      optionSymbol: null,
      optionType: 'PUT',
      strike: null,
      expirationDate: null,
      dte: null,
      spot: 100,
      spotSource: 'TEST',
      spotObservedAt: '2026-10-26T21:00:00.000Z',
      asOf: '2026-10-26T21:00:00.000Z',
      premium: null,
      premiumNetUSD: null,
      contract: null,
      delta: null,
      iv: null,
      rocAnnualizedPct: null,
      popPct: null,
      results: [
        dto('INDICADORES', 'PASS', 0.85, { symbol: 'NOCHAIN', strategy: 'CASH_SECURED_PUT', asOf: '2026-10-26T21:00:00.000Z' }),
        dto('ESTRATEGIA_PROPIA', 'UNAVAILABLE', 0, { symbol: 'NOCHAIN', strategy: 'CASH_SECURED_PUT', asOf: '2026-10-26T21:00:00.000Z' }),
      ],
      confluencePct: 85,
      confluenceState: 'EVALUABLE',
      confluenceLabel: 'Favorable',
      monteCarloStatus: 'NOT_RUN',
      finalist: false,
    };

    // Caso A: Selección solo INDICADORES (no requiere opción en CSP):
    // Ni LOWROC (1%) ni NOCHAIN (roc null) son descartados por minAnnualizedPct: 15%
    const indicatorsSelection: CoreSelection = { enabled: ['INDICADORES'], weights: {} };
    const rankedNoOptionReq = rankOpportunities(
      [lowRocOpp, noChainOpp],
      indicatorsSelection,
      'confluence',
      { ...DEFAULT_FILTERS, strategy: 'CASH_SECURED_PUT', minAnnualizedPct: 15 },
    );
    expect(rankedNoOptionReq.ranked).toHaveLength(2);
    expect(rankedNoOptionReq.ranked.map((r) => r.opportunity.symbol)).toEqual(['NOCHAIN', 'LOWROC']);

    // Caso B: Selección ESTRATEGIA_PROPIA (requiere opción):
    // 1. LOWROC (1%) es descartado por tener RoC < 15%
    // 2. NOCHAIN (sin contrato) no se descarta en el filtro de rentabilidad, sino que pasa a notEvaluable (S-3)
    const strategyPropiaSelection: CoreSelection = { enabled: ['ESTRATEGIA_PROPIA'], weights: {} };
    const rankedWithOptionReq = rankOpportunities(
      [lowRocOpp, noChainOpp],
      strategyPropiaSelection,
      'confluence',
      { ...DEFAULT_FILTERS, strategy: 'CASH_SECURED_PUT', minAnnualizedPct: 15 },
    );
    expect(rankedWithOptionReq.ranked).toHaveLength(0);
    expect(rankedWithOptionReq.notEvaluable).toHaveLength(1);
    expect(rankedWithOptionReq.notEvaluable[0]!.opportunity.symbol).toBe('NOCHAIN');
    expect(rankedWithOptionReq.notEvaluable[0]!.summary.state).toBe('NO_EVALUABLE');
  });

  it('W-2: LocalCoreEvaluationProvider real confirma aislamiento de cada core (solo vs conjunto) y semántica con/sin opción', async () => {
    const realProvider = new LocalCoreEvaluationProvider();

    // 1. Para cada uno de los cores analíticos en CSP: evaluar solo vs conjunto
    const analyticalCores = CORE_IDS.filter((id) => id !== 'IA');
    for (const coreId of analyticalCores) {
      const singleReq = d1bCspRequest({ only: [coreId] });
      const fullReq = d1bCspRequest({ only: CORE_IDS });

      const [singleRes] = await realProvider.evaluate(singleReq);
      const fullResults = await realProvider.evaluate(fullReq);
      const fullRes = fullResults.find((r) => r.coreId === coreId);

      expect(singleRes, `Core ${coreId} debe evaluarse individualmente`).toBeDefined();
      expect(fullRes, `Core ${coreId} debe estar presente en evaluación completa`).toBeDefined();

      // Mismo estado, score, confianza y señal:
      expect(singleRes!.status).toBe(fullRes!.status);
      expect(singleRes!.score).toBe(fullRes!.score);
      expect(singleRes!.confidence).toBe(fullRes!.confidence);
      expect(singleRes!.signal).toBe(fullRes!.signal);
    }

    // 1b. IA es un core de síntesis dependiente de los cores analíticos (D05 / W-11):
    // Evaluado en aislamiento absoluto (0 analíticos activos) debe ser UNAVAILABLE con justificación explícita.
    // Evaluado en conjunto con los cores analíticos, sintetiza los resultados analíticos.
    const singleIaReq = d1bCspRequest({ only: ['IA'] });
    const [singleIaRes] = await realProvider.evaluate(singleIaReq);
    expect(singleIaRes, 'Core IA debe evaluarse individualmente').toBeDefined();
    expect(singleIaRes!.status).toBe('UNAVAILABLE');
    expect(singleIaRes!.score).toBe(0);
    expect(singleIaRes!.explanation).toContain('analítico');

    const fullReq = d1bCspRequest({ only: CORE_IDS });
    const fullResults = await realProvider.evaluate(fullReq);
    const fullIaRes = fullResults.find((r) => r.coreId === 'IA');
    expect(fullIaRes, 'Core IA debe estar presente en evaluación completa').toBeDefined();
    expect(fullIaRes!.status).toBe('DEGRADED');

    // 2. Evaluación sin opción (option: null):
    const noOptionCspReq = d1bCspRequest({
      option: null,
      only: ['ESTRATEGIA_PROPIA', 'INSTITUCIONAL', 'MONTE_CARLO', 'TECNICO', 'INDICADORES'],
      candles: { bars: syntheticCandles(260, '2026-10-26T21:00:00.000Z', 105), timeframe: '1Hour', source: 'ALPACA', asOf: '2026-10-26T21:00:00.000Z' },
    });
    if (noOptionCspReq.supplementary?.TECNICO) {
      delete (noOptionCspReq.supplementary.TECNICO as any).technicalInput.strike;
      delete (noOptionCspReq.supplementary.TECNICO as any).technicalInput.contractRef;
    }
    const noOptionResults = await realProvider.evaluate(noOptionCspReq);
    const byId = new Map(noOptionResults.map((r) => [r.coreId, r]));

    // ESTRATEGIA_PROPIA, INSTITUCIONAL, MONTE_CARLO -> UNAVAILABLE sin opción
    expect(byId.get('ESTRATEGIA_PROPIA')?.status).toBe('UNAVAILABLE');
    expect(byId.get('INSTITUCIONAL')?.status).toBe('UNAVAILABLE');
    expect(byId.get('MONTE_CARLO')?.status).toBe('UNAVAILABLE');

    // C-1: TECNICO en CSP -> UNAVAILABLE sin contrato/strike
    expect(byId.get('TECNICO')?.status).toBe('UNAVAILABLE');

    // INDICADORES -> evalúa con velas cerradas suficientes sin contrato
    expect(byId.get('INDICADORES')?.status).not.toBe('UNAVAILABLE');

    // 3. TECNICO en COVERED_CALL con opción null evalúa resistencia sobre el spot sin requerir strike
    const ccNoOptionReq = d1bCcRequest({
      option: null,
      only: ['TECNICO'],
    });
    if (ccNoOptionReq.supplementary?.TECNICO) {
      delete (ccNoOptionReq.supplementary.TECNICO as any).technicalInput.strike;
      delete (ccNoOptionReq.supplementary.TECNICO as any).technicalInput.contractRef;
    }
    const [ccTechRes] = await realProvider.evaluate(ccNoOptionReq);
    expect(ccTechRes?.status).not.toBe('UNAVAILABLE');
  });

  it('W-5: Modo 3 prioriza y evalúa el contrato introducido por el usuario cuando coincide en la cadena y lo rotula en la UI', async () => {
    const asOf = '2026-11-10T21:00:00.000Z';
    const chain = [
      mockRow(100, -0.25, 38, 'PUT'),
      {
        ...mockRow(105, -0.30, 38, 'PUT'),
        symbol: 'AAPL261218P00105000',
        strike: 105,
      },
    ];

    const bundle: MarketBundle = {
      ...bundleFixture('AAPL'),
      fetchedAt: asOf,
      spot: { price: 110, source: 'TEST', observedAt: asOf, priceBasis: 'LAST_TRADE', feed: 'TEST', tradeObservedAt: asOf, quoteObservedAt: null, capturedAt: asOf },
      chain,
    };

    let evaluatedReq: CoreEvaluationRequest | null = null;
    const provider: ICoreEvaluationProvider = {
      id: 'MOCK_W5',
      evaluate: async (req) => {
        evaluatedReq = req;
        return [dto('TECNICO', 'PASS', 0.85, { symbol: req.symbol, asOf: req.asOf })];
      },
    };

    wrap(
      <StrategyRecommenderMode3
        analysisContext={null}
        account={null}
        accountEvidence={null}
        loadMarket={async () => bundle}
        provider={provider}
        now={() => asOf}
        asOf={asOf}
      />
    );

    // El usuario introduce strike 105 en el formulario (en lugar de aceptar el auto-seleccionado 100)
    const cspStrikeInput = screen.getByLabelText(/Strike CSP/i);
    fireEvent.change(cspStrikeInput, { target: { value: '105' } });

    // Ejecutar evaluación de cores
    fireEvent.click(screen.getByText(/Evaluar cores analíticos \(AAPL\)/i));

    await waitFor(() => expect(screen.getByTestId('analysis-context')).toBeDefined(), { timeout: 15000 });

    // Verifica que el contrato evaluado fue el de strike 105 introducido por el usuario:
    expect(evaluatedReq).not.toBeNull();
    expect(evaluatedReq!.option?.strike).toBe(105);
    expect(evaluatedReq!.option?.symbol).toBe('AAPL261218P00105000');

    // Verifica el rotulado explícito en la UI (data-testid="analysis-contract"):
    const contractLabel = screen.getByTestId('analysis-contract');
    expect(contractLabel.textContent).toContain('AAPL261218P00105000');
    expect(contractLabel.textContent).toContain('Strike $105');
  });

  it('W-N1: modificar el vencimiento invalida la evaluación analítica vigente de inmediato y reevaluar usa el nuevo vencimiento', async () => {
    const asOf = '2026-11-10T21:00:00.000Z';
    const rowA = mockRow(100, -0.25, 10, 'PUT'); // Vto 2026-11-20
    const rowB = mockRow(100, -0.25, 38, 'PUT'); // Vto 2026-12-18
    const bundle: MarketBundle = {
      ...bundleFixture('AAPL'),
      fetchedAt: asOf,
      spot: { price: 110, source: 'TEST', observedAt: asOf, priceBasis: 'LAST_TRADE', feed: 'TEST', tradeObservedAt: asOf, quoteObservedAt: null, capturedAt: asOf },
      chain: [rowA, rowB],
    };

    let lastReq: CoreEvaluationRequest | null = null;
    const provider: ICoreEvaluationProvider = {
      id: 'MOCK_WN1',
      evaluate: async (req) => {
        lastReq = req;
        return [dto('TECNICO', 'PASS', 0.85, { symbol: req.symbol, asOf: req.asOf })];
      },
    };

    wrap(
      <StrategyRecommenderMode3
        analysisContext={null}
        account={null}
        accountEvidence={null}
        loadMarket={async () => bundle}
        provider={provider}
        now={() => asOf}
        asOf={asOf}
      />
    );

    const expInput = screen.getByLabelText(/Vencimiento/i);
    fireEvent.change(expInput, { target: { value: rowA.expiration } });

    // 1. Evaluar con Vencimiento A:
    fireEvent.click(screen.getByText(/Evaluar cores analíticos \(AAPL\)/i));
    await waitFor(() => expect(screen.getByTestId('analysis-context')).toBeDefined(), { timeout: 15000 });
    expect(screen.getByTestId('analysis-contract').textContent).toContain(rowA.expiration);
    expect((lastReq as CoreEvaluationRequest | null)?.option?.expirationDate).toBe(rowA.expiration);

    // 2. Modificar vencimiento a B invalida inmediatamente el análisis previo (desaparece de la UI):
    fireEvent.change(expInput, { target: { value: rowB.expiration } });
    expect(screen.queryByTestId('analysis-context')).toBeNull();

    // 3. Reevaluar calcula y rotula el nuevo vencimiento B:
    fireEvent.click(screen.getByText(/Evaluar cores analíticos \(AAPL\)/i));
    await waitFor(() => expect(screen.getByTestId('analysis-context')).toBeDefined(), { timeout: 15000 });
    expect(screen.getByTestId('analysis-contract').textContent).toContain(rowB.expiration);
    expect((lastReq as CoreEvaluationRequest | null)?.option?.expirationDate).toBe(rowB.expiration);
  });

  it('S-N2 / W-N3: Modo 3 prioriza candidatos cuando el usuario introduce solo vencimiento y elimina sustitución silenciosa ante contratos inoperables', async () => {
    const asOf = '2026-11-10T21:00:00.000Z';
    const rowA = mockRow(100, -0.25, 10, 'PUT'); // Vto 2026-11-20
    const rowB = mockRow(100, -0.25, 38, 'PUT'); // Vto 2026-12-18
    const rowBroken = {
      ...mockRow(105, -0.30, 38, 'PUT'),
      mid: 0, // Inoperable: prima cero
      iv: 0,
    };
    const bundle: MarketBundle = {
      ...bundleFixture('AAPL'),
      fetchedAt: asOf,
      spot: { price: 110, source: 'TEST', observedAt: asOf, priceBasis: 'LAST_TRADE', feed: 'TEST', tradeObservedAt: asOf, quoteObservedAt: null, capturedAt: asOf },
      chain: [rowA, rowB, rowBroken],
    };

    let lastReq: CoreEvaluationRequest | null = null;
    const provider: ICoreEvaluationProvider = {
      id: 'MOCK_SN2_WN3',
      evaluate: async (req) => {
        lastReq = req;
        return [dto('TECNICO', 'PASS', 0.85, { symbol: req.symbol, asOf: req.asOf })];
      },
    };

    wrap(
      <StrategyRecommenderMode3
        analysisContext={null}
        account={null}
        accountEvidence={null}
        loadMarket={async () => bundle}
        provider={provider}
        now={() => asOf}
        asOf={asOf}
      />
    );

    // Caso 1: Solo introduce vencimiento (sin strike)
    const expInput = screen.getByLabelText(/Vencimiento/i);
    fireEvent.change(expInput, { target: { value: rowB.expiration } });

    fireEvent.click(screen.getByText(/Evaluar cores analíticos \(AAPL\)/i));
    await waitFor(() => expect(screen.getByTestId('analysis-context')).toBeDefined(), { timeout: 15000 });
    // Prioriza el contrato correspondiente a la fecha indicada:
    expect((lastReq as CoreEvaluationRequest | null)?.option?.expirationDate).toBe(rowB.expiration);

    // Caso 2 (W-N3): Parámetros explícitos (strike 105 + fecha 2026-12-18) inoperables (mid: 0)
    // NO deben sustituirse silenciosamente por rowB (strike 100): req.option debe ser null y exhibir aviso
    const cspStrikeInput = screen.getByLabelText(/Strike CSP/i);
    fireEvent.change(cspStrikeInput, { target: { value: '105' } });

    fireEvent.click(screen.getByText(/Evaluar cores analíticos \(AAPL\)/i));
    await waitFor(() => expect(screen.getByTestId('analysis-context')).toBeDefined(), { timeout: 15000 });

    expect((lastReq as CoreEvaluationRequest | null)?.option).toBeNull();
    const contractEl = screen.getByTestId('analysis-contract');
    expect(contractEl.textContent).toContain('Sin coincidencia operable para el contrato solicitado (Strike $105, Vto 2026-12-18)');
    expect(contractEl.textContent).toContain('evaluación cuantitativa sobre subyacente sin sustitución de contrato');
  });

  it('W-N3: vencimiento explícito sin filas coincidentes no sustituye silenciosamente por otro vencimiento disponible en cadena', async () => {
    const asOf = '2026-11-10T21:00:00.000Z';
    const rowA = mockRow(100, -0.25, 10, 'PUT'); // Vto 2026-11-20
    const rowB = mockRow(100, -0.25, 38, 'PUT'); // Vto 2026-12-18
    const bundle: MarketBundle = {
      ...bundleFixture('AAPL'),
      fetchedAt: asOf,
      spot: { price: 110, source: 'TEST', observedAt: asOf, priceBasis: 'LAST_TRADE', feed: 'TEST', tradeObservedAt: asOf, quoteObservedAt: null, capturedAt: asOf },
      chain: [rowA, rowB],
    };

    let lastReq: CoreEvaluationRequest | null = null;
    const provider: ICoreEvaluationProvider = {
      id: 'MOCK_WN3_EXP',
      evaluate: async (req) => {
        lastReq = req;
        return [dto('TECNICO', 'PASS', 0.85, { symbol: req.symbol, asOf: req.asOf })];
      },
    };

    wrap(
      <StrategyRecommenderMode3
        analysisContext={null}
        account={null}
        accountEvidence={null}
        loadMarket={async () => bundle}
        provider={provider}
        now={() => asOf}
        asOf={asOf}
      />
    );

    // Usuario introduce vencimiento inexistente en la cadena:
    const expInput = screen.getByLabelText(/Vencimiento/i);
    fireEvent.change(expInput, { target: { value: '2026-12-31' } });

    fireEvent.click(screen.getByText(/Evaluar cores analíticos \(AAPL\)/i));
    await waitFor(() => expect(screen.getByTestId('analysis-context')).toBeDefined(), { timeout: 15000 });

    // No debe sustituirse por rowA o rowB: req.option es null
    expect((lastReq as CoreEvaluationRequest | null)?.option).toBeNull();
    const contractEl = screen.getByTestId('analysis-contract');
    expect(contractEl.textContent).toContain('Sin coincidencia operable para el contrato solicitado (Vto 2026-12-31)');
    expect(contractEl.textContent).toContain('evaluación cuantitativa sobre subyacente sin sustitución de contrato');
  });

  it('W-N3: strike explícito sin coincidencia en cadena no sustituye silenciosamente por contratos con otro strike', async () => {
    const asOf = '2026-11-10T21:00:00.000Z';
    const rowA = mockRow(100, -0.25, 10, 'PUT');
    const rowB = mockRow(105, -0.25, 38, 'PUT');
    const bundle: MarketBundle = {
      ...bundleFixture('AAPL'),
      fetchedAt: asOf,
      spot: { price: 110, source: 'TEST', observedAt: asOf, priceBasis: 'LAST_TRADE', feed: 'TEST', tradeObservedAt: asOf, quoteObservedAt: null, capturedAt: asOf },
      chain: [rowA, rowB],
    };

    let lastReq: CoreEvaluationRequest | null = null;
    const provider: ICoreEvaluationProvider = {
      id: 'MOCK_WN3_STRIKE',
      evaluate: async (req) => {
        lastReq = req;
        return [dto('TECNICO', 'PASS', 0.85, { symbol: req.symbol, asOf: req.asOf })];
      },
    };

    wrap(
      <StrategyRecommenderMode3
        analysisContext={null}
        account={null}
        accountEvidence={null}
        loadMarket={async () => bundle}
        provider={provider}
        now={() => asOf}
        asOf={asOf}
      />
    );

    // Usuario introduce strike 150 (inexistente en cadena):
    const cspStrikeInput = screen.getByLabelText(/Strike CSP/i);
    fireEvent.change(cspStrikeInput, { target: { value: '150' } });

    fireEvent.click(screen.getByText(/Evaluar cores analíticos \(AAPL\)/i));
    await waitFor(() => expect(screen.getByTestId('analysis-context')).toBeDefined(), { timeout: 15000 });

    // No debe sustituirse por 100 ni 105: req.option es null
    expect((lastReq as CoreEvaluationRequest | null)?.option).toBeNull();
    const contractEl = screen.getByTestId('analysis-contract');
    expect(contractEl.textContent).toContain('Sin coincidencia operable para el contrato solicitado (Strike $150)');
    expect(contractEl.textContent).toContain('evaluación cuantitativa sobre subyacente sin sustitución de contrato');
  });

  it('W-N3: sin filtros de usuario se preserva selección automática óptima de contrato operable', async () => {
    const asOf = '2026-11-10T21:00:00.000Z';
    const rowA = mockRow(100, -0.25, 10, 'PUT'); // DTE 10 (fuera de banda óptima 30-45)
    const rowB = mockRow(100, -0.25, 38, 'PUT'); // DTE 38 (en banda óptima)
    const bundle: MarketBundle = {
      ...bundleFixture('AAPL'),
      fetchedAt: asOf,
      spot: { price: 110, source: 'TEST', observedAt: asOf, priceBasis: 'LAST_TRADE', feed: 'TEST', tradeObservedAt: asOf, quoteObservedAt: null, capturedAt: asOf },
      chain: [rowA, rowB],
    };

    let lastReq: CoreEvaluationRequest | null = null;
    const provider: ICoreEvaluationProvider = {
      id: 'MOCK_WN3_AUTO',
      evaluate: async (req) => {
        lastReq = req;
        return [dto('TECNICO', 'PASS', 0.85, { symbol: req.symbol, asOf: req.asOf })];
      },
    };

    wrap(
      <StrategyRecommenderMode3
        analysisContext={null}
        account={null}
        accountEvidence={null}
        loadMarket={async () => bundle}
        provider={provider}
        now={() => asOf}
        asOf={asOf}
      />
    );

    // Sin introducir strike ni vencimiento en el formulario
    fireEvent.click(screen.getByText(/Evaluar cores analíticos \(AAPL\)/i));
    await waitFor(() => expect(screen.getByTestId('analysis-context')).toBeDefined(), { timeout: 15000 });

    // Se autoselecciona el contrato óptimo (rowB, DTE 38):
    expect((lastReq as CoreEvaluationRequest | null)?.option?.symbol).toBe(rowB.symbol);
    expect(screen.getByTestId('analysis-contract').textContent).toContain(`Contrato evaluado: ${rowB.symbol}`);
  });

  it('W-1 Modo 2: contrato solicitado desde screener ausente en la cadena no es sustituido silenciosamente', async () => {
    const asOf = '2026-11-10T21:00:00.000Z';
    const rowInChain = { ...mockRow(100, -0.25, 38, 'PUT'), symbol: 'AAPL261218P00100000' };
    const bundle: MarketBundle = {
      ...bundleFixture('AAPL'),
      fetchedAt: asOf,
      spot: { price: 110, source: 'TEST', observedAt: asOf, priceBasis: 'LAST_TRADE', feed: 'TEST', tradeObservedAt: asOf, quoteObservedAt: null, capturedAt: asOf },
      chain: [rowInChain],
    };

    let lastReq: CoreEvaluationRequest | null = null;
    const realProvider = new LocalCoreEvaluationProvider();
    const spyProvider: ICoreEvaluationProvider = {
      id: 'SPY_MODE2',
      evaluate: async (req) => {
        lastReq = req;
        return realProvider.evaluate(req);
      },
    };

    const requestedOpportunity: Opportunity = {
      id: 'opp-gone',
      symbol: 'AAPL',
      strategy: 'CASH_SECURED_PUT',
      optionSymbol: 'AAPL261218P00099999', // Contrato que ya no existe en la cadena
      optionType: 'PUT',
      strike: 99.99,
      expirationDate: '2026-12-18',
      dte: 38,
      spot: 110,
      spotSource: 'TEST',
      spotObservedAt: asOf,
      asOf,
      premium: 2,
      premiumNetUSD: 200,
      rocAnnualizedPct: 15,
      delta: -0.25,
      iv: 0.25,
      confluencePct: 80,
      confluenceState: 'EVALUABLE',
      confluenceLabel: 'Favorable',
      popPct: 75,
      monteCarloStatus: 'PASS',
      finalist: false,
      contract: {} as never,
      results: [],
    };

    wrap(
      <AssetDetailMode2
        initialOpportunity={requestedOpportunity}
        initialEnabled={['INDICADORES', 'MONTE_CARLO']}
        loadMarket={async () => bundle}
        provider={spyProvider}
        now={() => asOf}
        asOf={asOf}
      />
    );

    await waitFor(() => expect(screen.getByTestId('mode2-cutoff')).toBeDefined(), { timeout: 15000 });

    // 1. Verificación en la solicitud al provider: req.option es estrictamente null (sin sustitución por rowInChain)
    expect(lastReq).not.toBeNull();
    expect((lastReq as CoreEvaluationRequest | null)?.option).toBeNull();

    // 2. Verificación en la UI: aviso explícito de contrato ausente sin sustitución
    expect(screen.getByTestId('mode2-contract-notice').textContent).toContain(
      'El contrato solicitado (AAPL261218P00099999) ya no está en la cadena; sin sustitución'
    );
    expect(screen.queryByTestId('mode2-evaluated-contract')).toBeNull();

    // 3. Verificación de la insignia: no coexiste engañosamente como evaluado
    expect(screen.getByTestId('screener-badge').textContent).toContain('sin coincidencia operable');

    // 4. Con LocalCoreEvaluationProvider real: Monte Carlo reporta UNAVAILABLE por falta de contrato
    expect(within(screen.getByTestId('card-MONTE_CARLO')).getByText('UNAVAILABLE')).toBeDefined();
  });

  it('W-1 Modo 2: contrato solicitado desde screener inoperable (mid: 0) en la cadena no es sustituido silenciosamente', async () => {
    const asOf = '2026-11-10T21:00:00.000Z';
    const rowInChain = { ...mockRow(100, -0.25, 38, 'PUT'), symbol: 'AAPL261218P00100000' };
    const brokenContract = {
      ...mockRow(105, -0.30, 38, 'PUT'),
      symbol: 'AAPL261218P00105000',
      mid: 0, // Inoperable
      iv: 0,
    };
    const bundle: MarketBundle = {
      ...bundleFixture('AAPL'),
      fetchedAt: asOf,
      spot: { price: 110, source: 'TEST', observedAt: asOf, priceBasis: 'LAST_TRADE', feed: 'TEST', tradeObservedAt: asOf, quoteObservedAt: null, capturedAt: asOf },
      chain: [rowInChain, brokenContract],
    };

    let lastReq: CoreEvaluationRequest | null = null;
    const provider: ICoreEvaluationProvider = {
      id: 'MOCK_BROKEN_MODE2',
      evaluate: async (req) => {
        lastReq = req;
        return [dto('INDICADORES', 'PASS', 0.85, { symbol: req.symbol, asOf: req.asOf })];
      },
    };

    const requestedOpportunity: Opportunity = {
      id: 'opp-broken',
      symbol: 'AAPL',
      strategy: 'CASH_SECURED_PUT',
      optionSymbol: 'AAPL261218P00105000',
      optionType: 'PUT',
      strike: 105,
      expirationDate: '2026-12-18',
      dte: 38,
      spot: 110,
      spotSource: 'TEST',
      spotObservedAt: asOf,
      asOf,
      premium: 0,
      premiumNetUSD: 0,
      rocAnnualizedPct: 0,
      delta: -0.30,
      iv: 0,
      confluencePct: null,
      confluenceState: 'NO_EVALUABLE',
      confluenceLabel: 'Inoperable',
      popPct: null,
      monteCarloStatus: 'UNAVAILABLE',
      finalist: false,
      contract: {} as never,
      results: [],
    };

    wrap(
      <AssetDetailMode2
        initialOpportunity={requestedOpportunity}
        initialEnabled={['INDICADORES']}
        loadMarket={async () => bundle}
        provider={provider}
        now={() => asOf}
        asOf={asOf}
      />
    );

    await waitFor(() => expect(screen.getByTestId('mode2-cutoff')).toBeDefined(), { timeout: 15000 });

    // No se sustituye silenciosamente por rowInChain (strike 100): req.option es null
    expect((lastReq as CoreEvaluationRequest | null)?.option).toBeNull();
    expect(screen.getByTestId('mode2-contract-notice').textContent).toContain(
      'El contrato solicitado (AAPL261218P00105000) no es operable en la cadena; sin sustitución'
    );
    expect(screen.queryByTestId('mode2-evaluated-contract')).toBeNull();
    expect(screen.getByTestId('screener-badge').textContent).toContain('sin coincidencia operable');
  });

  it('W-1 Modo 2: control positivo con contrato solicitado presente y operable en la cadena se evalúa y rotula correctamente', async () => {
    const asOf = '2026-11-10T21:00:00.000Z';
    const rowInChain = { ...mockRow(100, -0.25, 38, 'PUT'), symbol: 'AAPL261218P00100000' };
    const bundle: MarketBundle = {
      ...bundleFixture('AAPL'),
      fetchedAt: asOf,
      spot: { price: 110, source: 'TEST', observedAt: asOf, priceBasis: 'LAST_TRADE', feed: 'TEST', tradeObservedAt: asOf, quoteObservedAt: null, capturedAt: asOf },
      chain: [rowInChain],
    };

    let lastReq: CoreEvaluationRequest | null = null;
    const provider: ICoreEvaluationProvider = {
      id: 'MOCK_VALID_MODE2',
      evaluate: async (req) => {
        lastReq = req;
        return [dto('INDICADORES', 'PASS', 0.85, { symbol: req.symbol, asOf: req.asOf })];
      },
    };

    const requestedOpportunity: Opportunity = {
      id: 'opp-valid',
      symbol: 'AAPL',
      strategy: 'CASH_SECURED_PUT',
      optionSymbol: 'AAPL261218P00100000',
      optionType: 'PUT',
      strike: 100,
      expirationDate: '2026-12-18',
      dte: 38,
      spot: 110,
      spotSource: 'TEST',
      spotObservedAt: asOf,
      asOf,
      premium: 2.5,
      premiumNetUSD: 250,
      rocAnnualizedPct: 18,
      delta: -0.25,
      iv: 0.25,
      confluencePct: 85,
      confluenceState: 'EVALUABLE',
      confluenceLabel: 'Favorable',
      popPct: 80,
      monteCarloStatus: 'PASS',
      finalist: false,
      contract: {} as never,
      results: [],
    };

    wrap(
      <AssetDetailMode2
        initialOpportunity={requestedOpportunity}
        initialEnabled={['INDICADORES']}
        loadMarket={async () => bundle}
        provider={provider}
        now={() => asOf}
        asOf={asOf}
      />
    );

    await waitFor(() => expect(screen.getByTestId('mode2-cutoff')).toBeDefined(), { timeout: 15000 });

    // El contrato solicitado coincide y es operable:
    expect((lastReq as CoreEvaluationRequest | null)?.option?.symbol).toBe('AAPL261218P00100000');
    expect(screen.getByTestId('mode2-evaluated-contract').textContent).toContain('Contrato evaluado: AAPL261218P00100000');
    expect(screen.getByTestId('screener-badge').textContent).toBe('Desde screener: AAPL261218P00100000');
  });

  it('W-N4 Modo 2: contrato ausente no cae en autopick al conmutar cores en ConfluenceToggles o reevaluar supuestos, y permite selección manual (a, b, c)', async () => {
    const asOf = '2026-11-10T21:00:00.000Z';
    const rowInChain = { ...mockRow(100, -0.25, 38, 'PUT'), symbol: 'AAPL261218P00100000' };
    const bundle: MarketBundle = {
      ...bundleFixture('AAPL'),
      fetchedAt: asOf,
      spot: { price: 110, source: 'TEST', observedAt: asOf, priceBasis: 'LAST_TRADE', feed: 'TEST', tradeObservedAt: asOf, quoteObservedAt: null, capturedAt: asOf },
      chain: [rowInChain],
    };

    let callCount = 0;
    let lastReq: CoreEvaluationRequest | null = null;
    const provider: ICoreEvaluationProvider = {
      id: 'MOCK_WN4_MODE2',
      evaluate: async (req) => {
        callCount++;
        lastReq = req;
        return [
          dto('INDICADORES', 'PASS', 0.85, { symbol: req.symbol, asOf: req.asOf }),
          ...(req.only?.includes('MONTE_CARLO') ? [dto('MONTE_CARLO', req.option ? 'PASS' : 'UNAVAILABLE', 0.8, { symbol: req.symbol, asOf: req.asOf })] : []),
        ];
      },
    };

    const requestedOpportunity: Opportunity = {
      id: 'opp-gone',
      symbol: 'AAPL',
      strategy: 'CASH_SECURED_PUT',
      optionSymbol: 'GONE_P',
      optionType: 'PUT',
      strike: 100,
      expirationDate: '2026-12-18',
      dte: 38,
      spot: 110,
      spotSource: 'TEST',
      spotObservedAt: asOf,
      asOf,
      premium: 2,
      premiumNetUSD: 200,
      rocAnnualizedPct: 15,
      delta: -0.25,
      iv: 0.3,
      confluencePct: null,
      confluenceState: 'NO_EVALUABLE',
      confluenceLabel: 'Sin contrato',
      popPct: null,
      monteCarloStatus: 'UNAVAILABLE',
      finalist: false,
      contract: {} as never,
      results: [],
    };

    wrap(
      <AssetDetailMode2
        initialOpportunity={requestedOpportunity}
        initialEnabled={['INDICADORES']}
        loadMarket={async () => bundle}
        provider={provider}
        now={() => asOf}
        asOf={asOf}
      />
    );

    await waitFor(() => expect(screen.getByTestId('mode2-cutoff')).toBeDefined(), { timeout: 15000 });

    // Estado inicial: GONE_P no existe en cadena -> option es null, sin autopick por rowInChain (AAPL261218P00100000)
    expect(callCount).toBe(1);
    expect((lastReq as CoreEvaluationRequest | null)?.option).toBeNull();
    expect(screen.getByTestId('mode2-contract-notice').textContent).toContain('El contrato solicitado (GONE_P) ya no está en la cadena; sin sustitución');
    expect(screen.queryByTestId('mode2-evaluated-contract')).toBeNull();
    expect(screen.getByTestId('screener-badge').textContent).toContain('sin coincidencia operable');

    // (a) Conmutar core en ConfluenceToggles no cae en autopick: preserva la intención (GONE_P) y contract=null
    fireEvent.click(screen.getByLabelText(/Activar Monte Carlo/i));
    await waitFor(() => expect(callCount).toBe(2), { timeout: 15000 });
    expect((lastReq as CoreEvaluationRequest | null)?.option).toBeNull();
    expect(screen.getByTestId('mode2-contract-notice').textContent).toContain('El contrato solicitado (GONE_P) ya no está en la cadena; sin sustitución');
    expect(screen.queryByTestId('mode2-evaluated-contract')).toBeNull();
    expect(screen.getByTestId('screener-badge').textContent).toContain('sin coincidencia operable');

    // (b) Modificar supuestos y presionar Re-evaluar preserva la intención (GONE_P) y contract=null
    fireEvent.change(screen.getByLabelText('Deriva anual'), { target: { value: '0.08' } });
    fireEvent.click(screen.getByRole('button', { name: 'Re-evaluar' }));
    await waitFor(() => expect(callCount).toBe(3), { timeout: 15000 });
    expect((lastReq as CoreEvaluationRequest | null)?.option).toBeNull();
    expect(screen.getByTestId('mode2-contract-notice').textContent).toContain('El contrato solicitado (GONE_P) ya no está en la cadena; sin sustitución');
    expect(screen.queryByTestId('mode2-evaluated-contract')).toBeNull();

    // (c) Control positivo: selección manual explícita desde el selector de strikes sí evalúa el nuevo contrato
    fireEvent.change(screen.getByLabelText('Strike'), { target: { value: 'AAPL261218P00100000' } });
    await waitFor(() => expect(callCount).toBe(4), { timeout: 15000 });
    expect((lastReq as CoreEvaluationRequest | null)?.option?.symbol).toBe('AAPL261218P00100000');
    expect(screen.getByTestId('mode2-evaluated-contract').textContent).toContain('Contrato evaluado: AAPL261218P00100000');
    expect(screen.queryByTestId('mode2-contract-notice')).toBeNull();
  });

  it('W-N4 Modo 2: contrato inoperable retiene opción nula y aviso de inoperabilidad al conmutar cores (d)', async () => {
    const asOf = '2026-11-10T21:00:00.000Z';
    const rowInChain = { ...mockRow(100, -0.25, 38, 'PUT'), symbol: 'AAPL261218P00100000' };
    const brokenContract = {
      ...mockRow(105, -0.30, 38, 'PUT'),
      symbol: 'AAPL261218P00105000',
      mid: 0, // Inoperable
      iv: 0,
    };
    const bundle: MarketBundle = {
      ...bundleFixture('AAPL'),
      fetchedAt: asOf,
      spot: { price: 110, source: 'TEST', observedAt: asOf, priceBasis: 'LAST_TRADE', feed: 'TEST', tradeObservedAt: asOf, quoteObservedAt: null, capturedAt: asOf },
      chain: [rowInChain, brokenContract],
    };

    let callCount = 0;
    let lastReq: CoreEvaluationRequest | null = null;
    const provider: ICoreEvaluationProvider = {
      id: 'MOCK_WN4_INOPERABLE',
      evaluate: async (req) => {
        callCount++;
        lastReq = req;
        return [dto('INDICADORES', 'PASS', 0.85, { symbol: req.symbol, asOf: req.asOf })];
      },
    };

    const requestedOpportunity: Opportunity = {
      id: 'opp-broken-wn4',
      symbol: 'AAPL',
      strategy: 'CASH_SECURED_PUT',
      optionSymbol: 'AAPL261218P00105000',
      optionType: 'PUT',
      strike: 105,
      expirationDate: '2026-12-18',
      dte: 38,
      spot: 110,
      spotSource: 'TEST',
      spotObservedAt: asOf,
      asOf,
      premium: 0,
      premiumNetUSD: 0,
      rocAnnualizedPct: 0,
      delta: -0.30,
      iv: 0,
      confluencePct: null,
      confluenceState: 'NO_EVALUABLE',
      confluenceLabel: 'Inoperable',
      popPct: null,
      monteCarloStatus: 'UNAVAILABLE',
      finalist: false,
      contract: {} as never,
      results: [],
    };

    wrap(
      <AssetDetailMode2
        initialOpportunity={requestedOpportunity}
        initialEnabled={['INDICADORES']}
        loadMarket={async () => bundle}
        provider={provider}
        now={() => asOf}
        asOf={asOf}
      />
    );

    await waitFor(() => expect(screen.getByTestId('mode2-cutoff')).toBeDefined(), { timeout: 15000 });

    expect(callCount).toBe(1);
    expect((lastReq as CoreEvaluationRequest | null)?.option).toBeNull();
    expect(screen.getByTestId('mode2-contract-notice').textContent).toContain('El contrato solicitado (AAPL261218P00105000) no es operable en la cadena; sin sustitución');

    // Conmutar core preserva el contrato solicitado inoperable sin autopick hacia rowInChain (AAPL261218P00100000)
    fireEvent.click(screen.getByLabelText(/Activar Monte Carlo/i));
    await waitFor(() => expect(callCount).toBe(2), { timeout: 15000 });
    expect((lastReq as CoreEvaluationRequest | null)?.option).toBeNull();
    expect(screen.getByTestId('mode2-contract-notice').textContent).toContain('El contrato solicitado (AAPL261218P00105000) no es operable en la cadena; sin sustitución');
    expect(screen.queryByTestId('mode2-evaluated-contract')).toBeNull();
  });

  it('W-1 Modo 2: selector Vencimiento invalida evaluación anterior, desactiva previsualización y no revierte a A sin strike (a, b, S-1)', async () => {
    const asOf = '2026-11-10T21:00:00.000Z';
    const rowA = { ...mockRow(100, -0.25, 38, 'PUT'), symbol: 'AAPL261218P00100000', expiration: '2026-12-18' };
    const rowB = { ...mockRow(100, -0.28, 66, 'PUT'), symbol: 'AAPL270115P00100000', expiration: '2027-01-15' };
    const bundle: MarketBundle = {
      ...bundleFixture('AAPL'),
      fetchedAt: asOf,
      spot: { price: 110, source: 'TEST', observedAt: asOf, priceBasis: 'LAST_TRADE', feed: 'TEST', tradeObservedAt: asOf, quoteObservedAt: null, capturedAt: asOf },
      chain: [rowA, rowB],
    };

    let callCount = 0;
    let lastReq: CoreEvaluationRequest | null = null;
    const provider: ICoreEvaluationProvider = {
      id: 'MOCK_W1_EXPIRATION_MODE2',
      evaluate: async (req) => {
        callCount++;
        lastReq = req;
        return [
          dto('INDICADORES', 'PASS', 0.85, { symbol: req.symbol, asOf: req.asOf }),
          ...(req.only?.includes('MONTE_CARLO') ? [dto('MONTE_CARLO', req.option ? 'PASS' : 'UNAVAILABLE', 0.8, { symbol: req.symbol, asOf: req.asOf })] : []),
        ];
      },
    };

    const requestedOpportunity: Opportunity = {
      id: 'opp-initial-a',
      symbol: 'AAPL',
      strategy: 'CASH_SECURED_PUT',
      optionSymbol: 'AAPL261218P00100000',
      optionType: 'PUT',
      strike: 100,
      expirationDate: '2026-12-18',
      dte: 38,
      spot: 110,
      spotSource: 'TEST',
      spotObservedAt: asOf,
      asOf,
      premium: 2,
      premiumNetUSD: 200,
      rocAnnualizedPct: 15,
      delta: -0.25,
      iv: 0.3,
      confluencePct: 80,
      confluenceState: 'EVALUABLE',
      confluenceLabel: 'Favorable',
      popPct: 75,
      monteCarloStatus: 'PASS',
      finalist: false,
      contract: {} as never,
      results: [],
    };

    wrap(
      <AssetDetailMode2
        initialOpportunity={requestedOpportunity}
        initialEnabled={['INDICADORES']}
        loadMarket={async () => bundle}
        provider={provider}
        now={() => asOf}
        asOf={asOf}
      />
    );

    await waitFor(() => expect(screen.getByTestId('mode2-cutoff')).toBeDefined(), { timeout: 15000 });

    // Estado inicial: contrato A evaluado
    expect(callCount).toBe(1);
    expect((lastReq as CoreEvaluationRequest | null)?.option?.symbol).toBe('AAPL261218P00100000');
    expect(screen.getByTestId('mode2-evaluated-contract').textContent).toContain('Contrato evaluado: AAPL261218P00100000');
    expect((screen.getByRole('button', { name: /Previsualizar orden/i }) as HTMLButtonElement).disabled).toBe(false);
    expect(screen.getByTestId('screener-badge').textContent).toBe('Desde screener: AAPL261218P00100000');

    // (a) El usuario cambia el selector «Vencimiento» de A (2026-12-18) a B (2027-01-15) sin elegir strike
    fireEvent.change(screen.getByLabelText('Vencimiento'), { target: { value: '2027-01-15' } });
    await waitFor(() => expect(callCount).toBe(2), { timeout: 15000 });

    // La evaluación anterior de A queda invalidada: option es null, sin contrato evaluado y previsualización deshabilitada
    expect((lastReq as CoreEvaluationRequest | null)?.option).toBeNull();
    expect(screen.queryByTestId('mode2-evaluated-contract')).toBeNull();
    expect(screen.getByTestId('mode2-contract-notice').textContent).toContain('Elija un strike del vencimiento 2027-01-15 para evaluar contratos.');
    expect((screen.getByRole('button', { name: /Previsualizar orden/i }) as HTMLButtonElement).disabled).toBe(true);

    // Pulsar «Re-evaluar» en Supuestos NO revierte a A y conserva option=null
    fireEvent.click(screen.getByRole('button', { name: 'Re-evaluar' }));
    await waitFor(() => expect(callCount).toBe(3), { timeout: 15000 });
    expect((lastReq as CoreEvaluationRequest | null)?.option).toBeNull();
    expect((screen.getByLabelText('Vencimiento') as HTMLSelectElement).value).toBe('2027-01-15');
    expect(screen.getByTestId('mode2-contract-notice').textContent).toContain('Elija un strike del vencimiento 2027-01-15 para evaluar contratos.');
    expect((screen.getByRole('button', { name: /Previsualizar orden/i }) as HTMLButtonElement).disabled).toBe(true);

    // Conmutar un core en ConfluenceToggles NO revierte a A y conserva option=null
    fireEvent.click(screen.getByLabelText(/Activar Monte Carlo/i));
    await waitFor(() => expect(callCount).toBe(4), { timeout: 15000 });
    expect((lastReq as CoreEvaluationRequest | null)?.option).toBeNull();
    expect((screen.getByLabelText('Vencimiento') as HTMLSelectElement).value).toBe('2027-01-15');
    expect(screen.getByTestId('mode2-contract-notice').textContent).toContain('Elija un strike del vencimiento 2027-01-15 para evaluar contratos.');

    // (b) El usuario selecciona explícitamente el strike de B (AAPL270115P00100000)
    fireEvent.change(screen.getByLabelText('Strike'), { target: { value: 'AAPL270115P00100000' } });
    await waitFor(() => expect(callCount).toBe(5), { timeout: 15000 });
    expect((lastReq as CoreEvaluationRequest | null)?.option?.symbol).toBe('AAPL270115P00100000');
    expect(screen.getByTestId('mode2-evaluated-contract').textContent).toContain('Contrato evaluado: AAPL270115P00100000');
    expect(screen.queryByTestId('mode2-contract-notice')).toBeNull();
    expect((screen.getByRole('button', { name: /Previsualizar orden/i }) as HTMLButtonElement).disabled).toBe(false);
    expect(screen.getByTestId('screener-badge').textContent).toContain('AAPL261218P00100000 → evaluado AAPL270115P00100000');

    // Pulsar «Re-evaluar» mantiene el contrato exacto de B
    fireEvent.click(screen.getByRole('button', { name: 'Re-evaluar' }));
    await waitFor(() => expect(callCount).toBe(6), { timeout: 15000 });
    expect((lastReq as CoreEvaluationRequest | null)?.option?.symbol).toBe('AAPL270115P00100000');
    expect((screen.getByLabelText('Vencimiento') as HTMLSelectElement).value).toBe('2027-01-15');
  });

  it('W-R1 y W-R2 Modo 2: invalidación inmediata de contrato, previsualización, resultados analíticos y confluencia durante la transición lenta de vencimiento A -> B', async () => {
    const asOf = '2026-11-10T21:00:00.000Z';
    const rowA = { ...mockRow(100, -0.25, 38, 'PUT'), symbol: 'AAPL261218P00100000', expiration: '2026-12-18' };
    const rowB = { ...mockRow(100, -0.28, 66, 'PUT'), symbol: 'AAPL270115P00100000', expiration: '2027-01-15' };
    const bundle: MarketBundle = {
      ...bundleFixture('AAPL'),
      fetchedAt: asOf,
      spot: { price: 110, source: 'TEST', observedAt: asOf, priceBasis: 'LAST_TRADE', feed: 'TEST', tradeObservedAt: asOf, quoteObservedAt: null, capturedAt: asOf },
      chain: [rowA, rowB],
    };

    let callCount = 0;
    let deferredResolve: (() => void) | null = null;
    let shouldDefer = false;

    const provider: ICoreEvaluationProvider = {
      id: 'MOCK_CONTROLLED_WR1_MODE2',
      evaluate: async (req) => {
        callCount++;
        const res = [
          dto('INDICADORES', 'PASS', 0.85, { symbol: req.symbol, asOf: req.asOf }),
          ...(req.only?.includes('MONTE_CARLO') ? [dto('MONTE_CARLO', req.option ? 'PASS' : 'UNAVAILABLE', 0.8, { symbol: req.symbol, asOf: req.asOf })] : []),
        ];
        if (shouldDefer) {
          return new Promise<CoreResultDTO[]>((resolve) => {
            deferredResolve = () => resolve(res);
          });
        }
        return res;
      },
    };

    const requestedOpportunity: Opportunity = {
      id: 'opp-initial-wr1',
      symbol: 'AAPL',
      strategy: 'CASH_SECURED_PUT',
      optionSymbol: 'AAPL261218P00100000',
      optionType: 'PUT',
      strike: 100,
      expirationDate: '2026-12-18',
      dte: 38,
      spot: 110,
      spotSource: 'TEST',
      spotObservedAt: asOf,
      asOf,
      premium: 2,
      premiumNetUSD: 200,
      rocAnnualizedPct: 15,
      delta: -0.25,
      iv: 0.3,
      confluencePct: 80,
      confluenceState: 'EVALUABLE',
      confluenceLabel: 'Favorable',
      popPct: 75,
      monteCarloStatus: 'PASS',
      finalist: false,
      contract: {} as never,
      results: [],
    };

    wrap(
      <AssetDetailMode2
        initialOpportunity={requestedOpportunity}
        initialEnabled={['INDICADORES', 'MONTE_CARLO']}
        loadMarket={async () => bundle}
        provider={provider}
        now={() => asOf}
        asOf={asOf}
      />
    );

    await waitFor(() => expect(screen.getByTestId('mode2-cutoff')).toBeDefined(), { timeout: 15000 });

    // Estado inicial: contrato A evaluado, cores calculados para A y previsualización habilitada
    expect(callCount).toBe(1);
    expect(screen.getByTestId('mode2-evaluated-contract').textContent).toContain('Contrato evaluado: AAPL261218P00100000');
    expect(within(screen.getByTestId('card-INDICADORES')).getByText('PASS')).toBeDefined();
    expect(within(screen.getByTestId('card-MONTE_CARLO')).getByText('PASS')).toBeDefined();
    expect(screen.getByTestId('confluence-pct')).toBeDefined();
    expect(screen.getByTestId('compute-time')).toBeDefined();
    const previewBtn = screen.getByRole('button', { name: /Previsualizar orden/i }) as HTMLButtonElement;
    expect(previewBtn.disabled).toBe(false);

    // Abrir modal de previsualización para contrato A
    fireEvent.click(previewBtn);
    expect(screen.getByRole('dialog')).toBeDefined();
    expect(screen.getByText(/Previsualización de orden/i)).toBeDefined();

    // Activar proveedor diferido para mantener la evaluación pendiente
    shouldDefer = true;

    // Disparar cambio de Vencimiento de A (2026-12-18) a B (2027-01-15)
    fireEvent.change(screen.getByLabelText('Vencimiento'), { target: { value: '2027-01-15' } });

    // VERIFICACIÓN INMEDIATA (tras disparar el cambio y antes/durante la espera del proveedor):
    // 1. El selector ya indica la nueva selección B
    expect((screen.getByLabelText('Vencimiento') as HTMLSelectElement).value).toBe('2027-01-15');
    // 2. Contrato A desaparece INMEDIATAMENTE de la UI
    expect(screen.queryByTestId('mode2-evaluated-contract')).toBeNull();
    // 3. Modal de previsualización que estaba abierto se cierra de inmediato
    expect(screen.queryByRole('dialog')).toBeNull();
    // 4. Botón de previsualización queda deshabilitado de inmediato
    expect(previewBtn.disabled).toBe(true);
    // 5. Aviso de strike pendiente aparece inmediatamente
    expect(screen.getByTestId('mode2-contract-notice').textContent).toContain('Elija un strike del vencimiento 2027-01-15 para evaluar contratos.');
    // 6. Cadena de opciones preservada y selector de Strike muestra strikes de vencimiento B
    const strikeSelect = screen.getByLabelText('Strike') as HTMLSelectElement;
    expect(strikeSelect.value).toBe('');
    expect(within(strikeSelect).getByText(/\$100\.00/i)).toBeDefined();
    // 7. W-R2: Resultados analíticos de A quedan invalidados de inmediato (tarjetas en "Sin evaluación.", no PASS/FAIL)
    expect(within(screen.getByTestId('card-INDICADORES')).queryByText('PASS')).toBeNull();
    expect(within(screen.getByTestId('card-INDICADORES')).getByText('Sin evaluación.')).toBeDefined();
    expect(within(screen.getByTestId('card-MONTE_CARLO')).queryByText('PASS')).toBeNull();
    expect(within(screen.getByTestId('card-MONTE_CARLO')).getByText('Sin evaluación.')).toBeDefined();
    // 8. W-R2: Confluencia de A invalidada de inmediato (confluence-pct oculto, estado pendiente mostrado)
    expect(screen.queryByTestId('confluence-pct')).toBeNull();
    expect(screen.getByTestId('confluence-pending')).toBeDefined();
    // 9. W-R2: Cómputo de tiempo de cálculo oculto de inmediato
    expect(screen.queryByTestId('compute-time')).toBeNull();

    // Esperar a que la ejecución pase por yieldToUi y quede bloqueada en el proveedor diferido
    await waitFor(() => expect(deferredResolve).not.toBeNull());

    // Durante la ventana de cálculo asíncrono pendiente (proveedor aún no resuelve):
    expect(screen.queryByTestId('mode2-evaluated-contract')).toBeNull();
    expect(screen.queryByRole('dialog')).toBeNull();
    expect(previewBtn.disabled).toBe(true);
    expect(screen.getByTestId('mode2-contract-notice').textContent).toContain('Elija un strike del vencimiento 2027-01-15 para evaluar contratos.');
    expect(within(screen.getByTestId('card-INDICADORES')).getByText('Sin evaluación.')).toBeDefined();
    expect(within(screen.getByTestId('card-MONTE_CARLO')).getByText('Sin evaluación.')).toBeDefined();
    expect(screen.queryByTestId('confluence-pct')).toBeNull();
    expect(screen.queryByTestId('compute-time')).toBeNull();

    // Ahora resolver la primera promesa pendiente del proveedor
    deferredResolve!();
    deferredResolve = null;

    // Esperar a que concluya la evaluación del fondo
    await waitFor(() => expect(callCount).toBe(2), { timeout: 15000 });
    // Tras resolver, contrato sigue en null (sin autopick), aviso sigue presente y preview deshabilitado
    expect(screen.queryByTestId('mode2-evaluated-contract')).toBeNull();
    expect(screen.getByTestId('mode2-contract-notice').textContent).toContain('Elija un strike del vencimiento 2027-01-15 para evaluar contratos.');
    expect(previewBtn.disabled).toBe(true);
    // Diagnóstico actualizado para option: null aparece tras completar la promesa
    expect(within(screen.getByTestId('card-INDICADORES')).getByText('PASS')).toBeDefined();
    expect(within(screen.getByTestId('card-MONTE_CARLO')).getByText('UNAVAILABLE')).toBeDefined();
    expect(screen.getByTestId('confluence-pct')).toBeDefined();
    expect(screen.getByTestId('compute-time')).toBeDefined();

    // W-R2: Probar «Re-evaluar» en supuestos mientras B sigue pendiente:
    shouldDefer = true;
    fireEvent.click(screen.getByRole('button', { name: /Re-evaluar/i }));
    // Inmediatamente se limpian resultados viejos
    expect(screen.queryByTestId('confluence-pct')).toBeNull();
    expect(screen.queryByTestId('compute-time')).toBeNull();
    expect(within(screen.getByTestId('card-INDICADORES')).getByText('Sin evaluación.')).toBeDefined();
    expect(within(screen.getByTestId('card-MONTE_CARLO')).getByText('Sin evaluación.')).toBeDefined();
    // Resolver cálculo de reevaluación
    await waitFor(() => expect(deferredResolve).not.toBeNull());
    deferredResolve!();
    deferredResolve = null;
    await waitFor(() => expect(callCount).toBe(3), { timeout: 15000 });
    expect(within(screen.getByTestId('card-MONTE_CARLO')).getByText('UNAVAILABLE')).toBeDefined();
    expect(within(screen.getByTestId('card-INDICADORES')).getByText('PASS')).toBeDefined();

    // W-R2: Probar cambio de core en ConfluenceToggles mientras B sigue pendiente:
    shouldDefer = true;
    fireEvent.click(screen.getByLabelText(/Activar Monte Carlo/i));
    // Inmediatamente se limpian resultados
    expect(screen.queryByTestId('confluence-pct')).toBeNull();
    expect(within(screen.getByTestId('card-INDICADORES')).getByText('Sin evaluación.')).toBeDefined();
    // Resolver cálculo de cambio de core
    await waitFor(() => expect(deferredResolve).not.toBeNull());
    deferredResolve!();
    deferredResolve = null;
    await waitFor(() => expect(callCount).toBe(4), { timeout: 15000 });
    expect(within(screen.getByTestId('card-MONTE_CARLO')).getByText('Desactivado')).toBeDefined();

    // Reactivar Monte Carlo antes de seleccionar el strike de B
    shouldDefer = false;
    fireEvent.click(screen.getByLabelText(/Activar Monte Carlo/i));
    await waitFor(() => expect(callCount).toBe(5), { timeout: 15000 });

    // Ahora el usuario selecciona el strike de B (AAPL270115P00100000)
    fireEvent.change(strikeSelect, { target: { value: 'AAPL270115P00100000' } });

    await waitFor(() => expect(callCount).toBe(6), { timeout: 15000 });
    expect(screen.getByTestId('mode2-evaluated-contract').textContent).toContain('Contrato evaluado: AAPL270115P00100000');
    expect(screen.queryByTestId('mode2-contract-notice')).toBeNull();
    expect(previewBtn.disabled).toBe(false);
    expect(within(screen.getByTestId('card-INDICADORES')).getByText('PASS')).toBeDefined();
    expect(within(screen.getByTestId('card-MONTE_CARLO')).getByText('PASS')).toBeDefined();
    expect(screen.getByTestId('screener-badge').textContent).toContain('AAPL261218P00100000 → evaluado AAPL270115P00100000');
  });

  it('W-1 Modo 2: LocalCoreEvaluationProvider real degrada a UNAVAILABLE al conmutar vencimiento sin strike y evalúa completo con strike de B (d, S-2)', async () => {
    const asOf = '2026-11-10T21:00:00.000Z';
    const rowA = { ...mockRow(100, -0.25, 38, 'PUT'), symbol: 'AAPL261218P00100000', expiration: '2026-12-18' };
    const rowB = { ...mockRow(100, -0.28, 66, 'PUT'), symbol: 'AAPL270115P00100000', expiration: '2027-01-15' };
    const bundle: MarketBundle = {
      ...bundleFixture('AAPL'),
      fetchedAt: asOf,
      spot: { price: 110, source: 'TEST', observedAt: asOf, priceBasis: 'LAST_TRADE', feed: 'TEST', tradeObservedAt: asOf, quoteObservedAt: null, capturedAt: asOf },
      chain: [rowA, rowB],
    };

    const realProvider = new LocalCoreEvaluationProvider();

    const requestedOpportunity: Opportunity = {
      id: 'opp-real-w1',
      symbol: 'AAPL',
      strategy: 'CASH_SECURED_PUT',
      optionSymbol: 'AAPL261218P00100000',
      optionType: 'PUT',
      strike: 100,
      expirationDate: '2026-12-18',
      dte: 38,
      spot: 110,
      spotSource: 'TEST',
      spotObservedAt: asOf,
      asOf,
      premium: 2,
      premiumNetUSD: 200,
      rocAnnualizedPct: 15,
      delta: -0.25,
      iv: 0.3,
      confluencePct: 80,
      confluenceState: 'EVALUABLE',
      confluenceLabel: 'Favorable',
      popPct: 75,
      monteCarloStatus: 'PASS',
      finalist: false,
      contract: {} as never,
      results: [],
    };

    wrap(
      <AssetDetailMode2
        initialOpportunity={requestedOpportunity}
        initialEnabled={['INDICADORES', 'MONTE_CARLO']}
        loadMarket={async () => bundle}
        provider={realProvider}
        now={() => asOf}
        asOf={asOf}
      />
    );

    await waitFor(() => expect(screen.getByTestId('mode2-cutoff')).toBeDefined(), { timeout: 15000 });

    // Estado inicial: Monte Carlo evaluado con contrato A (PASS); Indicadores evaluado sobre velas/spot (FAIL legítimo por RSI, no UNAVAILABLE)
    expect(screen.getByTestId('mode2-evaluated-contract').textContent).toContain('Contrato evaluado: AAPL261218P00100000');
    expect(within(screen.getByTestId('card-MONTE_CARLO')).getByText('PASS')).toBeDefined();
    expect(within(screen.getByTestId('card-INDICADORES')).getByText('FAIL')).toBeDefined();
    expect(screen.getByTestId('confluence-pct')).toBeDefined();

    // Cambiar vencimiento a B sin strike
    fireEvent.change(screen.getByLabelText('Vencimiento'), { target: { value: '2027-01-15' } });
    // Inmediatamente el contrato anterior se invalida, el aviso se muestra y la orden se deshabilita
    expect(screen.queryByTestId('mode2-evaluated-contract')).toBeNull();
    expect(screen.getByTestId('mode2-contract-notice').textContent).toContain('Elija un strike del vencimiento 2027-01-15 para evaluar contratos.');
    expect((screen.getByRole('button', { name: /Previsualizar orden/i }) as HTMLButtonElement).disabled).toBe(true);
    // W-R2: Inmediatamente confluencia y resultados de A se invalidan (sin PASS ni FAIL viejo de A)
    expect(screen.queryByTestId('confluence-pct')).toBeNull();
    expect(within(screen.getByTestId('card-MONTE_CARLO')).queryByText('PASS')).toBeNull();
    expect(within(screen.getByTestId('card-INDICADORES')).queryByText('FAIL')).toBeNull();
    expect(within(screen.getByTestId('card-MONTE_CARLO')).getByText('Sin evaluación.')).toBeDefined();
    expect(within(screen.getByTestId('card-INDICADORES')).getByText('Sin evaluación.')).toBeDefined();

    // Monte Carlo degrada a UNAVAILABLE sin contrato una vez que resuelve la evaluación, e Indicadores sigue evaluando sobre velas/spot (FAIL, no UNAVAILABLE)
    await waitFor(() => expect(within(screen.getByTestId('card-MONTE_CARLO')).getByText('UNAVAILABLE')).toBeDefined(), { timeout: 15000 });
    expect(within(screen.getByTestId('card-INDICADORES')).getByText('FAIL')).toBeDefined();
    expect(screen.getByTestId('confluence-pct')).toBeDefined();

    // Seleccionar strike de B
    fireEvent.change(screen.getByLabelText('Strike'), { target: { value: 'AAPL270115P00100000' } });
    await waitFor(() => expect(screen.getByTestId('mode2-evaluated-contract')).toBeDefined(), { timeout: 15000 });

    // Monte Carlo se recupera a PASS con el contrato de B
    expect(screen.getByTestId('mode2-evaluated-contract').textContent).toContain('Contrato evaluado: AAPL270115P00100000');
    expect(within(screen.getByTestId('card-MONTE_CARLO')).getByText('PASS')).toBeDefined();
    expect((screen.getByRole('button', { name: /Previsualizar orden/i }) as HTMLButtonElement).disabled).toBe(false);
  });
});
