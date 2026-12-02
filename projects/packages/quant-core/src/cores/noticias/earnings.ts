import { utcDateOf, type EarningsDate, type EarningsSnapshot } from './input.js';

/** Referencia del screener (plan §7): reporte a menos de 15 días merece advertencia. */
export const EARNINGS_WARNING_DAYS = 15;

export type EarningsClassification = 'IN_WINDOW' | 'CLEAR' | 'UNCERTIFIABLE';

export interface EarningsAssessment {
  readonly classification: EarningsClassification;
  readonly reason: string;
  readonly windowStart: string;
  readonly windowEnd: string;
  readonly inWindow: readonly EarningsDate[];
  readonly next?: EarningsDate;
  readonly daysToNext?: number;
  readonly warnSoon: boolean;
  readonly snapshotAgeSeconds: number;
}

const DAY_MS = 86_400_000;

function daysBetween(from: string, to: string): number {
  return (Date.parse(`${to}T00:00:00.000Z`) - Date.parse(`${from}T00:00:00.000Z`)) / DAY_MS;
}

/** Ventana [fecha UTC de asOf, vencimiento], inclusiva en ambos extremos (D05). */
export function assessEarnings(
  snapshot: EarningsSnapshot,
  asOf: string,
  expirationDate: string,
  evaluatedAt: string,
  freshnessLimitSeconds: number,
): EarningsAssessment {
  const windowStart = utcDateOf(asOf);
  const windowEnd = expirationDate;
  const snapshotAgeSeconds = Math.max(0, (Date.parse(evaluatedAt) - Date.parse(snapshot.observedAt)) / 1000);
  const base = { windowStart, windowEnd, snapshotAgeSeconds };

  if (snapshot.status === 'UNKNOWN') {
    return { ...base, classification: 'UNCERTIFIABLE', reason: 'Calendario de earnings desconocido.', inWindow: [], warnSoon: false };
  }

  const upcoming = [...snapshot.dates]
    .filter(entry => entry.date >= windowStart)
    .sort((a, b) => (a.date < b.date ? -1 : a.date > b.date ? 1 : 0));
  const inWindow = upcoming.filter(entry => entry.date <= windowEnd);
  const next = upcoming[0];
  const daysToNext = next === undefined ? undefined : daysBetween(windowStart, next.date);
  const nextFields: { next?: EarningsDate; daysToNext?: number } =
    next === undefined || daysToNext === undefined ? {} : { next, daysToNext };

  const warnSoon = inWindow.length > 0 || (daysToNext !== undefined && daysToNext < EARNINGS_WARNING_DAYS);

  if (snapshotAgeSeconds > freshnessLimitSeconds) {
    // La clasificación no se certifica, pero las fechas conocidas se conservan como evidencia informativa,
    // con la misma advertencia de cercanía que tendría un snapshot vigente.
    const inside = inWindow.length > 0 ? ', dentro de la vida del contrato' : '';
    const known = next === undefined ? '' : ` Próxima fecha conocida (no certificada): ${next.date}${inside}.`;
    return {
      ...base, ...nextFields, classification: 'UNCERTIFIABLE',
      reason: `Snapshot de earnings vencido.${known}`, inWindow, warnSoon,
    };
  }

  if (inWindow.length > 0) {
    return {
      ...base, ...nextFields, classification: 'IN_WINDOW',
      reason: `Earnings el ${inWindow[0]!.date} dentro de la vida del contrato.`, inWindow, warnSoon,
    };
  }
  // La ausencia solo se certifica si la consulta del proveedor cubrió hasta el vencimiento (W3 de la cuarta
  // revisión). Esto incluye el caso de solo fechas pasadas: sin cobertura suficiente, el próximo reporte
  // trimestral podría caer dentro del contrato.
  const coverageEnd = snapshot.coverageEnd;
  if (coverageEnd === undefined || coverageEnd < windowEnd) {
    const covered = coverageEnd === undefined ? 'sin cobertura declarada' : `solo cubre hasta ${coverageEnd}`;
    return {
      ...base, ...nextFields, classification: 'UNCERTIFIABLE',
      reason: `El calendario de earnings ${covered}, antes del vencimiento ${windowEnd}; no se certifica la ausencia.`,
      inWindow, warnSoon,
    };
  }
  return {
    ...base, ...nextFields, classification: 'CLEAR',
    reason: next !== undefined
      ? `Próximos earnings el ${next.date}, después del vencimiento.`
      : `Sin earnings programados hasta ${coverageEnd}.`,
    inWindow, warnSoon,
  };
}
