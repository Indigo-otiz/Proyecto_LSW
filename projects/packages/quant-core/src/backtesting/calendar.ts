/**
 * Calendario puro de la simulación histórica (D3, D8). Sin reloj del sistema.
 * Las sesiones son los días con vela del subyacente; aquí solo hay aritmética de fechas.
 *
 * Todas las fechas viajan como texto `YYYY-MM-DD` y se interpretan a medianoche UTC. Así no influye la zona
 * horaria de la máquina que ejecuta el cálculo y el resultado es el mismo en cualquier servidor.
 * Los festivos del mercado no se calculan aquí: un día es «sesión» solo si el proveedor entregó vela ese día.
 */

/** Milisegundos en un día. */
const DAY_MS = 86_400_000;

/** Día absoluto (días desde 1970-01-01) de una fecha `YYYY-MM-DD`. Permite restar fechas como números. */
export function dayNumber(date: string): number {
  return Date.parse(`${date}T00:00:00.000Z`) / DAY_MS;
}

/** Suma (o resta, si `days` es negativo) días naturales a una fecha y la devuelve en formato `YYYY-MM-DD`. */
export function addDays(date: string, days: number): string {
  return new Date(Date.parse(`${date}T00:00:00.000Z`) + days * DAY_MS).toISOString().slice(0, 10);
}

/** Días naturales de `from` a `to` (positivo si `to` es posterior). Se usa, por ejemplo, para los días al vencimiento (DTE). */
export function daysBetween(from: string, to: string): number {
  return dayNumber(to) - dayNumber(from);
}

/** Día de la semana UTC (0 domingo … 6 sábado). */
function weekday(date: string): number {
  return new Date(Date.parse(`${date}T00:00:00.000Z`)).getUTCDay();
}

/** N-ésimo día `targetWeekday` del mes (`month` 1–12). Ejemplo: segundo domingo de marzo = `nthWeekday(año, 3, 0, 2)`. */
function nthWeekday(year: number, month: number, targetWeekday: number, nth: number): string {
  const first = `${year}-${String(month).padStart(2, '0')}-01`;
  // Días que hay que avanzar desde el día 1 hasta el primer `targetWeekday` del mes.
  const offset = (targetWeekday - weekday(first) + 7) % 7;
  return addDays(first, offset + 7 * (nth - 1));
}

/** Tercer viernes del mes (`month` 1–12), vencimiento mensual estándar de las opciones listadas en EE. UU. */
export function thirdFriday(year: number, month: number): string {
  return nthWeekday(year, month, 5, 3);
}

/** ¿Es la fecha el tercer viernes de su mes? */
export function isThirdFriday(date: string): boolean {
  const [year, month] = date.split('-').map(Number) as [number, number];
  return thirdFriday(year, month) === date;
}

/**
 * Terceros viernes estrictamente posteriores a `after` y no posteriores a `until`.
 * Recorre mes a mes; el tope de 400 iteraciones (más de 33 años) solo evita un bucle infinito ante fechas absurdas.
 */
export function thirdFridaysBetween(after: string, until: string): string[] {
  const out: string[] = [];
  let [year, month] = after.split('-').map(Number) as [number, number];
  for (let i = 0; i < 400; i++) {
    const friday = thirdFriday(year, month);
    if (dayNumber(friday) > dayNumber(until)) break;
    if (dayNumber(friday) > dayNumber(after)) out.push(friday);
    month += 1;
    if (month > 12) { month = 1; year += 1; }
  }
  return out;
}

/**
 * Horario de verano de EE. UU. (desde 2007): del segundo domingo de marzo al primer domingo de noviembre.
 * A las 16:00 locales el cambio (02:00) ya ocurrió ese mismo día.
 */
function isUsDaylightTime(date: string): boolean {
  const year = Number(date.slice(0, 4));
  const start = nthWeekday(year, 3, 0, 2);
  const end = nthWeekday(year, 11, 0, 1);
  return dayNumber(date) >= dayNumber(start) && dayNumber(date) < dayNumber(end);
}

/**
 * Corte nominal de la sesión `D`: 16:00 `America/New_York` en UTC (BKT-03).
 * Es el «instante» de cada fila de la simulación: todo lo que se usa en el día `D` es información disponible al
 * cierre de ese día. En horario de verano Nueva York es UTC−4 (20:00 UTC); en invierno, UTC−5 (21:00 UTC).
 */
export function sessionAsOf(date: string): string {
  return `${date}T${isUsDaylightTime(date) ? '20' : '21'}:00:00.000Z`;
}

/** Segundos epoch del inicio UTC del día, usado como `time` de la gráfica. */
export function dayEpochSeconds(date: string): number {
  return Date.parse(`${date}T00:00:00.000Z`) / 1000;
}
