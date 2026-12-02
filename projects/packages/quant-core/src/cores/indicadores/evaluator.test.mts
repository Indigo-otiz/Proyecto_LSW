import { CoreEvidenceSchema, CoreResultDTOSchema, type CoreResultDTO, type CoreStrategy } from '@sixseven/contracts';
import { describe, expect, it } from 'vitest';
import { evaluateIndicadores } from './evaluator.js';
import { IndicadoresInputError } from './input.js';

const start = Date.parse('2026-11-01T00:00:00Z');
const flat = Array<number>(200).fill(100);
const pulse = [...Array<number>(199).fill(100), 113];

function input(closes: readonly number[] = flat, options: {
  closedBars?: number; ageSeconds?: number; strategy?: CoreStrategy; limit?: number;
} = {}) {
  const cutoff = start + (options.closedBars ?? closes.length) * 3_600_000;
  return {
    symbol: ' aapl ', strategy: options.strategy ?? 'COVERED_CALL', timeframe: '1Hour',
    asOf: new Date(cutoff).toISOString(),
    evaluatedAt: new Date(cutoff + (options.ageSeconds ?? 0) * 1000).toISOString(),
    source: ' ALPACA ', seriesSymbol: 'AAPL', seriesTimeframe: '1Hour',
    priceAdjustment: 'RAW', freshnessLimitSeconds: options.limit ?? 3600,
    bars: closes.map((close, i) => ({
      candle: { timestamp: new Date(start + i * 3_600_000).toISOString(), time: start / 1000 + i * 3600,
        open: close, high: close, low: close, close, volume: 10 },
      closedAt: new Date(start + (i + 1) * 3_600_000).toISOString(),
    })),
  };
}

function observed(result: CoreResultDTO, metric: string) {
  const record = result.evidence.find((item) => item.metric === metric);
  expect(record, `Debe existir evidencia ${metric}`).toBeDefined();
  return record!.observedValue;
}

function expectNumber(actual: number | string, expected: number) {
  expect(typeof actual).toBe('number');
  expect(Math.abs((actual as number) - expected)).toBeLessThanOrEqual(1e-10 + 1e-9 * Math.abs(expected));
}

