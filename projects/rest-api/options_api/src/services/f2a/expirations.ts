/**
 * Calendario de vencimientos de opciones (C): sustituye la fecha fija `2026-11-20`.
 * Funciones puras y deterministas respecto a `now`; no consultan ningún proveedor.
 * Los vencimientos semanales caen en viernes y los mensuales en el tercer viernes (festivos de mercado no considerados).
 */
const DAY_MS = 86_400_000;

const iso = (d: Date): string => d.toISOString().slice(0, 10);
const utcMidnight = (d: Date): Date => new Date(Date.UTC(d.getUTCFullYear(), d.getUTCMonth(), d.getUTCDate()));

export function thirdFriday(year: number, month: number): Date {
  const first = new Date(Date.UTC(year, month, 1));
  const toFriday = (5 - first.getUTCDay() + 7) % 7;
  return new Date(Date.UTC(year, month, 1 + toFriday + 14));
}

/** Próximos vencimientos (YYYY-MM-DD) estrictamente posteriores a `now`: 4 viernes semanales y los mensuales hasta ~6 meses. */
export function upcomingExpirations(now: Date = new Date(), weekly = 4, monthlyMonths = 6): string[] {
  const today = utcMidnight(now);
  const set = new Set<string>();
  const nextFriday = new Date(today.getTime() + (((5 - today.getUTCDay() + 7) % 7) || 7) * DAY_MS);
  for (let i = 0; i < weekly; i++) set.add(iso(new Date(nextFriday.getTime() + i * 7 * DAY_MS)));
  for (let m = 0; m <= monthlyMonths; m++) {
    const f = thirdFriday(today.getUTCFullYear(), today.getUTCMonth() + m);
    if (f.getTime() > today.getTime()) set.add(iso(f));
  }
  return [...set].sort();
}

/** Vencimiento por defecto: el primer mensual (tercer viernes) con al menos 7 días hasta su fecha. */
export function defaultExpiration(now: Date = new Date()): string {
  const today = utcMidnight(now).getTime();
  for (let m = 0; m <= 3; m++) {
    const f = thirdFriday(utcMidnight(now).getUTCFullYear(), utcMidnight(now).getUTCMonth() + m);
    if (f.getTime() - today >= 7 * DAY_MS) return iso(f);
  }
  return upcomingExpirations(now)[0]!;
}

export function daysToExpiration(expiration: string, now: Date = new Date()): number {
  return Math.round((Date.parse(`${expiration}T00:00:00Z`) - utcMidnight(now).getTime()) / DAY_MS);
}

/** `2026-12-18` -> `261218` (formato del símbolo OCC). */
export const compactExpiration = (expiration: string): string => expiration.slice(2).replace(/-/g, '');

export const isIsoDate = (value: string): boolean => {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(value)) return false;
  const t = Date.parse(`${value}T00:00:00Z`);
  return Number.isFinite(t) && iso(new Date(t)) === value;
};
