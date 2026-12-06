import type { CoreResultDTO } from '@sixseven/contracts';

/**
 * Causas concretas de un resultado UNAVAILABLE, tomadas SOLO de la evidencia que el propio core ya devolvió:
 * - `causes`: entradas inválidas o ausentes (`*.issue.<ruta>`), con el mensaje del core y el código.
 * - `alreadyFailed`: reglas que ya incumplen con los datos disponibles (outcome FAIL); UNAVAILABLE domina, pero no las oculta.
 * No inventa diagnósticos: sin evidencia de este tipo devuelve listas vacías.
 */
export interface UnavailableCauses {
  readonly causes: readonly string[];
  readonly alreadyFailed: readonly string[];
}

const ISSUE = /\.issue\.(.+)$/;
const MAX_ITEMS = 8;

export function unavailableCauses(result: Pick<CoreResultDTO, 'status' | 'evidence'>): UnavailableCauses {
  // Un FAIL concluyente también puede traer evidencia faltante independiente (p. ej. cartera): se declara, sin cambiar el resultado.
  if (result.status !== 'UNAVAILABLE' && result.status !== 'FAIL') return { causes: [], alreadyFailed: [] };
  const causes: string[] = [];
  const alreadyFailed: string[] = [];
  for (const e of result.evidence) {
    const m = ISSUE.exec(e.metric);
    if (m) {
      const text = `${m[1]}: ${e.interpretation || String(e.observedValue)}${e.interpretation ? ` (${String(e.observedValue)})` : ''}`;
      if (!causes.includes(text)) causes.push(text);
    } else if (e.outcome === 'FAIL' && result.status === 'UNAVAILABLE') {
      alreadyFailed.push(`${e.metric}: observado ${String(e.observedValue)}, umbral ${String(e.thresholdValue)}`);
    }
  }
  return { causes: causes.slice(0, MAX_ITEMS), alreadyFailed: alreadyFailed.slice(0, MAX_ITEMS) };
}
