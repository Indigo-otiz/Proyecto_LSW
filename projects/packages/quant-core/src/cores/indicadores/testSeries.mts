/**
 * Series deterministas de prueba (design D9 de `v2-umbrales-editables-cores`) y contexto de evaluación diario.
 * Solo para pruebas: el build de quant-core compila únicamente los archivos `.ts` de `src`.
 */
import type { CoreStrategy } from '@sixseven/contracts';

/** Serie determinista de D9 (a), con apertura igual al cierre anterior. */
function seriesA(length: number) {
  const out: { open: number; high: number; low: number; close: number }[] = [];
  let previous = 100;
  for (let t = 0; t < length; t++) {
    const close = 100 + 10 * Math.sin(t / 7) + 0.05 * t;
    const open = t === 0 ? close : previous;
    out.push({ open, close, high: Math.max(open, close) + 1 + 0.5 * Math.abs(Math.sin(t / 3)),
      low: Math.min(open, close) - 1 - 0.5 * Math.abs(Math.cos(t / 5)) });
    previous = close;
  }
  return out;
}

/** Serie D9 (b): tramo plano de 30 velas y gap de +8 % en t = 150. */
function seriesB(length: number) {
  return seriesA(length).map((c, t) => {
    if (t >= 100 && t < 130) return { open: 100, high: 100, low: 100, close: 100 };
    const k = t >= 150 ? 1.08 : 1;
    return { open: c.open * k, high: c.high * k, low: c.low * k, close: c.close * k };
  }).map((c, t, all) => {
    // Recalcular apertura tras el ajuste para conservar la continuidad declarada.
    const open = t === 0 ? c.close : all[t - 1]!.close;
    return { open, close: c.close, high: Math.max(c.high, open, c.close), low: Math.min(c.low, open, c.close) };
  });
}

export function context(strategy: CoreStrategy, candles: ReturnType<typeof seriesA>, extra: Record<string, unknown> = {}) {
  const start = Date.parse('2026-01-02T00:00:00Z');
  const day = 86_400_000;
  const cutoff = start + candles.length * day;
  return {
    symbol: 'AAPL', strategy, timeframe: '1Day',
    asOf: new Date(cutoff).toISOString(), evaluatedAt: new Date(cutoff + 60_000).toISOString(),
    source: 'FIXTURE', seriesSymbol: 'AAPL', seriesTimeframe: '1Day', priceAdjustment: 'RAW',
    freshnessLimitSeconds: 3 * 86_400,
    bars: candles.map((c, i) => ({
      candle: { timestamp: new Date(start + i * day).toISOString(), time: (start + i * day) / 1000, volume: 1000, ...c },
      closedAt: new Date(start + (i + 1) * day).toISOString(),
    })),
    ...extra,
  };
}

/** Serie (c): tendencia alcista sostenida con pequeña oscilación, para cubrir un resultado PASS. */
function seriesC(length: number) {
  const out: { open: number; high: number; low: number; close: number }[] = [];
  for (let t = 0; t < length; t++) {
    const close = 50 + 0.4 * t + 0.6 * Math.sin(t / 2);
    const open = t === 0 ? close : out[t - 1]!.close;
    out.push({ open, close, high: Math.max(open, close) + 0.3, low: Math.min(open, close) - 0.3 });
  }
  return out;
}

export const SERIES = { seriesA, seriesB, seriesC };
