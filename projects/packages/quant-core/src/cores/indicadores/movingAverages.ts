function validateValues(values: readonly number[]): void {
  if (values.some((value) => !Number.isFinite(value))) {
    throw new RangeError('La serie debe contener únicamente números finitos.');
  }
}

/** Media aritmética de la ventana recibida; null si está vacía o la suma desborda. */
export function calculateSma(window: readonly number[]): number | null {
  validateValues(window);
  if (window.length === 0) return null;
  const average = window.reduce((sum, value) => sum + value, 0) / window.length;
  return Number.isFinite(average) ? average : null;
}

/** EMA alineada con la entrada: semilla SMA en period-1 y null durante calentamiento. */
export function calculateEma(values: readonly number[], period: number): Array<number | null> {
  if (!Number.isSafeInteger(period) || period < 1) {
    throw new RangeError('El período EMA debe ser un entero positivo.');
  }
  validateValues(values);
  const result = new Array<number | null>(values.length).fill(null);
  if (values.length < period) return result;

  const seed = calculateSma(values.slice(0, period));
  if (seed === null) return result;
  result[period - 1] = seed;

  const alpha = 2 / (period + 1);
  let previous = seed;
  for (let index = period; index < values.length; index++) {
    // El índice está dentro de la serie; nunca se redondean resultados intermedios.
    previous = alpha * values[index]! + (1 - alpha) * previous;
    if (!Number.isFinite(previous)) break;
    result[index] = previous;
  }
  return result;
}

/** Medias corta, media y larga con periodos declarados ([IND-15]), alineadas con la entrada. */
export function calculateEmaTrend(values: readonly number[], short = 20, medium = 50, long = 200) {
  return {
    short: calculateEma(values, short),
    medium: calculateEma(values, medium),
    long: calculateEma(values, long),
  };
}

/** Las tres tendencias exigidas por C04, con la misma longitud e índices de entrada. */
export function calculateEmas(values: readonly number[]) {
  const trend = calculateEmaTrend(values, 20, 50, 200);
  return { ema20: trend.short, ema50: trend.medium, ema200: trend.long };
}