describe('T11 / IND-11/12: DTO real, estados y señales', () => {
  it.each([
    { name: 'PASS', closes: pulse, age: 0, status: 'PASS', signal: 'SELL', score: 0.9, confidence: 1 },
    { name: 'FAIL', closes: flat, age: 0, status: 'FAIL', signal: 'HOLD', score: 0.5, confidence: 1 },
    { name: 'UNAVAILABLE', closes: flat.slice(0, 199), age: 0, status: 'UNAVAILABLE', signal: 'NONE', score: 0, confidence: 0 },
    { name: 'DEGRADED', closes: pulse, age: 3601, status: 'DEGRADED', signal: 'NONE', score: 0, confidence: 0 },
  ])('$name pasa el schema real y contiene exactamente los16 campos', ({ closes, age, status, signal, score, confidence }) => {
    const result = evaluateIndicadores(input(closes, { ageSeconds: age }));
    expect(result).toMatchObject({ status, signal, score, confidence, coreId: 'INDICADORES', symbol: 'AAPL' });
    expect(CoreResultDTOSchema.safeParse(result).success).toBe(true);
    expect(Object.keys(result).sort()).toEqual([
      'coreId', 'version', 'symbol', 'strategy', 'timeframe', 'evaluatedAt', 'asOf', 'source',
      'freshnessSeconds', 'status', 'signal', 'score', 'confidence', 'explanation', 'limitations', 'evidence',
    ].sort());
    for (const record of result.evidence) {
      expect(CoreEvidenceSchema.safeParse(record).success).toBe(true);
      const keys = Object.keys(record).filter((key) => key !== 'outcome').sort();
      expect(keys).toEqual(['metric', 'observedValue', 'thresholdValue', 'interpretation'].sort());
    }
  });

  it('rechaza campos extra, score fuera de rango y evidencia de forma inválida con el contrato compartido', () => {
    const result = evaluateIndicadores(input());
    expect(CoreResultDTOSchema.safeParse({ ...result, extra: true }).success).toBe(false);
    expect(CoreResultDTOSchema.safeParse({ ...result, score: 1.1 }).success).toBe(false);
    expect(CoreResultDTOSchema.safeParse({ ...result, evidence: [{ metric: 'rsi14', observedValue: [] }] }).success).toBe(false);
  });

  it('el impulso tras199 cierres planos produce el resultado matemático CC0.90', () => {
    const result = evaluateIndicadores(input(pulse));
    // RSI100, histograma112/135, EMA alcista, ADX50/7 neutral y cierre sobre banda superior.
    expectNumber(observed(result, 'rsi14'), 100);
    expectNumber(observed(result, 'macd'), 28 / 27);
    expectNumber(observed(result, 'macdSignal'), 28 / 135);
    expectNumber(observed(result, 'macdHistogram'), 112 / 135);
    expectNumber(observed(result, 'ema20'), 100 + 26 / 21);
    expectNumber(observed(result, 'ema50'), 100 + 26 / 51);
    expectNumber(observed(result, 'ema200'), 100 + 13 / 200);
    expectNumber(observed(result, 'adx14'), 50 / 7);
    expectNumber(observed(result, 'bollingerMiddle'), 100 + 13 / 20);
    expectNumber(observed(result, 'bollingerSigma'), 13 * Math.sqrt(19) / 20);
    expect(['rsi', 'macd', 'ema', 'adx', 'bollinger'].map((name) => observed(result, `vote.${name}`)))
      .toEqual([1, 1, 1, 0.5, 1]);
    expect(observed(result, 'rawScore')).toBe(0.9);
    expect(result).toMatchObject({ status: 'PASS', signal: 'SELL', score: 0.9, confidence: 1 });
  });

  it('CSP reutiliza las mismas métricas pero invierte RSI/Bollinger: FAIL0.50 con confidence1', () => {
    const result = evaluateIndicadores(input(pulse, { strategy: 'CASH_SECURED_PUT' }));
    expect(['rsi', 'macd', 'ema', 'adx', 'bollinger'].map((name) => observed(result, `vote.${name}`)))
      .toEqual([0, 1, 1, 0.5, 0]);
    expect(result).toMatchObject({ status: 'FAIL', signal: 'HOLD', score: 0.5, confidence: 1 });
    expect(result.limitations.join(' ')).toContain('efectivo reservado');
  });

  it('el veto real de EMA conserva rawScore y motivo, con confidence1 aunque FAIL', () => {
    const result = evaluateIndicadores(input(Array.from({ length: 200 }, (_, i) => 300 - i)));
    expect(result).toMatchObject({ status: 'FAIL', signal: 'HOLD', score: 0, confidence: 1 });
    expect(observed(result, 'vote.ema')).toBe(0);
    expect(observed(result, 'veto')).toBe(1);
    expect(result.evidence.find((item) => item.metric === 'veto')!.interpretation).toContain('bajista estricta');
    expect(typeof observed(result, 'rawScore')).toBe('number');
  });
});

