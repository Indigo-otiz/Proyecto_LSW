import { CandleSchema, type CoreStrategy } from '@sixseven/contracts';
import { describe, expect, it } from 'vitest';
import { calculateAdx14 } from './adx.js';
import { calculateBollinger20 } from './bollinger.js';
import { classifyIndicators, consolidateIndicators, type IndicatorMetrics } from './confluence.js';
import { calculateMacd } from './macd.js';
import { calculateEmas } from './movingAverages.js';
import { calculateRsi14 } from './rsi.js';

const strategies: CoreStrategy[] = ['CASH_SECURED_PUT', 'COVERED_CALL'];
const neutral: IndicatorMetrics = {
  close: 100, rsi: 50, macdHistogram: 0, ema20: 100, ema50: 100, ema200: 100,
  adx: 30, bollingerUpper: 110, bollingerLower: 90,
};

describe('T10 / IND-09: clasificación exacta por estrategia', () => {
  it.each(strategies)('RSI: límites35/65 y lados estrictos para %s', (strategy) => {
    const expected = strategy === 'CASH_SECURED_PUT' ? [1, 1, 0.5, 0.5, 0.5, 0, 0] : [0, 0, 0.5, 0.5, 0.5, 1, 1];
    [0, 34.999, 35, 50, 65, 65.001, 100].forEach((rsi, i) => {
      expect(classifyIndicators(strategy, { ...neutral, rsi }).rsi).toBe(expected[i]);
    });
  });

  it.each(strategies)('MACD: signo del histograma, sin epsilon para %s', (strategy) => {
    const table = [[-1, 0], [-Number.EPSILON, 0], [0, 0.5], [Number.EPSILON, 1], [1, 1]];
    for (const [histogram, expected] of table) {
      expect(classifyIndicators(strategy, { ...neutral, macdHistogram: histogram! }).macd).toBe(expected);
    }
  });

  it.each(strategies)('EMA: alineaciones estrictas, igualdades y mezclas para %s', (strategy) => {
    const table = [
      { close: 100, ema20: 90, ema50: 80, ema200: 70, vote: 1 },
      { close: 100, ema20: 110, ema50: 120, ema200: 130, vote: 0 },
      { close: 100, ema20: 100, ema50: 100, ema200: 100, vote: 0.5 },
      { close: 70, ema20: 90, ema50: 80, ema200: 70, vote: 0.5 },
      { close: 130, ema20: 110, ema50: 120, ema200: 130, vote: 0.5 },
      { close: 100, ema20: 90, ema50: 90, ema200: 70, vote: 0.5 },
      { close: 100, ema20: 90, ema50: 70, ema200: 70, vote: 0.5 },
      { close: 100, ema20: 110, ema50: 110, ema200: 130, vote: 0.5 },
      { close: 100, ema20: 110, ema50: 130, ema200: 130, vote: 0.5 },
      { close: 100, ema20: 80, ema50: 90, ema200: 70, vote: 0.5 },
      { close: 60, ema20: 90, ema50: 80, ema200: 70, vote: 0.5 },
      { close: 140, ema20: 110, ema50: 120, ema200: 130, vote: 0.5 },
    ];
    for (const { vote, ...ema } of table) expect(classifyIndicators(strategy, { ...neutral, ...ema }).ema).toBe(vote);
  });

  it.each(strategies)('ADX: fronteras15/25/35 y ambos lados para %s', (strategy) => {
    for (const [adx, expected] of [[0, 0.5], [14.999, 0.5], [15, 1], [25, 1], [25.001, 0.5], [35, 0.5], [35.001, 0], [100, 0]]) {
      expect(classifyIndicators(strategy, { ...neutral, adx: adx! }).adx).toBe(expected);
    }
  });

  it.each(strategies)('Bollinger: toque, exterior e interior para %s', (strategy) => {
    const expected = strategy === 'CASH_SECURED_PUT' ? [1, 1, 0.5, 0, 0] : [0, 0, 0.5, 1, 1];
    [89, 90, 100, 110, 111].forEach((close, i) => {
      expect(classifyIndicators(strategy, { ...neutral, close }).bollinger).toBe(expected[i]);
    });
  });

  it.each(strategies)('bandas colapsadas son neutrales antes de comparar extremos para %s', (strategy) => {
    for (const close of [99, 100, 101]) {
      expect(classifyIndicators(strategy, { ...neutral, close, bollingerUpper: 100, bollingerLower: 100 }).bollinger).toBe(0.5);
    }
  });
});

