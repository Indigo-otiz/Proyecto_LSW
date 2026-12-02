import React from 'react';
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { render, screen, fireEvent, waitFor, cleanup, act } from '@testing-library/react';
import type { CoreResultDTO } from '@sixseven/contracts';

vi.mock('lightweight-charts', async () => (await import('./mockLightweightCharts')).lightweightChartsMock);

import { AppProvider } from '../../context/AppContext';
import {
  buildDeterministicIaCoreFallbackLocal,
  type ICoreEvaluationProvider,
  type CoreEvaluationRequest,
} from '../confluence/coreProvider';
import { computeConfluence } from '../confluence/confluenceAdapter';
import type { ConfluenceState } from '../confluence/confluenceTypes';
import { StrategyRecommenderMode3 } from '../screener/StrategyRecommenderMode3';
import { CoreDiagnosisCard } from '../screener/CoreDiagnosisCard';
import { IaConversationPanel } from '../screener/IaConversationPanel';
import { api } from '../../services/api';
import { runMonteCarloStage } from '../screener/scanEngine';
import type { Opportunity } from '../screener/screenerTypes';
import type { CoreSelection } from '../screener/ranking';

describe('Coordinación de Modos con Core IA (Gemini & Fallback D05)', () => {
  beforeEach(() => {
    localStorage.clear();
  });
  afterEach(() => {
    vi.restoreAllMocks();
    cleanup();
  });

  const sampleCoreResults: CoreResultDTO[] = [
    {
      coreId: 'TECNICO',
      version: '1.0.0',
      symbol: 'AAPL',
      strategy: 'CASH_SECURED_PUT',
      timeframe: '1Day',
      evaluatedAt: '2026-11-24T12:00:00.000Z',
      asOf: '2026-11-24T12:00:00.000Z',
      source: 'ALPACA',
      freshnessSeconds: 60,
      status: 'PASS',
      signal: 'BUY',
      score: 0.85,
      confidence: 0.90,
      explanation: 'Soporte técnico respetado.',
      limitations: [],
      evidence: [],
    },
    {
      coreId: 'INDICADORES',
      version: '1.0.0',
      symbol: 'AAPL',
      strategy: 'CASH_SECURED_PUT',
      timeframe: '1Day',
      evaluatedAt: '2026-11-24T12:00:00.000Z',
      asOf: '2026-11-24T12:00:00.000Z',
      source: 'TA',
      freshnessSeconds: 60,
      status: 'PASS',
      signal: 'BUY',
      score: 0.75,
      confidence: 0.80,
      explanation: 'RSI en zona óptima.',
      limitations: [],
      evidence: [],
    },
  ];

  it('buildDeterministicIaCoreFallbackLocal emite UNAVAILABLE si activeCoreIds es array vacío []', () => {
    const res = buildDeterministicIaCoreFallbackLocal({
      symbol: 'AAPL',
      strategy: 'CASH_SECURED_PUT',
      timeframe: '1Day',
      asOf: '2026-11-24T12:00:00.000Z',
      evaluatedAt: '2026-11-24T12:00:00.000Z',
      activeCoreIds: [],
      coreResults: sampleCoreResults,
    });

    expect(res.status).toBe('UNAVAILABLE');
    expect(res.confidence).toBe(0);
    expect(res.explanation).toContain('requiere al menos un core analítico activo');
    const ev = res.evidence.find((e) => e.metric === 'AI_APPLIED_CONFIG');
    expect(ev).toBeDefined();
    expect(JSON.parse(ev!.observedValue as string).activeCoreIds).toEqual([]);
  });

  it('buildDeterministicIaCoreFallbackLocal calcula freshnessSeconds únicamente sobre cores activos evaluables', () => {
    const staleResult: CoreResultDTO = {
      ...sampleCoreResults[1],
      freshnessSeconds: 999999,
    };

    const res = buildDeterministicIaCoreFallbackLocal({
      symbol: 'AAPL',
      strategy: 'CASH_SECURED_PUT',
      timeframe: '1Day',
      asOf: '2026-11-24T12:00:00.000Z',
      evaluatedAt: '2026-11-24T12:00:00.000Z',
      activeCoreIds: ['TECNICO'],
      coreResults: [sampleCoreResults[0], staleResult],
    });

    expect(res.freshnessSeconds).toBe(60);
    expect(res.freshnessSeconds).not.toBe(999999);
  });

  it('Modo 1: runMonteCarloStage consulta el proveedor oficial para IA en los finalistas tras Monte Carlo', async () => {
    const calls: CoreEvaluationRequest[] = [];
    const mockProvider: ICoreEvaluationProvider = {
      id: 'mock-provider',
      evaluate: vi.fn(async (req: CoreEvaluationRequest): Promise<CoreResultDTO[]> => {
        calls.push(req);
        if (req.only?.includes('MONTE_CARLO')) {
          return [
            {
              coreId: 'MONTE_CARLO',
              version: '1.0.0',
              symbol: req.symbol,
              strategy: req.strategy,
              timeframe: '1Day',
              evaluatedAt: req.evaluatedAt,
              asOf: req.asOf,
              source: 'MONTE_CARLO_SIMULATOR',
              freshnessSeconds: 0,
              status: 'PASS',
              signal: 'BUY',
              score: 0.88,
              confidence: 0.95,
              explanation: 'Simulación de 10k trayectorias con PoP 88%.',
              limitations: [],
              evidence: [],
            },
          ];
        }
        if (req.only?.includes('IA')) {
          return [
            {
              coreId: 'IA',
              version: '1.0.0',
              symbol: req.symbol,
              strategy: req.strategy,
              timeframe: '1Day',
              evaluatedAt: req.evaluatedAt,
              asOf: req.asOf,
              source: 'GOOGLE_GEMINI:gemini-2.5-flash',
              freshnessSeconds: 60,
              status: 'PASS',
              signal: 'BUY',
              score: 0.88,
              confidence: 0.88,
              explanation: 'Síntesis semántica oficial de Gemini sobre finalista con Monte Carlo incluido.',
              limitations: [],
              evidence: [{ metric: 'AI_VERDICT', observedValue: 'CALL', thresholdValue: 'CALL', interpretation: 'Favorable' }],
            },
          ];
        }
        return [];
      }),
    };

    const target: Opportunity = {
      id: 'opp-aapl',
      symbol: 'AAPL',
      strategy: 'CASH_SECURED_PUT',
      optionSymbol: 'AAPL261218P00215000',
      optionType: 'PUT',
      strike: 215,
      expirationDate: '2026-12-18',
      dte: 30,
      spot: 220,
      spotSource: 'ALPACA',
      spotObservedAt: '2026-11-24T12:00:00.000Z',
      asOf: '2026-11-24T12:00:00.000Z',
      premium: 1.5,
      premiumNetUSD: 150,
      rocAnnualizedPct: 15.0,
      delta: 0.25,
      iv: 0.25,
      confluencePct: null,
      confluenceState: 'NO_EVALUABLE',
      confluenceLabel: 'Pendiente',
      monteCarloStatus: 'NOT_RUN',
      popPct: null,
      finalist: false,
      contract: null,
      results: [...sampleCoreResults],
    };

    const selection: CoreSelection = {
      enabled: ['TECNICO', 'INDICADORES', 'MONTE_CARLO', 'IA'],
      weights: { TECNICO: 1.5, INDICADORES: 1.0, MONTE_CARLO: 2.0, IA: 1.0 },
    };

    const count = await runMonteCarloStage([target], 'CASH_SECURED_PUT', selection, {
      provider: mockProvider,
      yieldToUi: async () => {},
    });

    expect(count).toBe(1);
    expect(calls).toHaveLength(2);
    expect(calls[0].only).toEqual(['MONTE_CARLO']);
    expect(calls[1].only).toEqual(['IA']);
    expect(calls[1].coreWeights).toEqual(selection.weights);
    expect(calls[1].activeCoreIds).toEqual(['TECNICO', 'INDICADORES', 'MONTE_CARLO']);

    // Comprobar que el finalista tiene el resultado de Gemini
    const iaResult = target.results.find((r) => r.coreId === 'IA');
    expect(iaResult).toBeDefined();
    expect(iaResult?.source).toBe('GOOGLE_GEMINI:gemini-2.5-flash');
    expect(iaResult?.explanation).toContain('Síntesis semántica oficial de Gemini');
  });

  it('Modo 3: actualiza reactivamente la síntesis de IA ante cambio de selección o pesos de un contexto heredado', async () => {
    const calls: CoreEvaluationRequest[] = [];
    const mockProvider: ICoreEvaluationProvider = {
      id: 'mock-provider',
      evaluate: vi.fn(async (req: CoreEvaluationRequest): Promise<CoreResultDTO[]> => {
        calls.push(req);
        if (req.only?.includes('IA')) {
          return [
            {
              coreId: 'IA',
              version: '1.0.0',
              symbol: req.symbol,
              strategy: req.strategy,
              timeframe: '1Day',
              evaluatedAt: req.evaluatedAt,
              asOf: req.asOf,
              source: 'GOOGLE_GEMINI:gemini-2.5-flash',
              freshnessSeconds: 60,
              status: 'PASS',
              signal: 'BUY',
              score: 0.90,
              confidence: 0.90,
              explanation: 'Nueva síntesis de IA tras reactualizar pesos.',
              limitations: [],
              evidence: [],
            },
          ];
        }
        return [];
      }),
    };

    const inheritedOpportunity: Opportunity = {
      id: 'opp-aapl-inherited',
      symbol: 'AAPL',
      strategy: 'CASH_SECURED_PUT',
      optionSymbol: 'AAPL261218P00215000',
      optionType: 'PUT',
      strike: 215,
      expirationDate: '2026-12-18',
      dte: 30,
      spot: 220,
      spotSource: 'ALPACA',
      spotObservedAt: '2026-11-24T12:00:00.000Z',
      asOf: '2026-11-24T12:00:00.000Z',
      premium: 1.5,
      premiumNetUSD: 150,
      rocAnnualizedPct: 15.0,
      delta: 0.25,
      iv: 0.25,
      confluencePct: 75,
      confluenceState: 'PASS' as unknown as ConfluenceState,
      confluenceLabel: 'Favorable',
      monteCarloStatus: 'NOT_RUN',
      popPct: null,
      finalist: true,
      contract: null,
      results: [
        ...sampleCoreResults,
        {
          coreId: 'IA',
          version: '1.0.0',
          symbol: 'AAPL',
          strategy: 'CASH_SECURED_PUT',
          timeframe: '1Day',
          evaluatedAt: '2026-11-24T12:00:00.000Z',
          asOf: '2026-11-24T12:00:00.000Z',
          source: 'GOOGLE_GEMINI:old-run',
          freshnessSeconds: 60,
          status: 'PASS',
          signal: 'BUY',
          score: 0.70,
          confidence: 0.70,
          explanation: 'Síntesis previa heredada.',
          limitations: [],
          evidence: [],
        },
      ],
    };

    render(
      <AppProvider>
        <StrategyRecommenderMode3
          provider={mockProvider}
          analysisContext={{
            opportunity: inheritedOpportunity,
            selection: {
              enabled: ['TECNICO', 'INDICADORES', 'IA'],
              weights: { TECNICO: 1.0, INDICADORES: 1.0, IA: 1.0 },
            },
          }}
          initialWeights={{ TECNICO: 1.0, INDICADORES: 1.0, IA: 1.0 }}
        />
      </AppProvider>
    );

    // Abrir configuración de cores para desplegar ConfluenceToggles
    const toggleConfigBtn = screen.getByRole('button', { name: /Configurar cores participantes/i });
    fireEvent.click(toggleConfigBtn);

    // Cambiar el peso de TECNICO (Soportes y resistencias) en la UI de confluencia con selector obligatorio
    const sliderTecnico = screen.getByLabelText(/Peso Soportes y resistencias/i);
    expect(sliderTecnico).toBeDefined();

    await act(async () => {
      fireEvent.change(sliderTecnico, { target: { value: '3' } });
    });

    await waitFor(() => {
      expect(calls.some((c) => c.only?.includes('IA'))).toBe(true);
    });

    const iaCall = calls.find((c) => c.only?.includes('IA'));
    expect(iaCall).toBeDefined();
    expect(iaCall?.coreWeights?.TECNICO).toBe(3);

    // Comprobar que la nueva síntesis heredada se muestra realmente en la UI
    await waitFor(() => {
      expect(screen.getByText('Nueva síntesis de IA tras reactualizar pesos.')).toBeDefined();
      expect(screen.getByTestId('score-IA').textContent).toBe('0.90');
    });
  });

  it('Modo 3: invalidate incrementa iaSeq e ignora respuestas de evaluaciones asíncronas canceladas', async () => {
    let resolveIa: ((val: CoreResultDTO[]) => void) | null = null;
    const mockProvider: ICoreEvaluationProvider = {
      id: 'mock-provider',
      evaluate: vi.fn(async (req: CoreEvaluationRequest): Promise<CoreResultDTO[]> => {
        if (req.only?.includes('IA')) {
          return new Promise((resolve) => {
            resolveIa = resolve;
          });
        }
        return [];
      }),
    };

    const inheritedOpportunity: Opportunity = {
      id: 'opp-aapl-race',
      symbol: 'AAPL',
      strategy: 'CASH_SECURED_PUT',
      optionSymbol: null,
      optionType: 'PUT',
      strike: null,
      expirationDate: null,
      dte: null,
      spot: 220,
      spotSource: 'ALPACA',
      spotObservedAt: '2026-11-24T12:00:00.000Z',
      asOf: '2026-11-24T12:00:00.000Z',
      premium: null,
      premiumNetUSD: null,
      rocAnnualizedPct: null,
      delta: null,
      iv: null,
      confluencePct: 75,
      confluenceState: 'PASS' as unknown as ConfluenceState,
      confluenceLabel: 'Favorable',
      monteCarloStatus: 'NOT_RUN',
      popPct: null,
      finalist: false,
      contract: null,
      results: sampleCoreResults,
    };

    render(
      <AppProvider>
        <StrategyRecommenderMode3
          provider={mockProvider}
          analysisContext={{
            opportunity: inheritedOpportunity,
            selection: { enabled: ['TECNICO', 'INDICADORES', 'IA'], weights: { TECNICO: 1, INDICADORES: 1, IA: 1 } },
          }}
          initialWeights={{ TECNICO: 1, INDICADORES: 1, IA: 1 }}
        />
      </AppProvider>
    );

    const toggleConfigBtn = screen.getByRole('button', { name: /Configurar cores participantes/i });
    fireEvent.click(toggleConfigBtn);

    const slider = screen.getByLabelText(/Peso Soportes y resistencias/i);
    await act(async () => {
      fireEvent.change(slider, { target: { value: '4' } });
    });

    // Cambiar de activo antes de que responda Gemini (dispara invalidate())
    const inputTicker = screen.getByLabelText(/Ticker/i);
    await act(async () => {
      fireEvent.change(inputTicker, { target: { value: 'MSFT' } });
    });

    // Ahora resolvemos la promesa asíncrona cancelada de AAPL
    const fn = resolveIa as (((val: CoreResultDTO[]) => void) | null);
    if (fn) {
      await act(async () => {
        fn([
          {
            coreId: 'IA',
            version: '1.0.0',
            symbol: 'AAPL',
            strategy: 'CASH_SECURED_PUT',
            timeframe: '1Day',
            evaluatedAt: '2026-11-24T12:00:00.000Z',
            asOf: '2026-11-24T12:00:00.000Z',
            source: 'GOOGLE_GEMINI:gemini-2.5-flash',
            freshnessSeconds: 60,
            status: 'PASS',
            signal: 'BUY',
            score: 0.99,
            confidence: 0.99,
            explanation: 'Respuesta obsoleta de AAPL',
            limitations: [],
            evidence: [],
          },
        ]);
      });
    }

    // Comprobar que no sobrescribió ni contaminó el nuevo estado
    expect(screen.queryByText('Respuesta obsoleta de AAPL')).toBeNull();
  });

  it('Confluencia: neutraliza IA con STALE_CONFIG y peso efectivo 0 si AI_APPLIED_CONFIG no coincide con la configuración vigente', () => {
    const staleIaResult: CoreResultDTO = {
      coreId: 'IA',
      version: '1.0.0',
      symbol: 'AAPL',
      strategy: 'CASH_SECURED_PUT',
      timeframe: '1Day',
      evaluatedAt: '2026-11-24T12:00:00.000Z',
      asOf: '2026-11-24T12:00:00.000Z',
      source: 'GOOGLE_GEMINI:gemini-2.5-flash',
      freshnessSeconds: 10,
      status: 'PASS',
      signal: 'BUY',
      score: 0.95,
      confidence: 0.90,
      explanation: 'Evaluado previamente con otra configuración',
      limitations: [],
      evidence: [
        {
          metric: 'AI_APPLIED_CONFIG',
          observedValue: JSON.stringify({
            activeCoreIds: ['TECNICO'],
            coreWeights: { TECNICO: 1 },
          }),
          thresholdValue: 'Configuración aplicada',
          interpretation: 'Cores activos y ponderaciones configuradas',
        },
      ],
    };

    const results = [...sampleCoreResults, staleIaResult];
    // Configuración vigente tiene TECNICO e INDICADORES activos (no coincide con staleIaResult)
    const summary = computeConfluence(results, ['TECNICO', 'INDICADORES', 'IA'], { TECNICO: 1, INDICADORES: 1, IA: 1 });

    const iaRow = summary.rows.find((r) => r.coreId === 'IA');
    expect(iaRow).toBeDefined();
    expect(iaRow?.neutralized).toBe(true);
    expect(iaRow?.neutralizationReason).toBe('STALE_CONFIG');
    expect(iaRow?.effectiveWeight).toBe(0);
  });

  it('Ficha de IA: despliega IaConversationPanel, envía preguntas y muestra respuestas del Asistente', async () => {
    const askSpy = vi.spyOn(api, 'askIaConversation').mockResolvedValue({
      answer: 'El veredicto se fundamenta en un soporte dinámico sólido.',
      suggestedQuestions: ['¿Cuáles son los riesgos?'],
      disclaimer: 'Las respuestas conversacionales no modifican la evaluación oficial.',
      status: 'SUCCESS',
    });

    const iaResult: CoreResultDTO = {
      coreId: 'IA',
      version: '1.0.0',
      symbol: 'AAPL',
      strategy: 'CASH_SECURED_PUT',
      timeframe: '1Day',
      evaluatedAt: '2026-11-24T12:00:00.000Z',
      asOf: '2026-11-24T12:00:00.000Z',
      source: 'GOOGLE_GEMINI:gemini-2.5-flash',
      freshnessSeconds: 15,
      status: 'PASS',
      signal: 'BUY',
      score: 0.85,
      confidence: 0.90,
      explanation: 'Evaluación oficial con sesgo alcista.',
      limitations: [],
      evidence: [
        { metric: 'AI_VERDICT', observedValue: 'CALL', thresholdValue: 'CALL', interpretation: 'Favorable' },
      ],
    };

    render(
      <CoreDiagnosisCard
        coreId="IA"
        result={iaResult}
        conversationContext={{
          symbol: 'AAPL',
          strategy: 'CASH_SECURED_PUT',
          underlyingPrice: 228.5,
          activeCoreIds: ['TECNICO', 'INDICADORES'],
          coreWeights: { TECNICO: 1, INDICADORES: 1 },
          coreResults: sampleCoreResults,
          confluenceScore: 0.82,
        }}
      />
    );

    // Botón para desplegar conversación
    const toggleBtn = screen.getByTestId('toggle-ia-conversation');
    expect(toggleBtn).toBeDefined();
    expect(toggleBtn.textContent).toContain('Consultar con Gemini');

    fireEvent.click(toggleBtn);
    expect(screen.getByTestId('ia-conversation-panel')).toBeDefined();
    expect(screen.getByText('Las respuestas conversacionales no modifican la evaluación oficial.')).toBeDefined();

    // Enviar pregunta haciendo clic en una sugerencia
    const sugBtn = screen.getByRole('button', { name: '¿Por qué emitiste este veredicto?' });
    fireEvent.click(sugBtn);

    await waitFor(() => {
      expect(askSpy).toHaveBeenCalledOnce();
    });

    await waitFor(() => {
      expect(screen.getByText('El veredicto se fundamenta en un soporte dinámico sólido.')).toBeDefined();
    });

    // Probar el botón Reiniciar
    const restartBtn = screen.getByRole('button', { name: /Reiniciar/i });
    fireEvent.click(restartBtn);
    expect(screen.queryByText('El veredicto se fundamenta en un soporte dinámico sólido.')).toBeNull();
  });

  it('IaConversationPanel: resetea conversación y descarta peticiones en vuelo al cambiar la identidad de evaluación o reiniciar (C-09, W-20)', async () => {
    let resolveFirstAsk: (val: any) => void = () => {};
    const askSpy = vi.spyOn(api, 'askIaConversation').mockImplementation(
      () =>
        new Promise((resolve) => {
          resolveFirstAsk = resolve;
        })
    );

    const { rerender } = render(
      <IaConversationPanel
        symbol="AAPL"
        strategy="CASH_SECURED_PUT"
        contract={{ strike: 220, expiration: '2026-12-18', type: 'PUT' }}
        activeCoreIds={['TECNICO']}
        coreWeights={{ TECNICO: 1 }}
        coreResults={sampleCoreResults}
      />
    );

    // Enviar pregunta 1
    const sugBtn = screen.getByRole('button', { name: '¿Por qué emitiste este veredicto?' });
    fireEvent.click(sugBtn);

    expect(askSpy).toHaveBeenCalledTimes(1);

    // Cambiar la identidad de evaluación (p. ej., cambiar strike a 225)
    rerender(
      <IaConversationPanel
        symbol="AAPL"
        strategy="CASH_SECURED_PUT"
        contract={{ strike: 225, expiration: '2026-12-18', type: 'PUT' }}
        activeCoreIds={['TECNICO']}
        coreWeights={{ TECNICO: 1 }}
        coreResults={sampleCoreResults}
      />
    );

    // Resolver la primera promesa retrasada
    act(() => {
      resolveFirstAsk({
        answer: 'Respuesta vieja que debe ser descartada',
        suggestedQuestions: [],
        disclaimer: 'Disclaimer',
        status: 'SUCCESS',
      });
    });

    // La respuesta vieja NO debe aparecer
    expect(screen.queryByText('Respuesta vieja que debe ser descartada')).toBeNull();
  });

  it('IaConversationPanel: respeta activeCoreIds vacío [] sin fallback a los 7 cores (C-11)', async () => {
    const askSpy = vi.spyOn(api, 'askIaConversation').mockResolvedValue({
      answer: 'Análisis sin cores analíticos activos.',
      suggestedQuestions: [],
      disclaimer: 'Disclaimer',
      status: 'SUCCESS',
    });

    render(
      <IaConversationPanel
        symbol="AAPL"
        strategy="CASH_SECURED_PUT"
        activeCoreIds={[]}
        coreWeights={{}}
        coreResults={[]}
      />
    );

    const input = screen.getByPlaceholderText('Escribe una pregunta personalizada...');
    fireEvent.change(input, { target: { value: '¿Cómo evalúas sin cores?' } });
    fireEvent.keyDown(input, { key: 'Enter', code: 'Enter' });

    await waitFor(() => {
      expect(askSpy).toHaveBeenCalledTimes(1);
    });

    const callArg = askSpy.mock.calls[0][0];
    expect(callArg.activeCoreIds).toEqual([]);
  });

  it('CoreDiagnosisCard: muestra advertencia de desactualización y pasa isStale al panel si AI_APPLIED_CONFIG difiere (C-12)', () => {
    const staleIaResult: CoreResultDTO = {
      coreId: 'IA',
      version: '1.0.0',
      symbol: 'AAPL',
      strategy: 'CASH_SECURED_PUT',
      timeframe: '1Day',
      evaluatedAt: '2026-11-24T12:00:00.000Z',
      asOf: '2026-11-24T12:00:00.000Z',
      source: 'GOOGLE_GEMINI:gemini-2.5-flash',
      freshnessSeconds: 15,
      status: 'PASS',
      signal: 'BUY',
      score: 0.85,
      confidence: 0.90,
      explanation: 'Evaluación previa con sólo TECNICO.',
      limitations: [],
      evidence: [
        {
          metric: 'AI_APPLIED_CONFIG',
          observedValue: JSON.stringify({ activeCoreIds: ['TECNICO'], coreWeights: { TECNICO: 1 } }),
          thresholdValue: 'Configuración aplicada',
          interpretation: 'Cores activos y ponderaciones configuradas',
        },
      ],
    };

    render(
      <CoreDiagnosisCard
        coreId="IA"
        result={staleIaResult}
        conversationContext={{
          symbol: 'AAPL',
          strategy: 'CASH_SECURED_PUT',
          activeCoreIds: ['TECNICO', 'INDICADORES'], // Difiere de AI_APPLIED_CONFIG
          coreWeights: { TECNICO: 1, INDICADORES: 1 },
          coreResults: sampleCoreResults,
        }}
      />
    );

    // Ficha muestra el aviso de desactualización
    expect(screen.getByTestId('ia-stale-notice')).toBeDefined();
    expect(screen.getByText('Configuración de IA desactualizada (pendiente de reevaluación)')).toBeDefined();

    // Al desplegar conversación, se muestra el banner de stale
    fireEvent.click(screen.getByTestId('toggle-ia-conversation'));
    expect(screen.getByTestId('conversation-stale-banner')).toBeDefined();
  });

  it('CoreDiagnosisCard: filtra métricas de metadatos de las Top Señales Relevantes (W-26)', () => {
    const iaResultWithMeta: CoreResultDTO = {
      coreId: 'IA',
      version: '1.0.0',
      symbol: 'AAPL',
      strategy: 'CASH_SECURED_PUT',
      timeframe: '1Day',
      evaluatedAt: '2026-11-24T12:00:00.000Z',
      asOf: '2026-11-24T12:00:00.000Z',
      source: 'GOOGLE_GEMINI:gemini-2.5-flash',
      freshnessSeconds: 15,
      status: 'PASS',
      signal: 'BUY',
      score: 0.85,
      confidence: 0.90,
      explanation: 'Evaluación con metadatos y señales.',
      limitations: [],
      evidence: [
        { metric: 'AI_VERDICT', observedValue: 'CALL', thresholdValue: 'CALL', interpretation: 'Veredicto' },
        { metric: 'AI_FALLBACK_DECISION', observedValue: 'NONE', thresholdValue: 'NONE', interpretation: 'Fallback' },
        { metric: 'AI_APPLIED_CONFIG', observedValue: '{}', thresholdValue: '{}', interpretation: 'Config' },
        { metric: 'CONSENSUS_SCORE', observedValue: 0.82, thresholdValue: 0.7, interpretation: 'Consenso' },
        { metric: 'CONSENSUS_CONFIDENCE', observedValue: 0.88, thresholdValue: 0.7, interpretation: 'Confianza consenso' },
        { metric: '#1_TOP_SIGNAL', observedValue: 0.95, thresholdValue: 0.8, interpretation: 'Soporte dinámico clave en 220' },
      ],
    };

    render(
      <CoreDiagnosisCard
        coreId="IA"
        result={iaResultWithMeta}
      />
    );

    const signalsBlock = screen.getByTestId('ai-top-signals');
    expect(signalsBlock).toBeDefined();
    expect(screen.getByText('#1_TOP_SIGNAL')).toBeDefined();
    expect(screen.getByText('Soporte dinámico clave en 220')).toBeDefined();

    // Metadatos no deben aparecer en la lista de señales
    expect(screen.queryByText('AI_VERDICT')).toBeNull();
    expect(screen.queryByText('AI_FALLBACK_DECISION')).toBeNull();
    expect(screen.queryByText('AI_APPLIED_CONFIG')).toBeNull();
    expect(screen.queryByText('CONSENSUS_SCORE')).toBeNull();
    expect(screen.queryByText('CONSENSUS_CONFIDENCE')).toBeNull();
  });

  it('IaConversationPanel: omite iaResult cuando isStale es true para no enviar síntesis desactualizada como oficial', async () => {
    const askSpy = vi.spyOn(api, 'askIaConversation').mockResolvedValue({
      answer: 'Análisis conversacional sin sesgo de síntesis desactualizada.',
      suggestedQuestions: [],
      disclaimer: 'Disclaimer',
      status: 'SUCCESS',
    });

    const sampleIa: CoreResultDTO = {
      coreId: 'IA',
      version: '1.0.0',
      symbol: 'AAPL',
      strategy: 'CASH_SECURED_PUT',
      timeframe: '1Day',
      evaluatedAt: '2026-11-24T12:00:00.000Z',
      asOf: '2026-11-24T12:00:00.000Z',
      source: 'GOOGLE_GEMINI:gemini-2.5-flash',
      freshnessSeconds: 15,
      status: 'PASS',
      signal: 'BUY',
      score: 0.85,
      confidence: 0.90,
      explanation: 'Síntesis desactualizada',
      limitations: [],
      evidence: [],
    };

    render(
      <IaConversationPanel
        symbol="AAPL"
        strategy="CASH_SECURED_PUT"
        activeCoreIds={['TECNICO']}
        coreWeights={{ TECNICO: 1 }}
        coreResults={sampleCoreResults}
        iaResult={sampleIa}
        isStale={true}
      />
    );

    const sugBtn = screen.getByRole('button', { name: '¿Por qué emitiste este veredicto?' });
    fireEvent.click(sugBtn);

    await waitFor(() => {
      expect(askSpy).toHaveBeenCalledTimes(1);
    });

    const callArg = askSpy.mock.calls[0][0];
    expect(callArg.iaResult).toBeUndefined();
  });

  it('IaConversationPanel: muestra el error en alerta sin agregarlo como mensaje del asistente si status es ERROR', async () => {
    vi.spyOn(api, 'askIaConversation').mockResolvedValue({
      answer: 'El servicio excedió la cuota de peticiones.',
      suggestedQuestions: [],
      disclaimer: 'Disclaimer',
      status: 'ERROR',
      errorCode: 'LLM_RATE_LIMITED',
    });

    render(
      <IaConversationPanel
        symbol="AAPL"
        strategy="CASH_SECURED_PUT"
        activeCoreIds={['TECNICO']}
        coreWeights={{ TECNICO: 1 }}
        coreResults={sampleCoreResults}
      />
    );

    const sugBtn = screen.getByRole('button', { name: '¿Por qué emitiste este veredicto?' });
    fireEvent.click(sugBtn);

    await waitFor(() => {
      expect(screen.getByRole('alert')).toBeDefined();
    });

    expect(screen.getByRole('alert').textContent).toContain('[LLM_RATE_LIMITED] El servicio excedió la cuota de peticiones.');
    expect(screen.queryByTestId('ia-msg-model')).toBeNull();
  });

  it('IaConversationPanel: resetea la conversación si cambia la huella de resultados con el mismo asOf', async () => {
    vi.spyOn(api, 'askIaConversation').mockResolvedValue({
      answer: 'Respuesta inicial.',
      suggestedQuestions: [],
      disclaimer: 'Disclaimer',
      status: 'SUCCESS',
    });

    const initialResults: CoreResultDTO[] = [
      {
        ...sampleCoreResults[0],
        score: 0.70,
        evaluatedAt: '2026-11-24T12:00:00.000Z',
      },
    ];

    const { rerender } = render(
      <IaConversationPanel
        symbol="AAPL"
        strategy="CASH_SECURED_PUT"
        activeCoreIds={['TECNICO']}
        coreWeights={{ TECNICO: 1 }}
        coreResults={initialResults}
      />
    );

    fireEvent.click(screen.getByRole('button', { name: '¿Por qué emitiste este veredicto?' }));

    await waitFor(() => {
      expect(screen.getByText('Respuesta inicial.')).toBeDefined();
    });

    // Reevaluación con el mismo asOf pero nuevo evaluatedAt y score
    const updatedResults: CoreResultDTO[] = [
      {
        ...sampleCoreResults[0],
        score: 0.95,
        evaluatedAt: '2026-11-24T12:05:00.000Z',
      },
    ];

    rerender(
      <IaConversationPanel
        symbol="AAPL"
        strategy="CASH_SECURED_PUT"
        activeCoreIds={['TECNICO']}
        coreWeights={{ TECNICO: 1 }}
        coreResults={updatedResults}
      />
    );

    // La conversación previa debe haberse reseteado
    expect(screen.queryByText('Respuesta inicial.')).toBeNull();
  });
});