describe('T11 / IND-08: frescura y prioridad de estados', () => {
  it.each([
    [0, 'PASS', 1], [3599.999, 'PASS', 1], [3600, 'PASS', 1], [3600.001, 'DEGRADED', 0],
  ] as const)('edad%s segundos respeta el límite inclusivo3600', (ageSeconds, status, confidence) => {
    const result = evaluateIndicadores(input(pulse, { ageSeconds }));
    expect(result.freshnessSeconds).toBe(ageSeconds);
    expect(result.status).toBe(status);
    expect(result.confidence).toBe(confidence);
    expect(observed(result, 'freshnessSeconds')).toBe(ageSeconds);
  });

  it('un cálculo completo vencido conserva diagnóstico, pero suprime score, señal y confidence', () => {
    const result = evaluateIndicadores(input(pulse, { ageSeconds: 7200 }));
    expect(result).toMatchObject({ status: 'DEGRADED', signal: 'NONE', score: 0, confidence: 0 });
    expect(observed(result, 'rawScore')).toBe(0.9);
    expect(result.limitations.join(' ')).toContain('supera el límite');
  });

  it('la antigüedad se mide desde closedAt, no desde el corte asOf', () => {
    const context = input(pulse);
    const lastClose = context.asOf;
    context.asOf = new Date(Date.parse(lastClose) + 3_600_000).toISOString();
    context.evaluatedAt = new Date(Date.parse(lastClose) + 3_600_001).toISOString();
    const result = evaluateIndicadores(context);
    expect(result.freshnessSeconds).toBe(3600.001);
    expect(result.status).toBe('DEGRADED');
    expect(observed(result, 'lastClosedAt')).toBe(lastClose);
    expect(result.asOf).toBe(context.asOf);
  });

  it.each([0, 1, 199])('con%s velas y edad excesiva prevalece UNAVAILABLE sobre DEGRADED', (length) => {
    const result = evaluateIndicadores(input(flat.slice(0, length), { ageSeconds: 7200 }));
    expect(result).toMatchObject({ status: 'UNAVAILABLE', signal: 'NONE', score: 0, confidence: 0 });
    expect(observed(result, 'closedCandles')).toBe(length);
  });

  it('sin velas usa evaluatedAt-asOf y declara que no mide la edad de datos', () => {
    const result = evaluateIndicadores(input([], { ageSeconds: 25 }));
    expect(result.freshnessSeconds).toBe(25);
    expect(observed(result, 'lastClosedAt')).toBe('NO_DISPONIBLE');
    expect(observed(result, 'rawScore')).toBe('NO_DISPONIBLE');
    expect(result.limitations.join(' ')).toContain('no representa la edad real');
  });

  it('si todas las velas son futuras, conserva contexto y no utiliza ninguna', () => {
    const result = evaluateIndicadores(input(pulse, { closedBars: 0, ageSeconds: 60 }));
    expect(result).toMatchObject({ status: 'UNAVAILABLE', freshnessSeconds: 60, score: 0, confidence: 0 });
    expect(observed(result, 'closedCandles')).toBe(0);
    expect(observed(result, 'close')).toBe('NO_DISPONIBLE');
  });

  it('200 entradas finitas con suma desbordada producen ausencia explícita y DTO válido', () => {
    const result = evaluateIndicadores(input(Array(200).fill(Number.MAX_VALUE)));
    expect(result).toMatchObject({ status: 'UNAVAILABLE', signal: 'NONE', score: 0, confidence: 0 });
    expect(observed(result, 'ema200')).toBe('NO_DISPONIBLE');
    expect(result.limitations.join(' ')).toContain('error numérico');
    expect(CoreResultDTOSchema.safeParse(result).success).toBe(true);
    for (const record of result.evidence) {
      if (typeof record.observedValue === 'number') expect(Number.isFinite(record.observedValue)).toBe(true);
    }
  });
});

