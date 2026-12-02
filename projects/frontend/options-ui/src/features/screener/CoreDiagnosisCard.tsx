import React, { useState } from 'react';
import type { CoreEvidence, CoreId, CoreResultDTO, CoreStrategy, AnalyticalCoreId } from '@sixseven/contracts';
import { Badge } from '../../components/Badge';
import { ContainedText } from '../../components/ContainedText';
import { IconChevronDown, IconFail, IconPass } from '../../components/icons';
import { CORE_IDS, CORE_LABELS, USER_MODIFIED_METRIC } from '../confluence/confluenceTypes';
import { isIaAppliedConfigMatching } from '../confluence/confluenceAdapter';
import { evidenceOutcome, type EvidenceOutcome } from './evidenceOutcome';
import { IaConversationPanel } from './IaConversationPanel';

const statusVariant = (s: string) => (s === 'PASS' ? 'gain' : s === 'FAIL' ? 'error' : s === 'DEGRADED' ? 'warning' : 'neutral');
const MAX_METRICS = 4;
export const AI_METADATA_METRICS = new Set([
  'AI_VERDICT',
  'AI_FALLBACK_DECISION',
  'AI_APPLIED_CONFIG',
  'CONSENSUS_SCORE',
  'CONSENSUS_CONFIDENCE',
]);
/** Contrato con el core: cada noticia declarada viaja en una entrada de evidencia con este prefijo de métrica. */
export const NEWS_LINK_METRIC_PREFIX = 'news.link.';
/** Entrada de resumen: valor observado = noticias listadas, umbral = total de noticias únicas elegibles. */
export const NEWS_LISTED_METRIC = 'news.listed';
const NEWS_LABEL_MAX_CHARS = 240;

export interface NewsReference {
  readonly metric: string;
  /** Destino solo si es una URL absoluta http/https; en cualquier otro caso, null: se muestra como texto. */
  readonly url: string | null;
  readonly publishedAt: string;
  /** Etiqueta acotada del enlace. El texto declarado íntegro viaja en `description` y se muestra contenido. */
  readonly label: string;
  readonly description: string;
}

/**
 * Comprueba el esquema antes de convertir un valor en destino accionable. El core ya rechaza en su entrada lo que no
 * sea http/https, pero la ficha renderiza cualquier DTO que reciba: un `javascript:` convertido en href sería
 * ejecución de contenido de terceros dentro de la aplicación.
 */
export function safeNewsUrl(value: unknown): string | null {
  if (typeof value !== 'string') return null;
  try {
    const parsed = new URL(value);
    return parsed.protocol === 'http:' || parsed.protocol === 'https:' ? value : null;
  } catch {
    return null;
  }
}

/**
 * Texto declarado íntegro de una noticia: la descripción del core más su enlace. Se muestra bajo la contención de
 * diagnósticos, de modo que nada quede truncado de forma irreversible y una URL larga no estire la tarjeta.
 */
export function newsDetailText(item: NewsReference): string {
  return item.url === null ? item.description : `${item.description} | enlace ${item.url}`;
}

/** Noticias que el core declaró en su evidencia. La UI no construye, completa ni reordena enlaces. */
export function newsReferences(result: CoreResultDTO): NewsReference[] {
  return result.evidence
    .filter((e) => e.metric.startsWith(NEWS_LINK_METRIC_PREFIX))
    .map((e) => {
      // El core declara el titular como primer segmento; si el texto no trae esa forma, la etiqueta es el texto
      // entero recortado. En ambos casos el contenido íntegro se muestra después, contenido y copiable.
      const headline = e.interpretation.split(' | ')[0] ?? e.interpretation;
      const label = headline.length > NEWS_LABEL_MAX_CHARS ? `${headline.slice(0, NEWS_LABEL_MAX_CHARS - 1)}…` : headline;
      return {
        metric: e.metric,
        url: safeNewsUrl(e.observedValue),
        publishedAt: String(e.thresholdValue),
        label: label.length > 0 ? label : e.metric,
        description: e.interpretation,
      };
    });
}

/** Noticias únicas elegibles que el core no listó por su tope; 0 cuando no las declara o no hay omisión. */
export function newsNotListed(result: CoreResultDTO): number {
  const summary = result.evidence.find((e) => e.metric === NEWS_LISTED_METRIC);
  if (!summary || typeof summary.observedValue !== 'number' || typeof summary.thresholdValue !== 'number') return 0;
  return Math.max(0, summary.thresholdValue - summary.observedValue);
}

