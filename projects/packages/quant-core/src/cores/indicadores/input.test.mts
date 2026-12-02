import { describe, expect, it } from 'vitest';
import { CandleSchema } from '@sixseven/contracts';
import {
  IndicadoresInputError,
  parseIndicadoresInput,
  selectClosedCandles,
  type ClosedIndicatorCandle,
  type IndicadoresInput,
} from './input.js';

function makeBar(index = 0): ClosedIndicatorCandle {
  const start = Date.parse('2026-11-02T00:00:00Z') + index * 3_600_000;
  return {
    candle: {
      timestamp: new Date(start).toISOString(),
      time: start / 1000,
      open: 100,
      high: 101,
      low: 99,
      close: 100,
      volume: 10,
    },
    closedAt: new Date(start + 3_600_000).toISOString(),
  };
}

function makeInput(bars: readonly ClosedIndicatorCandle[] = [makeBar()]): IndicadoresInput {
  return {
    symbol: 'AAPL',
    strategy: 'CASH_SECURED_PUT',
    timeframe: '1Hour',
    asOf: '2026-11-02T02:00:00Z',
    evaluatedAt: '2026-11-02T03:00:00Z',
    bars,
    source: 'ALPACA',
    seriesSymbol: 'AAPL',
    seriesTimeframe: '1Hour',
    priceAdjustment: 'RAW',
    freshnessLimitSeconds: 3600,
  };
}

function expectInvalid(value: unknown, path: string): void {
  let caught: unknown;
  try {
    parseIndicadoresInput(value);
  } catch (error) {
    caught = error;
  }
  expect(caught).toBeInstanceOf(IndicadoresInputError);
  expect(caught).toMatchObject({ code: 'INVALID_INPUT', path });
}

describe('C04: contrato público de C01', () => {
  it('acepta una vela OHLCV y rechaza un precio cero', () => {
    const candle = {
      timestamp: '2026-11-02T00:00:00Z',
      time: Date.parse('2026-11-02T00:00:00Z') / 1000,
      open: 100,
      high: 101,
      low: 99,
      close: 100,
      volume: 10,
    };

    expect(CandleSchema.parse(candle)).toEqual(candle);
    expect(CandleSchema.safeParse({ ...candle, close: 0 }).success).toBe(false);
  });
});

