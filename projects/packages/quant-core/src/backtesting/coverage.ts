/**
 * Comprobación previa de los datos del subyacente: antes de simular hay que asegurarse de que las velas cubren el
 * periodo. Si faltan, la respuesta es `DATA_INCOMPLETE` en lugar de un resultado engañoso.
 */
import { addDays, daysBetween, isThirdFriday, thirdFridaysBetween } from './calendar.js';
import { MAX_GAP_DAYS, Market, type UnderlyingBar } from './market.js';

/** Problema de cobertura encontrado: siempre `DATA_INCOMPLETE`, con un mensaje y detalles para el usuario. */
export interface CoverageIssue {
  reasonCode: 'DATA_INCOMPLETE';
  message: string;
  details: Record<string, unknown>;
}

/** Qué se exige a las velas del subyacente. */
export interface CoverageInput {
  underlying: readonly UnderlyingBar[];
  /** Primera fecha del periodo simulado (entrada o inicio de la ventana). */
  start: string;
  /** Sesiones de calentamiento exigidas antes de `start`. */
  warmupSessions: number;
  /** Última fecha del periodo (vencimiento o fin de la ventana). */
  end: string;
  /**
   * Con `true` las velas deben llegar hasta `end` (posición única, BKT-01-C), admitiendo solo que `end` sea un
   * día sin sesión inmediatamente posterior al último cierre (vencimiento en festivo, D8). Con `false` basta con
   * un hueco de 5 días naturales como máximo.
   */
  strictEnd: boolean;
  /** Fin del tramo en el que se buscan huecos (por defecto `end`); en posición única, la salida real (S-B). */
  gapEnd?: string;
  /** Modo automático: exigir además llegar, con la misma regla estricta, al último vencimiento mensual `<= end`. */
  reachLastMonthlyExpiration?: boolean;
}

/** Tolerancia de la llegada estricta: un vencimiento en festivo se liquida con el cierre del día anterior (D8). */
const HOLIDAY_TOLERANCE_DAYS = 1;

/** ¿La última vela llega a `date`, o se queda a un día (vencimiento en festivo liquidado con el cierre anterior)? */
const reaches = (lastSession: string, date: string) => lastSession >= date || daysBetween(lastSession, date) <= HOLIDAY_TOLERANCE_DAYS;

/**
 * Cobertura de las velas del subyacente (BKT-15, BKT-25): calentamiento, llegada al final del periodo y huecos.
 * Es la primera causa de datos en la precedencia de BKT-29, por eso el servicio y el motor la evalúan
 * antes que splits, límites, historia de opciones o disponibilidad de contratos.
 */
export function checkUnderlyingCoverage(input: CoverageInput): CoverageIssue | null {
  // Solo se necesitan las velas del subyacente; `Market` aporta la búsqueda de sesiones y de huecos.
  const market = new Market({ symbol: '', underlying: input.underlying, contracts: [], optionBars: {} });
  const issue = (message: string, details: Record<string, unknown>): CoverageIssue => ({ reasonCode: 'DATA_INCOMPLETE', message, details });
  // 1) Debe haber una sesión en el inicio del periodo o después.
  const startIdx = market.sessionOnOrAfter(input.start);
  if (startIdx === undefined) return issue('No hay velas del subyacente en el inicio del periodo ni después.', { start: input.start, lastSession: market.sessions.at(-1) ?? null });
  // 2) Calentamiento: antes del inicio hacen falta `warmupSessions` sesiones (volatilidad, indicadores, pivotes).
  if (startIdx < input.warmupSessions) {
    return issue('No hay historia suficiente antes del inicio del periodo.', { required: input.warmupSessions, received: startIdx, firstSession: market.sessions[0] ?? null });
  }
  // 3) Las velas deben llegar al final del periodo. En posición única, hasta `end` o hasta el día anterior si `end`
  //    cae en festivo; en el modo automático basta con quedarse a 5 días o menos.
  const lastSession = market.sessions[market.sessions.length - 1]!;
  if (input.strictEnd ? !reaches(lastSession, input.end) : daysBetween(lastSession, input.end) > MAX_GAP_DAYS) {
    return issue('Las velas del subyacente terminan antes del final del periodo.', { lastSession, end: input.end });
  }
  // 4) Modo automático: las operaciones se liquidan en vencimientos mensuales, así que se exige llegar al último.
  if (input.reachLastMonthlyExpiration) {
    const monthly = thirdFridaysBetween(addDays(input.start, -1), input.end).at(-1);
    if (monthly !== undefined && !reaches(lastSession, monthly)) {
      return issue('Las velas del subyacente no llegan al último vencimiento mensual de la ventana.', { lastSession, lastMonthlyExpiration: monthly });
    }
  }
  // 5) Sin huecos de más de 5 días desde el calentamiento hasta el final que importa (la salida real, si la hay).
  const gapEnd = input.gapEnd ?? input.end;
  const endIdx = market.sessionOnOrBefore(gapEnd) ?? startIdx;
  const gap = market.findGap(startIdx - input.warmupSessions, Math.max(startIdx, endIdx));
  return gap ? issue('Hay un hueco de más de 5 días naturales en las velas del subyacente.', gap) : null;
}

/**
 * Vencimiento mensual: tercer viernes o el jueves inmediatamente anterior. El jueves está pensado para cuando el
 * viernes es festivo (por ejemplo, Viernes Santo), pero el código no comprueba que lo sea: acepta ese jueves siempre.
 * Alpaca lista también vencimientos semanales y diarios; el modo automático usa solo los mensuales.
 */
export function isMonthlyExpiration(expiration: string): boolean {
  return isThirdFriday(expiration) || isThirdFriday(addDays(expiration, 1));
}

/** Regla de llegada estricta compartida con `runPosition` (BKT-01-C con la tolerancia de festivo de D8). */
export function reachesDate(lastSession: string, date: string): boolean {
  return reaches(lastSession, date);
}
