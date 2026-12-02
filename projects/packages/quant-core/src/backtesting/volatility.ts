/**
 * Volatilidad realizada anualizada (D5): desviación estándar muestral de log-rendimientos de cierre × √252.
 * Usa solo los cierres recibidos, que el llamador ya recortó a `<= D`.
 *
 * Para qué sirve: cuando no hay precio real de una opción, su prima se estima con Black-Scholes, y esa fórmula
 * necesita saber cuánto se mueve el subyacente. La volatilidad realizada mide justo eso con los precios pasados.
 */

/** Sesiones bursátiles aproximadas en un año. */
const TRADING_DAYS_PER_YEAR = 252;

/**
 * Volatilidad realizada anualizada de los últimos `sessions` rendimientos diarios.
 * @param closes cierres diarios en orden cronológico, ya cortados en el día de la simulación (sin datos futuros).
 * @param sessions cuántos rendimientos diarios usar (por ejemplo, 20 ≈ un mes de mercado).
 * @returns volatilidad anual como fracción (0.25 = 25 %) o `null` si no hay datos suficientes o válidos.
 */
export function realizedVolatility(closes: readonly number[], sessions: number): number | null {
  // Para `sessions` rendimientos hacen falta `sessions + 1` cierres.
  if (!Number.isInteger(sessions) || sessions < 2 || closes.length < sessions + 1) return null;
  const window = closes.slice(closes.length - sessions - 1); // los últimos `sessions + 1` cierres
  const returns: number[] = [];
  for (let i = 1; i < window.length; i++) {
    const previous = window[i - 1]!;
    const current = window[i]!;
    if (!(previous > 0) || !(current > 0)) return null; // un precio no positivo invalida el logaritmo
    returns.push(Math.log(current / previous)); // rendimiento logarítmico del día
  }
  const mean = returns.reduce((sum, value) => sum + value, 0) / returns.length;
  // Varianza muestral (dividir entre n − 1).
  const variance = returns.reduce((sum, value) => sum + (value - mean) ** 2, 0) / (returns.length - 1);
  // Anualizar: la varianza crece con el tiempo, así que se multiplica por 252 y se saca la raíz.
  const annual = Math.sqrt(variance * TRADING_DAYS_PER_YEAR);
  return Number.isFinite(annual) ? annual : null;
}