describe('C04 T01: entrada y corte histórico (IND-01/02)', () => {
  it.each(['CASH_SECURED_PUT', 'COVERED_CALL'] as const)('normaliza símbolos para %s', (strategy) => {
    const parsed = parseIndicadoresInput({
      ...makeInput(), strategy, symbol: ' aapl ', seriesSymbol: 'aapl', source: ' ALPACA ',
    });
    expect(parsed.symbol).toBe('AAPL');
    expect(parsed.seriesSymbol).toBe('AAPL');
    expect(parsed.source).toBe('ALPACA');
    expect(parsed.strategy).toBe(strategy);
  });

  it('admite 1Day y ajuste por splits sin cambiar el contrato Candle', () => {
    const parsed = parseIndicadoresInput({
      ...makeInput(), timeframe: '1Day', seriesTimeframe: '1Day', priceAdjustment: 'SPLIT_ADJUSTED',
    });
    expect(parsed.seriesTimeframe).toBe('1Day');
    expect(parsed.priceAdjustment).toBe('SPLIT_ADJUSTED');
  });

  it.each([
    ['symbol', ' '],
    ['strategy', 'BUY_CALL'],
    ['timeframe', '1D'],
    ['seriesSymbol', 'MSFT'],
    ['seriesSymbol', undefined],
    ['seriesTimeframe', '1Day'],
    ['seriesTimeframe', undefined],
    ['asOf', undefined],
    ['asOf', '2026-11-02T02:00:00'],
    ['evaluatedAt', 'not-a-date'],
    ['source', ' '],
    ['priceAdjustment', 'UNKNOWN'],
    ['freshnessLimitSeconds', 0],
    ['freshnessLimitSeconds', -1],
    ['freshnessLimitSeconds', NaN],
    ['freshnessLimitSeconds', Infinity],
    ['freshnessLimitSeconds', '3600'],
    ['bars', undefined],
    ['bars', {}],
  ])('rechaza %s=%s con ruta saneada', (field, value) => {
    expectInvalid({ ...makeInput(), [field as string]: value }, field as string);
  });

  it('rechaza un contexto no objeto y un asOf posterior a evaluatedAt', () => {
    expectInvalid(null, 'context');
    expectInvalid({ ...makeInput(), asOf: '2026-11-02T04:00:00Z' }, 'asOf');
  });

  it.each([
    ['close', NaN, 'bars.0.candle.close'],
    ['high', Infinity, 'bars.0.candle.high'],
    ['open', 0, 'bars.0.candle.open'],
    ['low', -1, 'bars.0.candle.low'],
    ['volume', -1, 'bars.0.candle.volume'],
    ['high', 99, 'bars.0.candle'],
    ['low', 101, 'bars.0.candle'],
    ['time', 1, 'bars.0.candle.time'],
    ['timestamp', 'invalid', 'bars.0.candle.timestamp'],
  ])('valida la vela: %s=%s', (field, value, path) => {
    const original = makeBar();
    expectInvalid(makeInput([{ ...original, candle: { ...original.candle, [field]: value } }]), path);
  });

  it('rechaza velas sin wrapper o sin fecha de cierre', () => {
    expectInvalid({ ...makeInput(), bars: [null] }, 'bars.0');
    expectInvalid({ ...makeInput(), bars: [{ candle: makeBar().candle }] }, 'bars.0.closedAt');
    expectInvalid(makeInput([{ ...makeBar(), closedAt: '2026-11-01T23:00:00Z' }]), 'bars.0.closedAt');
  });

  it('rechaza orden invertido, duplicados y solapamientos sin ordenarlos silenciosamente', () => {
    expectInvalid(makeInput([makeBar(1), makeBar(0)]), 'bars.1');
    expectInvalid(makeInput([makeBar(0), makeBar(0)]), 'bars.1');
    expectInvalid(makeInput([
      { ...makeBar(0), closedAt: makeBar(1).closedAt }, makeBar(1),
    ]), 'bars.1');
    expectInvalid(makeInput([
      makeBar(0), { ...makeBar(1), closedAt: makeBar(0).closedAt },
    ]), 'bars.1');
  });

  it('acepta hasta 1000 velas y rechaza 1001 en vez de truncarlas', () => {
    const bars = Array.from({ length: 1001 }, (_, index) => makeBar(index));
    expect(parseIndicadoresInput(makeInput(bars.slice(0, 1000))).bars).toHaveLength(1000);
    expectInvalid(makeInput(bars), 'bars');
  });

  it('admite histórico vacío sin fabricar una vela', () => {
    expect(selectClosedCandles(parseIndicadoresInput(makeInput([])))).toEqual([]);
  });

  it('incluye el cierre exactamente en asOf y excluye velas todavía abiertas o futuras', () => {
    const parsed = parseIndicadoresInput(makeInput([makeBar(0), makeBar(1), makeBar(2)]));
    expect(selectClosedCandles(parsed)).toEqual([makeBar(0), makeBar(1)]);
    const beforeClose = { ...parsed, asOf: '2026-11-02T01:59:59Z' };
    expect(selectClosedCandles(beforeClose)).toEqual([makeBar(0)]);
  });

  it('compara instantes con offsets y conserva huecos sin interpolar', () => {
    const input = {
      ...makeInput([makeBar(0), makeBar(3)]),
      asOf: '2026-11-02T05:00:00+01:00',
      evaluatedAt: '2026-11-02T04:00:00Z',
    };
    expect(selectClosedCandles(parseIndicadoresInput(input))).toEqual([makeBar(0), makeBar(3)]);
  });

  it('agregar un sufijo futuro válido no cambia la selección en el mismo asOf', () => {
    const before = selectClosedCandles(parseIndicadoresInput(makeInput([makeBar(0), makeBar(1)])));
    const after = selectClosedCandles(parseIndicadoresInput(makeInput([
      makeBar(0), makeBar(1), makeBar(2), makeBar(3),
    ])));
    expect(after).toEqual(before);
  });

  it('acepta entradas congeladas, no las modifica y produce el mismo resultado al repetir', () => {
    const input = makeInput([makeBar(0), makeBar(1)]);
    for (const bar of input.bars) { Object.freeze(bar.candle); Object.freeze(bar); }
    Object.freeze(input.bars);
    Object.freeze(input);
    const before = structuredClone(input);
    const parsed = parseIndicadoresInput(input);
    expect(input).toEqual(before);
    expect(parsed).toEqual(parseIndicadoresInput(input));
    expect(parsed.bars).not.toBe(input.bars);
    expect(parsed.bars[0]?.candle).not.toBe(input.bars[0]?.candle);
  });
});