describe('T10 / IND-10: consolidación y veto', () => {
  it('dos familias favorables y tres neutrales producen0.70/PASS, sin exigir otro mínimo', () => {
    const result = consolidateIndicators('CASH_SECURED_PUT', { ...neutral, rsi: 30, bollingerLower: 100 });
    expect(result.votes).toEqual({ rsi: 1, macd: 0.5, ema: 0.5, adx: 0.5, bollinger: 1 });
    expect(result.rawScore).toBe(0.7);
    expect(result.score).toBe(0.7);
    expect(result.status).toBe('PASS');
    expect(result.veto).toBe(false);
    expect(result.policy).toBe('indicadores-policy/1');
  });

  it('suma3.0 da0.60/FAIL; cinco neutrales dan0.50/FAIL', () => {
    expect(consolidateIndicators('CASH_SECURED_PUT', { ...neutral, rsi: 30 }))
      .toMatchObject({ rawScore: 0.6, score: 0.6, status: 'FAIL', veto: false });
    expect(consolidateIndicators('CASH_SECURED_PUT', neutral))
      .toMatchObject({ rawScore: 0.5, score: 0.5, status: 'FAIL' });
  });

  it.each(strategies)('EMA bajista veta rawScore0.80, conserva el motivo para %s', (strategy) => {
    const result = consolidateIndicators(strategy, { ...neutral,
      rsi: strategy === 'CASH_SECURED_PUT' ? 30 : 70,
      macdHistogram: 1, ema20: 110, ema50: 120, ema200: 130, adx: 20,
      bollingerLower: strategy === 'CASH_SECURED_PUT' ? 100 : 90,
      bollingerUpper: strategy === 'CASH_SECURED_PUT' ? 110 : 100,
    });
    expect(result).toMatchObject({ rawScore: 0.8, score: 0, status: 'FAIL', veto: true });
    expect(result.vetoReason).toBe('Alineación EMA bajista estricta según D05.');
  });

  it('ADX>35 advierte y vota0, pero no veta si las otras cuatro familias son favorables', () => {
    const result = consolidateIndicators('CASH_SECURED_PUT', { ...neutral,
      rsi: 30, macdHistogram: 1, ema20: 90, ema50: 80, ema200: 70, adx: 36, bollingerLower: 100 });
    expect(result).toMatchObject({ rawScore: 0.8, score: 0.8, status: 'PASS', veto: false });
    expect(result.warnings).toHaveLength(1);
    expect(consolidateIndicators('CASH_SECURED_PUT', { ...neutral, adx: 35 }).warnings).toEqual([]);
  });

  it('CC y CSP interpretan RSI/Bollinger de forma opuesta', () => {
    const metrics = { ...neutral, rsi: 30, bollingerLower: 100 };
    expect(consolidateIndicators('CASH_SECURED_PUT', metrics)).toMatchObject({ rawScore: 0.7, status: 'PASS' });
    expect(consolidateIndicators('COVERED_CALL', metrics)).toMatchObject({ rawScore: 0.3, status: 'FAIL' });
  });

  it.each(strategies)('las243 combinaciones de cinco votos mantienen pesos, umbral y veto para %s', (strategy) => {
    for (const r of [0, 1, 2]) for (const m of [0, 1, 2]) for (const e of [0, 1, 2])
      for (const a of [0, 1, 2]) for (const b of [0, 1, 2]) {
        // Cada unidad representa medio voto: suma/10 es la media de cinco familias.
        const put = strategy === 'CASH_SECURED_PUT';
        const ema = [{ ema20: 110, ema50: 120, ema200: 130 },
          { ema20: 100, ema50: 100, ema200: 100 }, { ema20: 90, ema50: 80, ema200: 70 }][e]!;
        const bands = b === 1 ? { bollingerLower: 90, bollingerUpper: 110 }
          : (b === 2) === put ? { bollingerLower: 100, bollingerUpper: 110 }
            : { bollingerLower: 90, bollingerUpper: 100 };
        const result = consolidateIndicators(strategy, { ...neutral, ...ema, ...bands,
          rsi: r === 1 ? 50 : (r === 2) === put ? 30 : 70, macdHistogram: m - 1,
          adx: [40, 30, 20][a]!,
        });
        const units = r + m + e + a + b;
        expect(result.votes).toEqual({ rsi: r / 2, macd: m / 2, ema: e / 2, adx: a / 2, bollinger: b / 2 });
        expect(result.rawScore).toBe(units / 10);
        expect(result.score).toBe(e === 0 ? 0 : units / 10);
        expect(result.status).toBe(e !== 0 && units >= 7 ? 'PASS' : 'FAIL');
        expect(result.veto).toBe(e === 0);
      }
  });
});