/**
 * [UMB-UI-01..07] Palomita verde (cumple) o X roja (no cumple). Nombre accesible propio para no depender solo del
 * color; sin marca cuando el resultado no es concluyente o la métrica es informativa.
 */
export const OutcomeMark: React.FC<{ outcome: EvidenceOutcome; testId?: string }> = ({ outcome, testId }) => {
  if (outcome === null) return null;
  const pass = outcome === 'PASS';
  const label = pass ? 'Cumple' : 'No cumple';
  return (
    <span role="img" aria-label={label} title={label} data-testid={testId} data-outcome={outcome}
      className={`inline-flex shrink-0 ${pass ? 'text-ss-gain' : 'text-ss-error'}`}>
      {pass ? <IconPass className="h-3.5 w-3.5" /> : <IconFail className="h-3.5 w-3.5" />}
    </span>
  );
};

/** [UMB-UI-01] Solo PASS y FAIL son concluyentes; DEGRADED y UNAVAILABLE conservan sus avisos propios. */
export const coreOutcome = (status: string): EvidenceOutcome => (status === 'PASS' ? 'PASS' : status === 'FAIL' ? 'FAIL' : null);

/** Antigüedad legible del dato (freshnessSeconds del contrato); sin inventar valores. */
export function formatFreshness(seconds: number): string {
  if (!Number.isFinite(seconds) || seconds < 0) return 'desconocida';
  if (seconds < 120) return `${Math.round(seconds)} s`;
  if (seconds < 7200) return `${Math.round(seconds / 60)} min`;
  if (seconds < 172800) return `${Math.round(seconds / 3600)} h`;
  return `${Math.round(seconds / 86400)} d`;
}

export interface CoreDiagnosisConversationContext {
  symbol: string;
  strategy: CoreStrategy;
  underlyingPrice?: number | undefined;
  contract?: {
    strike: number;
    expiration: string;
    type: 'CALL' | 'PUT';
  } | undefined;
  activeCoreIds?: readonly AnalyticalCoreId[] | undefined;
  coreWeights?: Record<string, number> | undefined;
  coreResults?: readonly CoreResultDTO[] | undefined;
  confluenceScore?: number | undefined;
}

export interface CoreDiagnosisCardProps {
  coreId: CoreId;
  result?: CoreResultDTO;
  /** Desactivado por el usuario: no participa en la confluencia (estado visible, ficha atenuada). */
  disabled?: boolean;
  conversationContext?: CoreDiagnosisConversationContext | undefined;
}