describe('T11: evidencia, validación y determinismo', () => {
  it('conserva procedencia, ajuste, contexto, política y las cinco familias sin campos adicionales', () => {
    const context = { ...input(), priceAdjustment: 'SPLIT_ADJUSTED', source: ' CACHE ' };
    const result = evaluateIndicadores(context);
    expect(result).toMatchObject({ symbol: 'AAPL', strategy: 'COVERED_CALL', timeframe: '1Hour',
      asOf: context.asOf, evaluatedAt: context.evaluatedAt, source: 'CACHE', version: 'indicadores/1' });
    expect(observed(result, 'source')).toBe('CACHE');
    expect(observed(result, 'priceAdjustment')).toBe('SPLIT_ADJUSTED');
    expect(observed(result, 'policy')).toBe('indicadores-policy/1');
    expect(result.evidence.filter((item) => item.metric.startsWith('vote.'))).toHaveLength(5);
    expect(new Set(result.evidence.map((item) => item.metric)).size).toBe(result.evidence.length);
    for (const metric of ['rsi14', 'ema20', 'ema50', 'ema200', 'macd', 'macdSignal', 'macdHistogram',
      'macdCross', 'plusDi14', 'minusDi14', 'dx14', 'adx14', 'bollingerMiddle', 'bollingerSigma',
      'bollingerUpper', 'bollingerLower', 'percentB', 'bandwidth', 'bandwidthChange', 'confidence']) {
      observed(result, metric);
    }
    expect(result.explanation).toContain('no probabilidad de éxito');
    expect(result.explanation).toContain('no vende acciones ni ejecuta órdenes');
    expect(result.limitations.join(' ')).toContain('No se acredita cobertura');
    expect(result.limitations.join(' ')).toContain('declarados por el llamador');
  });

  it('conserva la advertencia ADX>35 sin confundir fuerza con dirección', () => {
    const result = evaluateIndicadores(input(Array.from({ length: 200 }, (_, i) => 100 + i)));
    expectNumber(observed(result, 'adx14'), 100);
    expect(result.limitations.join(' ')).toContain('sin indicar dirección');
    expect(observed(result, 'veto')).toBe(0);
  });

  it('la entrada inválida arroja el error existente antes de producir un DTO', () => {
    const context = input();
    context.bars[0]!.candle.close = NaN;
    expect(() => evaluateIndicadores(context)).toThrow(IndicadoresInputError);
    expect(() => evaluateIndicadores({ ...input(), strategy: 'OTRA' })).toThrow(IndicadoresInputError);
  });

  it('rechaza tiempos contradictorios y límite no positivo mediante la validación existente', () => {
    const context = input();
    expect(() => evaluateIndicadores({ ...context, evaluatedAt: new Date(start).toISOString() })).toThrow(IndicadoresInputError);
    expect(() => evaluateIndicadores({ ...context, freshnessLimitSeconds: 0 })).toThrow(IndicadoresInputError);
  });

  it('un sufijo futuro válido no altera ninguna parte del DTO', () => {
    const base = evaluateIndicadores(input(pulse));
    const extended = evaluateIndicadores(input([...pulse, 200, 50], { closedBars: 200 }));
    expect(extended).toEqual(base);
  });

  it('valida y evalúa entradas congeladas sin mutarlas ni utilizar un reloj implícito', () => {
    const context = input(pulse);
    for (const bar of context.bars) { Object.freeze(bar.candle); Object.freeze(bar); }
    Object.freeze(context.bars);
    Object.freeze(context);
    const snapshot = JSON.stringify(context);
    expect(evaluateIndicadores(context)).toEqual(evaluateIndicadores(context));
    expect(JSON.stringify(context)).toBe(snapshot);
  });

  it('[COR-05]-C/D/H/I/J publica outcome en votos, métricas de familia, rawScore, veto, histórico y frescura', () => {
    const byMetric = (dto: CoreResultDTO, name: string) => dto.evidence.find((item) => item.metric === name)!;

    const ccPass = evaluateIndicadores(input(pulse, { strategy: 'COVERED_CALL' }));
    expect(byMetric(ccPass, 'vote.rsi').outcome).toBe('PASS');
    expect(byMetric(ccPass, 'rsi14').outcome).toBe('PASS');
    expect(byMetric(ccPass, 'vote.macd').outcome).toBe('PASS');
    expect(byMetric(ccPass, 'macdHistogram').outcome).toBe('PASS');
    expect(byMetric(ccPass, 'vote.ema').outcome).toBe('PASS');
    expect(byMetric(ccPass, 'ema20').outcome).toBe('PASS');
    expect(byMetric(ccPass, 'vote.adx').outcome).toBe('NOT_APPLICABLE');
    expect(byMetric(ccPass, 'adx14').outcome).toBe('NOT_APPLICABLE');
    expect(byMetric(ccPass, 'vote.bollinger').outcome).toBe('PASS');
    expect(byMetric(ccPass, 'bollingerUpper').outcome).toBe('PASS');
    expect('outcome' in byMetric(ccPass, 'bollingerLower')).toBe(false);
    expect(byMetric(ccPass, 'rawScore').outcome).toBe('PASS');
    expect(byMetric(ccPass, 'veto').outcome).toBe('PASS');
    expect(byMetric(ccPass, 'closedCandles').outcome).toBe('PASS');
    expect(byMetric(ccPass, 'freshnessSeconds').outcome).toBe('PASS');

    for (const metric of ['close', 'ema50', 'ema200', 'macd', 'macdSignal', 'bollingerMiddle', 'policy', 'source']) {
      expect('outcome' in byMetric(ccPass, metric), metric).toBe(false);
    }

    const cspFail = evaluateIndicadores(input(pulse, { strategy: 'CASH_SECURED_PUT' }));
    expect(byMetric(cspFail, 'vote.rsi').outcome).toBe('FAIL');
    expect(byMetric(cspFail, 'rsi14').outcome).toBe('FAIL');
    expect(byMetric(cspFail, 'vote.bollinger').outcome).toBe('FAIL');
    expect(byMetric(cspFail, 'bollingerLower').outcome).toBe('FAIL');
    expect('outcome' in byMetric(cspFail, 'bollingerUpper')).toBe(false);
    expect(byMetric(cspFail, 'rawScore').outcome).toBe('FAIL');

    const vetoDto = evaluateIndicadores(input(Array.from({ length: 200 }, (_, i) => 300 - i)));
    expect(byMetric(vetoDto, 'veto').outcome).toBe('FAIL');
    expect(byMetric(vetoDto, 'vote.ema').outcome).toBe('FAIL');
    expect(byMetric(vetoDto, 'rawScore').outcome).toBe('FAIL');

    // El umbral de rawScore y el veto son reglas independientes (design, decisión 2).
    const vetoWithLowThreshold = evaluateIndicadores({
      ...input(Array.from({ length: 200 }, (_, i) => 300 - i)),
      parameters: { passScore: 0.1 },
    });
    expect(vetoWithLowThreshold.status).toBe('FAIL');
    expect(vetoWithLowThreshold.score).toBe(0);
    expect(byMetric(vetoWithLowThreshold, 'rawScore').observedValue).toBeGreaterThanOrEqual(0.1);
    expect(byMetric(vetoWithLowThreshold, 'rawScore').outcome).toBe('PASS');
    expect(byMetric(vetoWithLowThreshold, 'veto').outcome).toBe('FAIL');

    const shortDto = evaluateIndicadores(input(flat.slice(0, 199)));
    expect(byMetric(shortDto, 'closedCandles').outcome).toBe('FAIL');
    expect(byMetric(shortDto, 'rawScore').outcome).toBe('UNAVAILABLE');
    expect(byMetric(shortDto, 'vote.ema').outcome).toBe('UNAVAILABLE');

    const noBarsDto = evaluateIndicadores({ ...input([]), bars: [] });
    expect(byMetric(noBarsDto, 'freshnessSeconds').outcome).toBe('UNAVAILABLE');
    const staleDto = evaluateIndicadores(input(pulse, { ageSeconds: 3601 }));
    expect(byMetric(staleDto, 'freshnessSeconds').outcome).toBe('FAIL');

    const edited = evaluateIndicadores({
      ...input(pulse, { strategy: 'COVERED_CALL' }),
      parameters: { passScore: 0.95, adxFavorableMin: 5 },
    });
    expect(byMetric(edited, 'adx14').outcome).toBe('PASS');
    expect(byMetric(edited, 'vote.adx').outcome).toBe('PASS');
    expect(byMetric(edited, 'rawScore').outcome).toBe('PASS');
    const stricterPassScore = evaluateIndicadores({
      ...input(pulse, { strategy: 'COVERED_CALL' }),
      parameters: { passScore: 0.95 },
    });
    expect(byMetric(stricterPassScore, 'rawScore').outcome).toBe('FAIL');
  });
});