describe('T10: ausencia explícita, neutralidad y pureza', () => {
  it.each(Object.keys(neutral) as Array<keyof IndicatorMetrics>)('métrica %s ausente/no finita impide consolidar', (key) => {
    for (const value of [null, NaN, Infinity, -Infinity]) {
      const result = consolidateIndicators('CASH_SECURED_PUT', { ...neutral, [key]: value });
      const expected = key === 'close' ? ['ema', 'bollinger'] : key.startsWith('ema') ? ['ema']
        : key.startsWith('bollinger') ? ['bollinger'] : [key === 'macdHistogram' ? 'macd' : key];
      expect(result).toMatchObject({ rawScore: null, score: 0, status: 'UNAVAILABLE', veto: false });
      expect(result.unavailableFamilies).toEqual(expected);
      for (const family of expected) expect(result.votes[family as keyof typeof result.votes]).toBeNull();
    }
  });

  it('la ausencia prevalece sobre una EMA bajista: no emitir FAIL ni score parcial', () => {
    const result = consolidateIndicators('CASH_SECURED_PUT', { ...neutral, rsi: null, ema20: 110, ema50: 120, ema200: 130 });
    expect(result).toMatchObject({ status: 'UNAVAILABLE', score: 0, rawScore: null, veto: false });
    expect(result.votes.ema).toBe(0);
  });

  it('no añade votos por cruces MACD ni variaciones del ancho Bollinger', () => {
    const extended = { ...neutral, macdCross: 'BULLISH', bandwidthChange: 1 };
    expect(consolidateIndicators('CASH_SECURED_PUT', extended)).toEqual(consolidateIndicators('CASH_SECURED_PUT', neutral));
    expect(Object.keys(classifyIndicators('CASH_SECURED_PUT', extended))).toHaveLength(5);
  });

  it('no muta métricas congeladas y devuelve resultados deterministas', () => {
    const metrics = Object.freeze({ ...neutral });
    expect(consolidateIndicators('COVERED_CALL', metrics)).toEqual(consolidateIndicators('COVERED_CALL', metrics));
    expect(metrics).toEqual(neutral);
  });
});

describe('T10: reutilización de resultados matemáticos existentes', () => {
  it.each([199, 200])('conecta los cinco cálculos existentes con %s velas constantes', (length) => {
    const closes = Array<number>(length).fill(100);
    const candles = closes.map((close, i) => {
      const time = Date.parse('2026-11-01T00:00:00Z') / 1000 + i * 3600;
      return CandleSchema.parse({ timestamp: new Date(time * 1000).toISOString(), time,
        open: close, high: close, low: close, close, volume: 10 });
    });
    const ema = calculateEmas(closes);
    const bollinger = calculateBollinger20(closes);
    const metrics: IndicatorMetrics = {
      close: closes.at(-1) ?? null, rsi: calculateRsi14(closes).at(-1) ?? null,
      macdHistogram: calculateMacd(closes).histogram.at(-1) ?? null,
      ema20: ema.ema20.at(-1) ?? null, ema50: ema.ema50.at(-1) ?? null, ema200: ema.ema200.at(-1) ?? null,
      adx: calculateAdx14(candles).adx.at(-1) ?? null,
      bollingerUpper: bollinger.upper.at(-1) ?? null, bollingerLower: bollinger.lower.at(-1) ?? null,
    };
    const result = consolidateIndicators('CASH_SECURED_PUT', metrics);
    if (length === 199) {
      expect(result).toMatchObject({ status: 'UNAVAILABLE', rawScore: null, score: 0, unavailableFamilies: ['ema'] });
    } else {
      expect(result.votes).toEqual({ rsi: 0.5, macd: 0.5, ema: 0.5, adx: 0.5, bollinger: 0.5 });
      expect(result).toMatchObject({ status: 'FAIL', rawScore: 0.5, score: 0.5, unavailableFamilies: [] });
    }
  });
});
