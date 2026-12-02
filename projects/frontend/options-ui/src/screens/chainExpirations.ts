/** Opciones del selector de vencimiento de la cadena: sin fechas fijas; DTE calculado respecto a hoy. */
const DAY_MS = 86_400_000;

export interface ExpirationOption {
  date: string;
  dte: number;
}

export function expirationOptions(dates: readonly string[], now: Date = new Date()): ExpirationOption[] {
  const today = Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate());
  return [...new Set(dates)]
    .filter((d) => /^\d{4}-\d{2}-\d{2}$/.test(d))
    .map((date) => ({ date, dte: Math.round((Date.parse(`${date}T00:00:00Z`) - today) / DAY_MS) }))
    .filter((e) => e.dte >= 0)
    .sort((a, b) => a.date.localeCompare(b.date));
}
