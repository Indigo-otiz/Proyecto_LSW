/**
 * Calendario bursátil NYSE (sesión regular de acciones/opciones de EE. UU.) para INS-13-C.
 * Fuente: GET /v2/calendar de Alpaca (lectura de solo consulta), 2026-01-01 a 2027-12-31. Solo contiene días hábiles
 * (lunes–viernes) SIN sesión y cierres anticipados (13:00 ET). Fuera de la cobertura NO se asume nada: el evaluador
 * conserva el horario regular y declara la limitación.
 */
export const CALENDAR_COVERAGE = Object.freeze({ from: '2026-01-01', to: '2027-12-31' });

export const MARKET_HOLIDAYS: ReadonlySet<string> = new Set([
  '2026-01-01', '2026-01-19', '2026-02-16', '2026-04-03', '2026-05-25', '2026-06-19', '2026-07-03', '2026-09-07', '2026-11-26', '2026-12-25',
  '2027-01-01', '2027-01-18', '2027-02-15', '2027-03-26', '2027-05-31', '2027-06-18', '2027-07-05', '2027-09-06', '2027-11-25', '2027-12-24',
]);

/** Cierre anticipado: hora local de Nueva York (13:00). */
export const EARLY_CLOSE_DATES: ReadonlySet<string> = new Set(['2026-11-27', '2026-12-24', '2027-11-26']);

export const isMarketHoliday = (date: string): boolean => MARKET_HOLIDAYS.has(date);
export const isEarlyClose = (date: string): boolean => EARLY_CLOSE_DATES.has(date);
export const isWithinCalendarCoverage = (date: string): boolean => date >= CALENDAR_COVERAGE.from && date <= CALENDAR_COVERAGE.to;
