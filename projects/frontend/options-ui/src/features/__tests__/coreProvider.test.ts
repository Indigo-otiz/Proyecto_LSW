import { describe, it, expect, vi } from 'vitest';
import type { Candle } from '@sixseven/contracts';
import { ASOF, baseRequest, syntheticCandles } from './helpers';
import {
  LocalCoreEvaluationProvider,
  toClosedBars,
  type CandleSeries,
} from '../confluence/coreProvider';
import { computeConfluence } from '../confluence/confluenceAdapter';
import { CORE_IDS } from '../confluence/confluenceTypes';

describe('LocalCoreEvaluationProvider (task 1.3)', () => {
  const provider = new LocalCoreEvaluationProvider();

  it('devuelve un CoreResultDTO por cada uno de los siete cores, en orden canónico', async () => {
    const results = await provider.evaluate(baseRequest());
    expect(results.map((r) => r.coreId)).toEqual([...CORE_IDS]);
    for (const r of results) {
      expect(r.symbol).toBe('AAPL');
      expect(r.strategy).toBe('CASH_SECURED_PUT');
      expect(r.asOf).toBe(ASOF);
      expect(r.score).toBeGreaterThanOrEqual(0);
      expect(r.score).toBeLessThanOrEqual(1);
    }
  });

  it('C03, C04 y C07 se evalúan con datos de mercado; C05 y C06 degradan a UNAVAILABLE sin inventar datos', async () => {
    const results = await provider.evaluate(baseRequest());
    const by = Object.fromEntries(results.map((r) => [r.coreId, r]));
    expect(by.TECNICO.status).not.toBe('UNAVAILABLE');
    expect(by.INDICADORES.status).not.toBe('UNAVAILABLE');
    expect(['PASS', 'FAIL']).toContain(by.MONTE_CARLO.status);
    expect(by.FUNDAMENTAL.status).toBe('UNAVAILABLE');
    expect(by.INSTITUCIONAL.status).toBe('UNAVAILABLE');
    expect(by.NOTICIAS.status).toBe('UNAVAILABLE');
    expect(by.NOTICIAS.limitations.join(' ')).toContain('no expone noticias');
    // Sin cuenta ni observación técnica de estrategia: C02 tampoco inventa.
    expect(by.ESTRATEGIA_PROPIA.status).toBe('UNAVAILABLE');
  });

  it('la confluencia sobre estos resultados neutraliza los cores sin datos y es evaluable', async () => {
    const results = await provider.evaluate(baseRequest());
    const s = computeConfluence(results, CORE_IDS, {}, { symbol: 'AAPL', strategy: 'CASH_SECURED_PUT', asOf: ASOF });
    expect(s.state).toBe('EVALUABLE');
    expect(s.neutralizedCount).toBeGreaterThanOrEqual(4);
    expect(s.label).toContain('cores sin datos suficientes');
  });

  it('velas FALLBACK no son datos reales: técnico e indicadores pasan a UNAVAILABLE', async () => {
    const req = baseRequest();
    const results = await provider.evaluate({ ...req, candles: { ...req.candles!, source: 'FALLBACK' } });
    const by = Object.fromEntries(results.map((r) => [r.coreId, r]));
    expect(by.TECNICO.status).toBe('UNAVAILABLE');
    expect(by.INDICADORES.status).toBe('UNAVAILABLE');
  });

  it('sin opción ni spot, Monte Carlo es UNAVAILABLE (sin IV ni prima inventadas)', async () => {
    const results = await provider.evaluate(baseRequest({ option: null, spot: null }));
    expect(results.find((r) => r.coreId === 'MONTE_CARLO')?.status).toBe('UNAVAILABLE');
    expect(results.find((r) => r.coreId === 'TECNICO')?.status).toBe('UNAVAILABLE');
  });

  it('only restringe la evaluación (etapa 1 del escaneo omite Monte Carlo)', async () => {
    const results = await provider.evaluate(baseRequest({ only: ['TECNICO', 'INDICADORES'] }));
    expect(results.map((r) => r.coreId)).toEqual(['TECNICO', 'INDICADORES']);
  });

  it('con datos suministrados por un proveedor real/fixture, C05 evalúa y genera su DTO', async () => {
    const results = await provider.evaluate(baseRequest({
      supplementary: {
        FUNDAMENTAL: {
          fundamentalInput: {
            observedAt: '2026-09-30T00:00:00.000Z',
            source: 'TEST_FIXTURE',
            metrics: { eps: 2.5, revenueGrowthYoY: 0.08, debtToEquity: 1.2, operatingMargin: 0.15, currentRatio: 1.5, quickRatio: 1.1 },
            policy: {
              id: 'FIXTURE-ONLY', approvalRef: 'TEST-ONLY-NOT-PRODUCTION', maxDebtToEquity: 2, minCurrentRatio: 1, minQuickRatio: 0.8,
              vetoCurrentRatio: 0.8, vetoQuickRatio: 0.5, ccMaxDebtToEquity: 3, ccMinOperatingMargin: 0.12,
              ccLiquidityMinOperatingMargin: 0.15, maxObservationAgeSeconds: 15_552_000,
            },
          },
        },
      },
    }));
    expect(results.find((r) => r.coreId === 'FUNDAMENTAL')?.status).toBe('PASS');
  });

  it('el proveedor es determinista: misma entrada, mismo resultado (sin reloj ni azar)', async () => {
    const a = await provider.evaluate(baseRequest());
    const b = await provider.evaluate(baseRequest());
    expect(b).toEqual(a);
  });

  it('el Core de IA sintetiza dinámicamente los cores activos sin mocks fijos (C-01, C-02)', async () => {
    // Cuando solo IA está activo sin cores analíticos
    const onlyIa = await provider.evaluate(baseRequest({ only: ['IA'] }));
    expect(onlyIa).toHaveLength(1);
    expect(onlyIa[0]!.status).toBe('UNAVAILABLE');
    expect(onlyIa[0]!.explanation).toContain('requiere al menos un core analítico activo');

    // Con técnico e indicadores activos con datos
    const withCores = await provider.evaluate(baseRequest({
      only: ['TECNICO', 'INDICADORES', 'IA'],
      candles: { bars: syntheticCandles(200, '2026-11-10T05:00:00.000Z'), timeframe: '1Day', source: 'ALPACA', asOf: ASOF },
    }));
    const iaResult = withCores.find((r) => r.coreId === 'IA');
    expect(iaResult).toBeDefined();
    expect(iaResult!.status).not.toBe('UNAVAILABLE');
    expect(iaResult!.source).toBe('LOCAL_DETERMINISTIC_SYNTHESIS');
    expect(iaResult!.explanation).toContain('Consenso Cuantitativo Local');
  });

  it('invoca el evaluador remoto de IA si está provisto (C-02)', async () => {
    const mockRemote = vi.fn().mockResolvedValue({
      coreId: 'IA',
      version: '1.0.0',
      symbol: 'AAPL',
      strategy: 'CASH_SECURED_PUT',
      timeframe: '1Day',
      evaluatedAt: ASOF,
      asOf: ASOF,
      source: 'GOOGLE_GEMINI:gemini-2.5-flash',
      freshnessSeconds: 0,
      status: 'PASS',
      signal: 'BUY',
      score: 0.95,
      confidence: 0.95,
      explanation: 'Evaluación remota real de Gemini invocada desde frontend',
      limitations: [],
      evidence: [],
    });

    const remoteProvider = new LocalCoreEvaluationProvider(undefined, mockRemote);
    const results = await remoteProvider.evaluate(baseRequest({
      only: ['TECNICO', 'INDICADORES', 'IA'],
      candles: { bars: syntheticCandles(200, '2026-11-10T05:00:00.000Z'), timeframe: '1Day', source: 'ALPACA', asOf: ASOF },
    }));

    expect(mockRemote).toHaveBeenCalledTimes(1);
    const ia = results.find((r) => r.coreId === 'IA');
    expect(ia?.source).toBe('GOOGLE_GEMINI:gemini-2.5-flash');
    expect(ia?.score).toBe(0.95);
  });
});

describe('toClosedBars', () => {
  it('excluye la vela diaria aún no cerrada respecto de asOf', () => {
    const bars = syntheticCandles(3, '2026-11-10T05:00:00.000Z');
    const series: CandleSeries = { bars, timeframe: '1Day', source: 'ALPACA', asOf: ASOF };
    expect(toClosedBars(series, '2026-11-10T05:00:00.000Z')).toHaveLength(3);
    expect(toClosedBars(series, '2026-11-09T12:00:00.000Z')).toHaveLength(2);
  });
});
