/** [IND-15-D/E], [IND-16-A/B/C] e [IND-17] sobre `evaluateIndicadores` con parámetros declarados. */
import { describe, expect, it } from 'vitest';
import { context, SERIES } from './testSeries.mjs';
import { evaluateIndicadores } from './evaluator.js';
import { IndicadoresInputError, parseIndicadoresInput } from './input.js';

const ev = (dto: ReturnType<typeof evaluateIndicadores>, metric: string) => dto.evidence.find((e) => e.metric === metric);

describe('IND-15-E entrada', () => {
  it('sin parámetros no añade la clave a la entrada parseada', () => {
    expect('parameters' in parseIndicadoresInput(context('COVERED_CALL', SERIES.seriesA(30)))).toBe(false);
  });
  it('fusiona parciales con los predeterminados', () => {
    const parsed = parseIndicadoresInput(context('COVERED_CALL', SERIES.seriesA(30), { parameters: { rsiLower: 30 } }));
    expect(parsed.parameters).toMatchObject({ rsiLower: 30, rsiUpper: 65, rsiPeriod: 14 });
  });
  it.each([
    [{ desconocido: 1 }, 'parameters.desconocido'],
    [{ macdFast: 26, macdSlow: 12 }, 'parameters.macdSlow'],
    [{ passScore: 1.2 }, 'parameters.passScore'],
  ])('IND-15-D rechaza %o identificando el parámetro', (parameters, path) => {
    let error: unknown;
    try { evaluateIndicadores(context('COVERED_CALL', SERIES.seriesA(260), { parameters })); } catch (e) { error = e; }
    expect(error).toBeInstanceOf(IndicadoresInputError);
    expect((error as IndicadoresInputError).path).toBe(path);
  });
});

describe('IND-16 histórico mínimo y textos efectivos', () => {
  it('IND-16-A EMA larga 250 con 220 velas es UNAVAILABLE y pide 250', () => {
    const dto = evaluateIndicadores(context('COVERED_CALL', SERIES.seriesA(220), { parameters: { emaLong: 250 } }));
    expect(dto.status).toBe('UNAVAILABLE');
    expect(dto.limitations).toContain('Histórico insuficiente: 220 velas elegibles; se requieren 250.');
    expect(ev(dto, 'closedCandles')?.thresholdValue).toBe(250);
  });
  it('EMA larga 100 evalúa con 150 velas, que no bastan con los predeterminados', () => {
    expect(evaluateIndicadores(context('COVERED_CALL', SERIES.seriesA(150))).status).toBe('UNAVAILABLE');
    const dto = evaluateIndicadores(context('COVERED_CALL', SERIES.seriesA(150), { parameters: { emaLong: 100 } }));
    expect(['PASS', 'FAIL']).toContain(dto.status);
  });
  it('IND-16-B rawScore y closedCandles publican los valores efectivos', () => {
    const dto = evaluateIndicadores(context('CASH_SECURED_PUT', SERIES.seriesA(200), { parameters: { passScore: 0.6, emaLong: 100 } }));
    expect(ev(dto, 'rawScore')?.thresholdValue).toBe(0.6);
    expect(ev(dto, 'closedCandles')?.thresholdValue).toBe(100);
  });
  it('umbrales e interpretaciones usan los valores declarados con el formato vigente', () => {
    const dto = evaluateIndicadores(context('COVERED_CALL', SERIES.seriesA(260), { parameters: {
      rsiPeriod: 10, rsiLower: 30, rsiUpper: 70, emaShort: 10, emaMedium: 30, emaLong: 100, macdFast: 8, macdSlow: 21,
      macdSignal: 5, adxPeriod: 10, adxFavorableMin: 10, adxFavorableMax: 30, adxUnfavorable: 40,
      bollingerPeriod: 15, bollingerMultiplier: 2.5 } }));
    expect(ev(dto, 'rsi14')).toMatchObject({ thresholdValue: '<30 CSP; >70 CC', interpretation: 'RSI10 de Wilder; igualdades30/70 neutrales.' });
    expect(ev(dto, 'ema20')?.thresholdValue).toBe('EMA10 > EMA30 > EMA100 o inversa estricta');
    expect(ev(dto, 'ema20')?.interpretation).toContain('Periodo efectivo: 10.');
    expect(ev(dto, 'ema200')?.thresholdValue).toBe('Cierre respecto a EMA100');
    expect(ev(dto, 'macd')?.thresholdValue).toBe('EMA8-EMA21');
    expect(ev(dto, 'macdSignal')).toMatchObject({ thresholdValue: 'EMA5 de MACD', interpretation: 'Semilla de 5 MACD válidos.' });
    expect(ev(dto, 'adx14')?.thresholdValue).toBe('10..30 favorable; >40 desfavorable');
    expect(ev(dto, 'adx14')?.interpretation).toContain('Periodo efectivo: 10.');
    expect(ev(dto, 'bollingerUpper')?.thresholdValue).toBe('SMA15+2.5sigma');
    expect(ev(dto, 'bollingerLower')?.thresholdValue).toBe('SMA15-2.5sigma');
    expect(ev(dto, 'bollingerSigma')?.thresholdValue).toBe('Desviación poblacional, divisor15');
    expect(ev(dto, 'closedCandles')?.thresholdValue).toBe(100);
  });
  it('IND-16-C la evidencia parameters solo aparece si algún parámetro difiere', () => {
    const base = evaluateIndicadores(context('COVERED_CALL', SERIES.seriesA(260)));
    const same = evaluateIndicadores(context('COVERED_CALL', SERIES.seriesA(260), { parameters: { rsiLower: 35 } }));
    const changed = evaluateIndicadores(context('COVERED_CALL', SERIES.seriesA(260), { parameters: { rsiLower: 30 } }));
    expect(ev(base, 'parameters')).toBeUndefined();
    expect(same).toEqual(base);
    const record = ev(changed, 'parameters')!;
    expect(record.thresholdValue).toBe('Predeterminados D05');
    expect(String(record.observedValue).split('; ')).toHaveLength(16);
    expect(record.observedValue).toContain('rsiLower=30');
    expect(record.interpretation).toContain('rsiLower');
    expect(changed.evidence.at(-1)?.metric).toBe('parameters');
  });
});

describe('IND-17 identificador de política', () => {
  it('A: con parámetros distintos la evidencia policy y la explicación lo nombran', () => {
    const dto = evaluateIndicadores(context('COVERED_CALL', SERIES.seriesA(260), { parameters: { passScore: 0.6 } }));
    expect(ev(dto, 'policy')?.observedValue).toBe('indicadores-policy/1+USER_MODIFIED');
    expect(dto.explanation).toContain('política indicadores-policy/1+USER_MODIFIED');
  });
  it('B: con predeterminados sigue siendo indicadores-policy/1', () => {
    const dto = evaluateIndicadores(context('COVERED_CALL', SERIES.seriesA(260), { parameters: { passScore: 0.7 } }));
    expect(ev(dto, 'policy')?.observedValue).toBe('indicadores-policy/1');
    expect(dto.explanation).toContain('política indicadores-policy/1:');
  });
});
