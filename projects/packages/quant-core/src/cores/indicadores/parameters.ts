/**
 * Parámetros declarables de INDICADORES ([IND-15]). Los predeterminados reproducen exactamente la política D05
 * de C04; sin parámetros declarados el resultado del core es idéntico al anterior.
 */
export interface IndicadoresParameters {
  readonly rsiPeriod: number;
  readonly rsiLower: number;
  readonly rsiUpper: number;
  readonly macdFast: number;
  readonly macdSlow: number;
  readonly macdSignal: number;
  readonly emaShort: number;
  readonly emaMedium: number;
  readonly emaLong: number;
  readonly adxPeriod: number;
  readonly adxFavorableMin: number;
  readonly adxFavorableMax: number;
  readonly adxUnfavorable: number;
  readonly bollingerPeriod: number;
  readonly bollingerMultiplier: number;
  readonly passScore: number;
}

export type IndicadoresParameterKey = keyof IndicadoresParameters;

export const INDICADORES_DEFAULT_PARAMETERS: Readonly<IndicadoresParameters> = Object.freeze({
  rsiPeriod: 14,
  rsiLower: 35,
  rsiUpper: 65,
  macdFast: 12,
  macdSlow: 26,
  macdSignal: 9,
  emaShort: 20,
  emaMedium: 50,
  emaLong: 200,
  adxPeriod: 14,
  adxFavorableMin: 15,
  adxFavorableMax: 25,
  adxUnfavorable: 35,
  bollingerPeriod: 20,
  bollingerMultiplier: 2,
  passScore: 0.70,
});

const KEYS = Object.keys(INDICADORES_DEFAULT_PARAMETERS) as IndicadoresParameterKey[];
const PERIOD_KEYS: readonly IndicadoresParameterKey[] = [
  'rsiPeriod', 'macdFast', 'macdSlow', 'macdSignal', 'emaShort', 'emaMedium', 'emaLong', 'adxPeriod', 'bollingerPeriod',
];

/** Límite de velas que admite la entrada del core (`bars` ≤ 1000). */
export const INDICADORES_MAX_BARS = 1000;

export interface IndicadoresParameterIssue {
  readonly path: string;
  readonly code: 'INVALID_DATA';
  readonly message: string;
}

/** Calentamiento de cada familia, con el parámetro que lo fija ([IND-16]). */
function historyTerms(parameters: Partial<IndicadoresParameters>): [IndicadoresParameterKey, number][] {
  const p = { ...INDICADORES_DEFAULT_PARAMETERS, ...parameters };
  return [
    ['emaLong', p.emaLong], ['macdSlow', p.macdSlow + p.macdSignal - 1], ['adxPeriod', 2 * p.adxPeriod],
    ['rsiPeriod', p.rsiPeriod + 1], ['bollingerPeriod', p.bollingerPeriod],
  ];
}

/** Histórico mínimo de velas cerradas para los parámetros efectivos ([IND-16]); 200 con los predeterminados. */
export function requiredIndicadoresBars(parameters: Partial<IndicadoresParameters> = {}): number {
  return Math.max(...historyTerms(parameters).map(([, bars]) => bars));
}

/** Parámetro cuyo calentamiento fija el histórico mínimo (el primero en caso de empate: EMA larga). */
export function dominantIndicadoresHistoryParameter(parameters: Partial<IndicadoresParameters> = {}): IndicadoresParameterKey {
  return historyTerms(parameters).reduce((best, term) => (term[1] > best[1] ? term : best))[0];
}

/**
 * Reglas de coherencia de [IND-15]. Devuelve los problemas encontrados (lista vacía si es válido). Acepta un objeto
 * parcial: lo ausente toma el predeterminado. Una clave desconocida es un error.
 */
