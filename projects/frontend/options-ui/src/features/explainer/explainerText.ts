import type { CoreResultDTO } from '@sixseven/contracts';
import { CORE_LABELS, type ConfluenceSummary } from '../confluence/confluenceTypes';

export const REGULATORY_NOTICE = 'Herramienta analítica y educativa. No constituye asesoría financiera.';

export interface ExplainerSection {
  title: string;
  lines: string[];
}

export interface ExplainerNarrative {
  headline: string;
  sections: ExplainerSection[];
  notice: string;
  /** Voto del asistente en la confluencia: siempre 0 (fuera del cálculo). */
  confluenceVote: 0;
}

/**
 * Narrativa cualitativa determinista (plantillas) a partir de resultados YA calculados por los cores.
 * No calcula scores, no modifica la confluencia y no usa un modelo de lenguaje.
 */
export function buildNarrative(
  symbol: string,
  strategy: 'COVERED_CALL' | 'CASH_SECURED_PUT',
  results: readonly CoreResultDTO[],
  summary: ConfluenceSummary | null,
): ExplainerNarrative {
  const strategyName = strategy === 'COVERED_CALL' ? 'Covered Call' : 'Cash-Secured Put';
  // Selection can change before an asynchronous evaluation replaces its old DTOs.
  results = summary ? results.filter(r => summary.rows.some(row => row.coreId === r.coreId)) : [];
  const favorable = results.filter((r) => r.status === 'PASS');
  const unfavorable = results.filter((r) => r.status === 'FAIL');
  const missing = results.filter((r) => r.status === 'UNAVAILABLE');
  const degraded = results.filter((r) => r.status === 'DEGRADED');
  const names = (list: readonly CoreResultDTO[]) => list.map((r) => CORE_LABELS[r.coreId]).join(', ');

  const headline = !summary || summary.state === 'NO_EVALUABLE'
    ? `${symbol} · ${strategyName}: sin datos suficientes para una evaluación cuantitativa.`
    : `${symbol} · ${strategyName}: ${summary.label}.`;

  const sections: ExplainerSection[] = [];
  sections.push({
    title: 'Lectura general',
    lines: summary?.state === 'EVALUABLE'
      ? [
        `La confluencia ponderada de los cores evaluables es ${summary.confluencePct?.toFixed(1)} %. Es una media de scores individuales, no una probabilidad de beneficio.`,
        summary.incomplete ? 'Hay cores sin datos suficientes: no se contaron a favor ni en contra.' : 'Todos los cores habilitados aportaron información.',
      ]
      : ['No hay cores con información suficiente. Un resultado vacío no indica una señal bajista.'],
  });
  if (favorable.length > 0) {
    sections.push({
      title: 'Lo que favorece la estrategia',
      lines: favorable.map((r) => `${CORE_LABELS[r.coreId]}: ${r.explanation}`),
    });
  }
  if (unfavorable.length > 0) {
    sections.push({
      title: 'Lo que merece cautela',
      lines: unfavorable.map((r) => `${CORE_LABELS[r.coreId]}: ${r.explanation}`),
    });
  }
  if (degraded.length > 0) {
    sections.push({ title: 'Datos degradados', lines: [`${names(degraded)}: información parcial o desactualizada.`] });
  }
  if (missing.length > 0) {
    sections.push({
      title: 'Datos que faltan',
      lines: [
        `Sin datos suficientes: ${names(missing)}.`,
        ...missing.flatMap((r) => r.limitations.slice(0, 1).map((l) => `${CORE_LABELS[r.coreId]}: ${l}`)),
      ],
    });
  }
  sections.push({
    title: 'Límites de esta explicación',
    lines: [
      'Texto generado por una plantilla a partir de los resultados de los cores; no es un modelo predictivo.',
      'La probabilidad de beneficio solo proviene del core Monte Carlo y depende de la volatilidad implícita y del supuesto de deriva indicados.',
    ],
  });
  return { headline, sections, notice: REGULATORY_NOTICE, confluenceVote: 0 };
}
