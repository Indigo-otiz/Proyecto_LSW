/** [IND-15-B], [IND-17] y aviso ADX con niveles declarados en la consolidación D05. */
import { describe, expect, it } from 'vitest';
import { classifyIndicators, consolidateIndicators, type IndicatorMetrics } from './confluence.js';
import { INDICADORES_DEFAULT_PARAMETERS, resolveIndicadoresParameters } from './parameters.js';

const neutral: IndicatorMetrics = {
  close: 100, rsi: 50, macdHistogram: 0, ema20: 100, ema50: 100, ema200: 100,
  adx: 30, bollingerUpper: 110, bollingerLower: 90,
};

describe('IND-15-B niveles RSI declarados', () => {
  const p = resolveIndicadoresParameters({ rsiLower: 30, rsiUpper: 70 });
  it.each([
    ['CASH_SECURED_PUT', [29.99, 30, 32, 70, 70.01], [1, 0.5, 0.5, 0.5, 0]],
    ['COVERED_CALL', [29.99, 30, 68, 70, 70.01], [0, 0.5, 0.5, 0.5, 1]],
  ] as const)('%s vota según 30/70 con igualdades neutrales', (strategy, values, expected) => {
    values.forEach((rsi, i) => expect(classifyIndicators(strategy, { ...neutral, rsi }, p).rsi).toBe(expected[i]));
  });
  it('con predeterminados 32 sigue siendo favorable para CSP', () => {
    expect(classifyIndicators('CASH_SECURED_PUT', { ...neutral, rsi: 32 }).rsi).toBe(1);
  });
});

describe('Niveles ADX y puntuación mínima declarados', () => {
  const p = resolveIndicadoresParameters({ adxFavorableMin: 10, adxFavorableMax: 30, adxUnfavorable: 40, passScore: 0.6 });
  it('ADX vota con los niveles declarados y el aviso sigue a adxUnfavorable', () => {
    expect(classifyIndicators('CASH_SECURED_PUT', { ...neutral, adx: 30 }, p).adx).toBe(1);
    expect(classifyIndicators('CASH_SECURED_PUT', { ...neutral, adx: 38 }, p).adx).toBe(0.5);
    expect(classifyIndicators('CASH_SECURED_PUT', { ...neutral, adx: 40.5 }, p).adx).toBe(0);
    expect(consolidateIndicators('CASH_SECURED_PUT', { ...neutral, adx: 38 }, p).warnings).toEqual([]);
    expect(consolidateIndicators('CASH_SECURED_PUT', { ...neutral, adx: 41 }, p).warnings)
      .toEqual(['ADX > 40: fuerza elevada sin indicar dirección; no constituye un veto propio.']);
  });
  it('PASS usa passScore: 0.60 aprueba con 0.6 y no con el predeterminado', () => {
    const metrics = { ...neutral, rsi: 30, adx: 38 };
    expect(consolidateIndicators('CASH_SECURED_PUT', metrics, p)).toMatchObject({ rawScore: 0.6, status: 'PASS' });
    expect(consolidateIndicators('CASH_SECURED_PUT', { ...metrics, adx: 30 })).toMatchObject({ status: 'FAIL' });
  });
  it('el veto EMA no es parametrizable', () => {
    const result = consolidateIndicators('CASH_SECURED_PUT',
      { ...neutral, rsi: 20, macdHistogram: 1, ema20: 110, ema50: 120, ema200: 130, adx: 20 }, p);
    expect(result).toMatchObject({ score: 0, status: 'FAIL', veto: true });
  });
});

describe('IND-17 identificador de política', () => {
  it('añade +USER_MODIFIED solo si algún parámetro difiere', () => {
    expect(consolidateIndicators('COVERED_CALL', neutral).policy).toBe('indicadores-policy/1');
    expect(consolidateIndicators('COVERED_CALL', neutral, { ...INDICADORES_DEFAULT_PARAMETERS }).policy).toBe('indicadores-policy/1');
    expect(consolidateIndicators('COVERED_CALL', neutral, resolveIndicadoresParameters({ passScore: 0.6 })).policy)
      .toBe('indicadores-policy/1+USER_MODIFIED');
    expect(consolidateIndicators('COVERED_CALL', { ...neutral, rsi: null }, resolveIndicadoresParameters({ rsiPeriod: 10 })).policy)
      .toBe('indicadores-policy/1+USER_MODIFIED');
  });
});