export function validateIndicadoresParameters(value: unknown): IndicadoresParameterIssue[] {
  const issues: IndicadoresParameterIssue[] = [];
  const add = (key: string, message: string) => issues.push({ path: `parameters.${key}`, code: 'INVALID_DATA', message });
  if (typeof value !== 'object' || value === null || Array.isArray(value)) {
    issues.push({ path: 'parameters', code: 'INVALID_DATA', message: 'Los parámetros deben ser un objeto.' });
    return issues;
  }
  const record = value as Record<string, unknown>;
  for (const key of Object.keys(record)) {
    if (!(KEYS as string[]).includes(key)) add(key, 'Parámetro desconocido.');
  }
  for (const key of KEYS) {
    if (key in record && (typeof record[key] !== 'number' || !Number.isFinite(record[key]))) {
      add(key, 'Debe ser un número finito.');
    }
  }
  if (issues.length > 0) return issues;
  const p = { ...INDICADORES_DEFAULT_PARAMETERS, ...(record as Partial<IndicadoresParameters>) };
  for (const key of PERIOD_KEYS) {
    if (!Number.isSafeInteger(p[key]) || p[key] < 2) add(key, 'El periodo debe ser un entero mayor o igual que 2.');
  }
  if (!(p.emaShort < p.emaMedium)) add('emaMedium', 'Los periodos EMA deben cumplir corta < media < larga.');
  if (!(p.emaMedium < p.emaLong)) add('emaLong', 'Los periodos EMA deben cumplir corta < media < larga.');
  if (!(p.macdFast < p.macdSlow)) add('macdSlow', 'La media rápida del MACD debe ser menor que la lenta.');
  if (!(p.rsiLower > 0)) add('rsiLower', 'El nivel inferior del RSI debe ser mayor que 0.');
  if (!(p.rsiLower < p.rsiUpper)) add('rsiUpper', 'El nivel inferior del RSI debe ser menor que el superior.');
  if (!(p.rsiUpper < 100)) add('rsiUpper', 'El nivel superior del RSI debe ser menor que 100.');
  if (!(p.adxFavorableMin >= 0)) add('adxFavorableMin', 'El ADX favorable mínimo no puede ser negativo.');
  if (!(p.adxFavorableMin <= p.adxFavorableMax)) add('adxFavorableMax', 'El ADX favorable mínimo no puede superar al máximo.');
  if (!(p.adxFavorableMax <= p.adxUnfavorable)) add('adxUnfavorable', 'El ADX favorable máximo no puede superar al desfavorable.');
  if (!(p.adxUnfavorable <= 100)) add('adxUnfavorable', 'El ADX desfavorable no puede superar 100.');
  if (!(p.bollingerMultiplier > 0)) add('bollingerMultiplier', 'El multiplicador de Bollinger debe ser mayor que 0.');
  if (!(p.passScore > 0 && p.passScore <= 1)) add('passScore', 'La puntuación mínima debe estar en (0, 1].');
  if (issues.length === 0 && requiredIndicadoresBars(p) > INDICADORES_MAX_BARS) {
    add(dominantIndicadoresHistoryParameter(p), `El histórico requerido (${requiredIndicadoresBars(p)} velas) supera el máximo de ${INDICADORES_MAX_BARS}.`);
  }
  return issues;
}

/** Fusiona un objeto parcial válido con los predeterminados. Precondición: `validateIndicadoresParameters` sin problemas. */
export function resolveIndicadoresParameters(value: Partial<IndicadoresParameters> | undefined): IndicadoresParameters {
  return Object.freeze({ ...INDICADORES_DEFAULT_PARAMETERS, ...(value ?? {}) });
}

/** Claves cuyo valor efectivo difiere del predeterminado, en el orden canónico. */
export function changedIndicadoresParameters(parameters: Partial<IndicadoresParameters>): IndicadoresParameterKey[] {
  const p = resolveIndicadoresParameters(parameters);
  return KEYS.filter((key) => p[key] !== INDICADORES_DEFAULT_PARAMETERS[key]);
}

export const INDICADORES_PARAMETER_KEYS: readonly IndicadoresParameterKey[] = Object.freeze([...KEYS]);
