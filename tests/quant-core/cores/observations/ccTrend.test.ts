import { describe, expect, it } from 'vitest';
import { available } from '@sixseven/contracts';
import {
  CC_TREND_POLICY, classifyCcTrend, observeCcTrendFromHistory,
} from '../../../../projects/packages/quant-core/src/cores/observations/strategyObservations.js';

/**
 * [D1-05] rev. 7 (v2-integridad-estrategia-propia-cartera): tendencia CC objetiva de Estrategia propia.
 * Sintético TEST-ONLY: velas diarias cerradas; nunca un veredicto de TECNICO o INDICADORES.
 */
const DAY = 86_400_000;
function dailyContext(closes: number[], over: { timeframe?: string; asOfShift?: number; strategy?: string } = {}) {
  const start = Date.parse('2026-06-01T13:30:00Z');
  const bars = closes.map((close, i) => {
    const open = start + i * DAY;
    return { candle: { timestamp: new Date(open).toISOString(), time: open / 1000,
      open: close, close, high: close * 1.01, low: close * 0.99, volume: 1000 },
    closedAt: new Date(open + 6.5 * 3_600_000).toISOString() };
  });
  const asOf = new Date(Date.parse(bars.at(-1)!.closedAt) + (over.asOfShift ?? 0)).toISOString();
  return { symbol: 'TEST', strategy: (over.strategy ?? 'COVERED_CALL') as 'COVERED_CALL', timeframe: over.timeframe ?? '1Day', asOf,
    evaluatedAt: new Date(Date.parse(asOf) + 60_000).toISOString(),
    technicalInput: { inputId: 'TEST-CC-TREND', currency: 'USD', strike: Math.max(...closes) * 1.1,
      policy: { id: 'TEST-C03', version: '1', pivotLeft: 1, pivotRight: 1, minTouchSeparationBars: 3,
        levelToleranceFraction: 0.01, maxHistoryAgeSeconds: 432000, maxQuoteAgeSeconds: 345600, ccMaxDistanceFraction: 0.05 },
      history: available({ seriesId: 'TEST-DAILY', symbol: 'TEST', timeframe: over.timeframe ?? '1Day', source: 'TEST-HISTORY',
        priceAdjustment: 'RAW', historicalRange: { from: bars[0]!.candle.timestamp, to: asOf }, bars }),
      quote: available({ symbol: 'TEST', source: 'TEST-QUOTE', spot: closes.at(-1)!,
        observedAt: new Date(Date.parse(asOf) - 60_000).toISOString() }) } };
}
/** 60 closes: flat at 100 for the first 40, then a linear move so the last 20-session return is `ret`. */
function closesWithReturn(ret: number, n = 60): number[] {
  const flat = Array.from({ length: n - 20 }, () => 100);
  return [...flat, ...Array.from({ length: 20 }, (_, i) => 100 * (1 + ret * (i + 1) / 20))];
}
const WEEK = 7 * 86_400;