/** Ficha de un core: status, señal, score, métricas clave, advertencias y limitaciones. */
export const CoreDiagnosisCard: React.FC<CoreDiagnosisCardProps> = ({ coreId, result, disabled = false, conversationContext }) => {
  const [showConversation, setShowConversation] = useState(false);
  if (disabled) {
    return (
      <article className="rounded-lg border border-dashed border-ss-border bg-ss-panel p-3 text-xs opacity-60" data-testid={`card-${coreId}`}>
        <header className="flex items-center justify-between gap-2">
          <h4 className="font-semibold text-ss-text">{CORE_LABELS[coreId]}</h4>
          <Badge size="sm" variant="outline">Desactivado</Badge>
        </header>
        <p className="mt-2 text-ss-muted">No participa en la confluencia; sus señales y marcadores están ocultos.</p>
      </article>
    );
  }
  if (!result) {
    return (
      <article className="rounded-lg border border-ss-border bg-ss-panel p-3 text-xs" data-testid={`card-${coreId}`}>
        <h4 className="font-semibold text-ss-text">{CORE_LABELS[coreId]}</h4>
        <p className="mt-2 text-ss-muted">Sin evaluación.</p>
      </article>
    );
  }
  const noData = result.status === 'UNAVAILABLE';
  // [UMB-UI-08]: partición estable sin mutar `result.evidence`: primero métricas con marca, luego el resto.
  const marked: CoreEvidence[] = [];
  const unmarked: CoreEvidence[] = [];
  for (const item of result.evidence) {
    if (evidenceOutcome(item) !== null) marked.push(item);
    else unmarked.push(item);
  }
  const metrics = [...marked, ...unmarked].slice(0, MAX_METRICS);
  const news = newsReferences(result);
  const notListed = newsNotListed(result);
  const userModified = result.evidence.find((e) => e.metric === USER_MODIFIED_METRIC);
  return (
    <article className="min-w-0 rounded-lg border border-ss-border bg-ss-panel p-3 text-xs space-y-2" data-testid={`card-${coreId}`}>
      <header className="flex items-center justify-between gap-2">
        <h4 className="flex min-w-0 items-center gap-1 font-semibold text-ss-text">
          <OutcomeMark outcome={coreOutcome(result.status)} testId={`core-outcome-${coreId}`} />
          {CORE_LABELS[coreId]}
        </h4>
        <Badge size="sm" variant={statusVariant(result.status)}>{result.status}</Badge>
      </header>
      {noData && <Badge size="sm" variant="warning">Datos incompletos</Badge>}
      {result.status === 'DEGRADED' && <Badge size="sm" variant="warning">Datos degradados</Badge>}
      {userModified && (
        // [UMB-ED-08]: aviso visible e independiente de las primeras métricas (MAX_METRICS); sin marca ✓/✗.
        <p className="min-w-0 space-y-0.5 text-[11px] text-ss-warning [overflow-wrap:anywhere]" data-testid={`user-modified-${coreId}`}>
          <Badge size="sm" variant="warning">Umbrales modificados por el usuario</Badge>{' '}
          <span className="tabular-nums">{String(userModified.observedValue)}</span>
        </p>
      )}
      <dl className="grid grid-cols-3 gap-2 tabular-nums">
        <div><dt className="text-ss-subtle">Señal</dt><dd data-testid={`signal-${coreId}`}>{result.signal}</dd></div>
        <div><dt className="text-ss-subtle">Score</dt><dd data-testid={`score-${coreId}`}>{noData ? 'N/A' : result.score.toFixed(2)}</dd></div>
        <div><dt className="text-ss-subtle">Confianza</dt><dd>{result.confidence.toFixed(2)}</dd></div>
      </dl>
      {noData && <p className="text-[11px] font-semibold text-ss-warning" data-testid={`unavailable-${coreId}`}>Motivo de UNAVAILABLE</p>}
      <div className="min-w-0 text-ss-muted"><ContainedText text={result.explanation} label="Explicación" /></div>
      <p className="min-w-0 break-words tabular-nums text-[11px] text-ss-subtle [overflow-wrap:anywhere]" data-testid={`provenance-${coreId}`}>
        Fuente: {result.source} · corte {result.asOf} · antigüedad {formatFreshness(result.freshnessSeconds)} · {result.timeframe} · v{result.version}
      </p>
      {coreId !== 'IA' && metrics.length > 0 && (
        <ul className="space-y-0.5 tabular-nums text-[11px] text-ss-muted" aria-label="Métricas clave">
          {metrics.map((m) => (
            <li key={m.metric} title={m.interpretation} className="flex min-w-0 items-start gap-1">
              <span className="mt-px inline-flex w-3.5 shrink-0 justify-center">
                <OutcomeMark outcome={evidenceOutcome(m)} testId={`metric-outcome-${coreId}-${m.metric}`} />
              </span>
              <span className="min-w-0 break-words [overflow-wrap:anywhere]"><ContainedText text={m.metric} label="Métrica" />: <span className="text-ss-text"><ContainedText text={typeof m.observedValue === 'number' ? String(Number(m.observedValue.toFixed(4))) : m.observedValue} label={`Valor de ${m.metric.slice(0, 40)}`} /></span>
              {' '}<span className="text-ss-subtle">(umbral <ContainedText text={String(m.thresholdValue)} label="Umbral" />)</span></span>
            </li>
          ))}
        </ul>
      )}
      {coreId === 'IA' && (() => {
        const aiSignals = result.evidence.filter((e) => !AI_METADATA_METRICS.has(e.metric));
        const isIaStale =
          conversationContext?.activeCoreIds !== undefined &&
          !isIaAppliedConfigMatching(
            result,
            conversationContext.activeCoreIds,
            conversationContext.coreWeights ?? {},
          );

        return (
          <>
            {aiSignals.length > 0 && (
              <details className="min-w-0 text-[11px] text-ss-text" data-testid="ai-top-signals">
                <summary className="cursor-pointer font-semibold text-ss-muted">
                  Top Señales Relevantes ({aiSignals.filter((e) => e.metric.startsWith('#')).length || aiSignals.length})
                </summary>
                <ul className="mt-1 space-y-1 list-disc pl-4 tabular-nums text-ss-muted" aria-label="Top 10 señales de IA">
                  {aiSignals.map((s, idx) => (
                    <li key={idx} className="min-w-0 break-words [overflow-wrap:anywhere]">
                      <span className="font-medium text-ss-text">{s.metric}</span>: <ContainedText text={s.interpretation} label="Detalle de señal" />
                      {' '}<span className="text-ss-subtle">(score: {typeof s.observedValue === 'number' ? s.observedValue.toFixed(2) : s.observedValue})</span>
                    </li>
                  ))}
                </ul>
              </details>
            )}
            {isIaStale && (
              <div className="mt-1 flex items-center gap-1.5 text-[10px] text-amber-600 dark:text-amber-400 font-medium" data-testid="ia-stale-notice">
                <span>Configuración de IA desactualizada (pendiente de reevaluación)</span>
              </div>
            )}
            <div className="pt-1.5 border-t border-ss-border/80">
              <button
                type="button"
                onClick={() => setShowConversation((prev) => !prev)}
                className="flex items-center gap-1 text-xs font-semibold text-ss-brand hover:underline focus:outline-none"
                data-testid="toggle-ia-conversation"
              >
                <span>{showConversation ? 'Ocultar conversación' : 'Consultar con Gemini'}</span>
                <IconChevronDown className={`h-3 w-3 text-ss-subtle transition-transform duration-200 ${showConversation ? 'rotate-180 transform' : ''}`} />
              </button>
              {showConversation && (
                <IaConversationPanel
                  symbol={conversationContext?.symbol ?? result.symbol}
                  strategy={conversationContext?.strategy ?? result.strategy}
                  underlyingPrice={conversationContext?.underlyingPrice}
                  contract={conversationContext?.contract}
                  activeCoreIds={conversationContext?.activeCoreIds}
                  coreWeights={conversationContext?.coreWeights}
                  coreResults={conversationContext?.coreResults ?? [result]}
                  iaResult={result}
                  confluenceScore={conversationContext?.confluenceScore}
                  isStale={isIaStale}
                />
              )}
            </div>
          </>
        );
      })()}
      {news.length > 0 && (
        <details className="min-w-0 text-[11px] text-ss-subtle" data-testid={`news-${coreId}`}>
          <summary className="cursor-pointer">Noticias y fuentes ({news.length}{notListed > 0 ? ` de ${news.length + notListed}` : ''})</summary>
          <ul className="mt-1 space-y-1" aria-label="Noticias y fuentes">
            {news.map((item) => (
              <li key={item.metric} className="min-w-0 break-words [overflow-wrap:anywhere]">
                {item.url ? (
                  // Pestaña nueva sin acceso a la ventana de origen ni referente; `nofollow` porque es contenido
                  // de terceros que la plataforma no respalda.
                  <a
                    href={item.url}
                    target="_blank"
                    rel="noopener noreferrer nofollow"
                    data-testid={`news-link-${item.metric}`}
                    className="text-ss-brand underline focus:outline-none focus-visible:ring-2 focus-visible:ring-ss-brand"
                  >{item.label}</a>
                ) : (
                  <span data-testid={`news-text-${item.metric}`} className="text-ss-muted">{item.label}</span>
                )}
                <span className="block text-ss-subtle">
                  <ContainedText text={newsDetailText(item)} label={`Noticia ${item.metric}`} />
                </span>
              </li>
            ))}
          </ul>
          {notListed > 0 && (
            <p className="mt-1" data-testid={`news-not-listed-${coreId}`}>
              {notListed} noticia(s) única(s) elegible(s) no listada(s) por el tope del core.
            </p>
          )}
        </details>
      )}
      {result.limitations.length > 0 && (
        <details className="min-w-0 text-[11px] text-ss-subtle">
          <summary className="cursor-pointer">Limitaciones ({result.limitations.length})</summary>
          <ul className="mt-1 list-disc pl-4 space-y-1">
            {result.limitations.map((l, i) => <li key={i} className="min-w-0"><ContainedText text={l} label="Limitación" /></li>)}
          </ul>
        </details>
      )}
    </article>
  );
};

/** Las fichas diagnósticas en orden canónico. */
export const CoreDiagnosisGrid: React.FC<{
  results: readonly CoreResultDTO[];
  disabled?: ReadonlySet<CoreId> | undefined;
  conversationContext?: CoreDiagnosisConversationContext | undefined;
}> = ({ results, disabled, conversationContext }) => (
  <div className="grid grid-cols-1 gap-3 sm:grid-cols-2 xl:grid-cols-3" data-testid="core-grid">
    {CORE_IDS.map((id) => (
      <CoreDiagnosisCard
        key={id}
        coreId={id}
        result={results.find((r) => r.coreId === id)}
        disabled={disabled?.has(id) ?? false}
        conversationContext={conversationContext ? { ...conversationContext, coreResults: results } : undefined}
      />
    ))}
  </div>
);
