import { describe, expect, it } from 'vitest';
import {
  changedIndicadoresParameters, dominantIndicadoresHistoryParameter, INDICADORES_DEFAULT_PARAMETERS, requiredIndicadoresBars,
  resolveIndicadoresParameters, validateIndicadoresParameters,
} from './parameters.js';

const paths = (value: unknown) => validateIndicadoresParameters(value).map((issue) => issue.path);

describe('IND-15 predeterminados', () => {
  it('reproducen la política D05 y están congelados', () => {
    expect(INDICADORES_DEFAULT_PARAMETERS).toEqual({
      rsiPeriod: 14, rsiLower: 35, rsiUpper: 65, macdFast: 12, macdSlow: 26, macdSignal: 9,
      emaShort: 20, emaMedium: 50, emaLong: 200, adxPeriod: 14, adxFavorableMin: 15, adxFavorableMax: 25,
      adxUnfavorable: 35, bollingerPeriod: 20, bollingerMultiplier: 2, passScore: 0.7,
    });
    expect(Object.isFrozen(INDICADORES_DEFAULT_PARAMETERS)).toBe(true);
    expect(validateIndicadoresParameters({})).toEqual([]);
    expect(validateIndicadoresParameters({ ...INDICADORES_DEFAULT_PARAMETERS })).toEqual([]);
  });

  it('IND-15-E fusiona parámetros parciales y detecta cambios', () => {
    expect(resolveIndicadoresParameters({ rsiLower: 30 })).toEqual({ ...INDICADORES_DEFAULT_PARAMETERS, rsiLower: 30 });
    expect(changedIndicadoresParameters({ rsiLower: 30, rsiUpper: 65 })).toEqual(['rsiLower']);
    expect(changedIndicadoresParameters({})).toEqual([]);
  });
});

describe('IND-15-D reglas de coherencia', () => {
  it('rechaza claves desconocidas y valores no numéricos', () => {
    expect(paths({ rsiPeriodo: 10 })).toEqual(['parameters.rsiPeriodo']);
    expect(paths({ rsiPeriod: '10' })).toEqual(['parameters.rsiPeriod']);
    expect(paths({ passScore: Number.NaN })).toEqual(['parameters.passScore']);
    expect(paths(null)).toEqual(['parameters']);
    expect(paths([1])).toEqual(['parameters']);
  });

  it.each([
    ['periodo no entero', { rsiPeriod: 10.5 }, 'parameters.rsiPeriod'],
    ['periodo menor que 2', { bollingerPeriod: 1 }, 'parameters.bollingerPeriod'],
    ['MACD invertido', { macdFast: 26, macdSlow: 12 }, 'parameters.macdSlow'],
    ['EMA media ≤ corta', { emaShort: 50, emaMedium: 20 }, 'parameters.emaMedium'],
    ['EMA larga ≤ media', { emaMedium: 200, emaLong: 200 }, 'parameters.emaLong'],
    ['RSI invertido', { rsiLower: 70, rsiUpper: 30 }, 'parameters.rsiUpper'],
    ['RSI inferior 0', { rsiLower: 0 }, 'parameters.rsiLower'],
    ['RSI superior 100', { rsiUpper: 100 }, 'parameters.rsiUpper'],
    ['ADX mínimo negativo', { adxFavorableMin: -1 }, 'parameters.adxFavorableMin'],
    ['ADX mínimo > máximo', { adxFavorableMin: 30 }, 'parameters.adxFavorableMax'],
    ['ADX máximo > desfavorable', { adxFavorableMax: 40 }, 'parameters.adxUnfavorable'],
    ['ADX desfavorable > 100', { adxUnfavorable: 101 }, 'parameters.adxUnfavorable'],
    ['multiplicador 0', { bollingerMultiplier: 0 }, 'parameters.bollingerMultiplier'],
    ['puntuación 0', { passScore: 0 }, 'parameters.passScore'],
    ['puntuación 1.2', { passScore: 1.2 }, 'parameters.passScore'],
    ['histórico > 1000', { emaLong: 1001 }, 'parameters.emaLong'],
  ])('%s', (_name, value, path) => {
    expect(paths(value)).toContain(path);
  });

  it('acepta las fronteras válidas', () => {
    expect(validateIndicadoresParameters({ rsiPeriod: 2, adxFavorableMin: 0, adxFavorableMax: 0, adxUnfavorable: 0,
      passScore: 1, emaLong: 1000 })).toEqual([]);
    expect(validateIndicadoresParameters({ adxFavorableMin: 25, adxUnfavorable: 25, adxFavorableMax: 25 })).toEqual([]);
  });
});

describe('IND-16 histórico mínimo', () => {
  it('vale 200 con los predeterminados', () => {
    expect(requiredIndicadoresBars()).toBe(200);
    expect(requiredIndicadoresBars(INDICADORES_DEFAULT_PARAMETERS)).toBe(200);
  });
  it.each([
    ['EMA larga', { emaLong: 250 }, 250],
    ['MACD lenta + señal − 1', { emaShort: 5, emaMedium: 8, emaLong: 10, macdSlow: 40, macdSignal: 10 }, 49],
    ['2 × ADX', { emaShort: 5, emaMedium: 8, emaLong: 10, adxPeriod: 30 }, 60],
    ['RSI + 1', { emaShort: 5, emaMedium: 8, emaLong: 10, rsiPeriod: 70 }, 71],
    ['Bollinger', { emaShort: 5, emaMedium: 8, emaLong: 10, bollingerPeriod: 90 }, 90],
  ])('término %s', (_name, value, expected) => {
    expect(requiredIndicadoresBars(value)).toBe(expected);
  });
});

describe('IND-16 parámetro que fija el histórico', () => {
  it.each([
    [{}, 'emaLong'],
    [{ emaShort: 5, emaMedium: 8, emaLong: 10, macdSlow: 40, macdSignal: 10 }, 'macdSlow'],
    [{ adxPeriod: 150 }, 'adxPeriod'],
    [{ emaShort: 5, emaMedium: 8, emaLong: 10, rsiPeriod: 70 }, 'rsiPeriod'],
    [{ emaShort: 5, emaMedium: 8, emaLong: 10, bollingerPeriod: 90 }, 'bollingerPeriod'],
  ] as const)('%o lo fija %s', (value, key) => {
    expect(dominantIndicadoresHistoryParameter(value)).toBe(key);
  });
  it('el error de histórico > 1000 se atribuye al parámetro dominante', () => {
    expect(validateIndicadoresParameters({ adxPeriod: 501 }).map((issue) => issue.path)).toEqual(['parameters.adxPeriod']);
  });
});