describe('[D1-05] clasificación objetiva de la tendencia CC', () => {
  it('política explícita: 20 sesiones, media de 50, bandas 3 % y 8 %, solo 1Day', () => {
    expect(CC_TREND_POLICY).toMatchObject({ smaSessions: 50, returnSessions: 20, neutralMaxAbsReturn: 0.03,
      slightlyBullishMaxReturn: 0.08, timeframe: '1Day' });
    expect(Object.isFrozen(CC_TREND_POLICY)).toBe(true);
  });

  it.each([
    [0, 'NEUTRAL'], [0.03, 'NEUTRAL'], [-0.03, 'NEUTRAL'], [0.05, 'SLIGHTLY_BULLISH'], [0.08, 'SLIGHTLY_BULLISH'],
    [0.0801, 'OTHER'], [-0.0301, 'OTHER'], [-0.10, 'OTHER'], [0.15, 'OTHER'],
  ] as const)('rendimiento de 20 sesiones %s → %s (fronteras inclusivas)', (ret, trend) => {
    expect(classifyCcTrend(closesWithReturn(ret))?.trend).toBe(trend);
  });

  it('subida moderada con el cierre bajo la media de 50 sesiones → OTHER', () => {
    // 30 sesiones en 130 y después una caída a 100 seguida de una subida del 5 %: cierre 105 < media 50.
    const closes = [...Array.from({ length: 30 }, () => 130), ...Array.from({ length: 10 }, () => 100), ...closesWithReturn(0.05, 20 + 0).slice(-20)];
    const c = classifyCcTrend([...Array.from({ length: 0 }), ...closes])!;
    expect(c.periodReturn).toBeGreaterThan(0.03);
    expect(c.lastClose).toBeLessThan(c.sma);
    expect(c.trend).toBe('OTHER');
  });

  it('historial insuficiente o inválido → sin clasificación (nunca se inventa)', () => {
    expect(classifyCcTrend(closesWithReturn(0, 49))).toBeUndefined();
    expect(classifyCcTrend([...closesWithReturn(0, 59), Number.NaN])).toBeUndefined();
    expect(classifyCcTrend([...closesWithReturn(0, 59), 0])).toBeUndefined();
  });
});

describe('[D1-05] observación CC derivada del historial verificado', () => {
  it('D1-05-A: velas diarias suficientes → observación disponible con método, versión, fuente y fecha del último cierre', () => {
    const ctx = dailyContext(closesWithReturn(0.05));
    const { observation, trace } = observeCcTrendFromHistory(ctx, WEEK);
    expect(observation.availability).toBe('AVAILABLE');
    expect(observation.value).toMatchObject({ trend: 'SLIGHTLY_BULLISH', method: CC_TREND_POLICY.id, version: CC_TREND_POLICY.version,
      source: 'TEST-HISTORY', symbol: 'TEST', observedAt: ctx.technicalInput.history.value!.bars.at(-1)!.closedAt });
    expect(trace[0]!.metric).toBe('OBS.CC.TEST:' + ctx.asOf + ':cc-trend');
    expect(trace[0]!.observedValue).toContain('"periodReturn"');
  });

  it('D1-05-B: caída de más del 3 % → OTHER (rechazo determinado, no ausencia)', () => {
    const { observation } = observeCcTrendFromHistory(dailyContext(closesWithReturn(-0.06)), WEEK);
    expect(observation.value?.trend).toBe('OTHER');
  });

  it.each([
    ['menos de 50 sesiones', () => dailyContext(closesWithReturn(0, 30)), 'DEPENDENCY_UNAVAILABLE'],
    ['timeframe no diario', () => dailyContext(closesWithReturn(0), { timeframe: '1Hour' }), 'NOT_PROVIDED'],
    ['historial antiguo', () => dailyContext(closesWithReturn(0), { asOfShift: 30 * DAY }), undefined],
  ] as const)('D1-05-C: %s → UNAVAILABLE con causa', (_name, make, code) => {
    const { observation } = observeCcTrendFromHistory(make(), WEEK);
    expect(observation.availability).toBe('UNAVAILABLE');
    if (code) expect(observation.reason?.code).toBe(code);
  });

  it('no se evalúa para CSP', () => {
    const { observation } = observeCcTrendFromHistory(dailyContext(closesWithReturn(0), { strategy: 'CASH_SECURED_PUT' }), WEEK);
    expect(observation.availability).toBe('UNAVAILABLE');
  });

  it('determinista y sin mutar el contexto', () => {
    const ctx = dailyContext(closesWithReturn(0.02));
    const before = JSON.stringify(ctx);
    expect(observeCcTrendFromHistory(ctx, WEEK)).toEqual(observeCcTrendFromHistory(ctx, WEEK));
    expect(JSON.stringify(ctx)).toBe(before);
  });
});
