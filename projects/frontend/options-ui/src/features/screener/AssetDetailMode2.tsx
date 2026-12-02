import { useAccountAnalysisInputs } from './accountAnalysisInputs';
import React, { useCallback, useEffect, useId, useMemo, useRef, useState } from 'react';
import type { CoreId, CoreResultDTO, CoreStrategy, AnalyticalCoreId } from '@sixseven/contracts';
import type { OptionQuote } from '../../types';
import { useApp } from '../../context/AppContext';
import { Badge } from '../../components/Badge';
import { Button } from '../../components/Button';
import { LightweightCandleChart, type MonteCarloProjectionMode } from '../charts/LightweightCandleChart';
import type { ChartTimeframe } from '../charts/chartTypes';
import { filterCandlesByDate, getStartDateForPreset } from '../../utils/indicators';
import { buildMarkers, eventsFromCoreResults, aggregateDailyToWeekly, synthesizeIntradayFromDaily } from '../charts/markerAdapter';
import { useChartPalette } from '../charts/chartTheme';
import type { Candle } from '../charts/chartTypes';
import { ConfluenceToggles } from '../confluence/ConfluenceToggles';
import { useCoreThresholds } from '../confluence/CoreThresholdsContext';
import { sameThresholdConfig, type CoreThresholdConfig } from '../confluence/coreThresholds';
import { CORE_IDS, CORE_LABELS, type ConfluenceSummary, type ConfluenceWeights, USER_MODIFIED_METRIC } from '../confluence/confluenceTypes';
import {
  DEFAULT_ASSUMPTIONS,
  buildDeterministicIaCoreFallbackLocal,
  type AccountEvidence,
  type AccountSnapshot,
  type CoreEvaluationRequest,
  type ICoreEvaluationProvider,
  type ModelAssumptions,
} from '../confluence/coreProvider';
import { createBrowserProvider } from '../confluence/workerPlugins';
import { AiExplainerDrawer } from '../explainer/AiExplainerDrawer';
import {
  AI_METADATA_METRICS,
  NEWS_LINK_METRIC_PREFIX,
  NEWS_LISTED_METRIC,
  OutcomeMark,
  coreOutcome,
  formatFreshness,
  newsDetailText,
  newsNotListed,
  newsReferences,
  type CoreDiagnosisConversationContext,
} from './CoreDiagnosisCard';
import { isIaAppliedConfigMatching } from '../confluence/confluenceAdapter';
import { IaConversationPanel } from './IaConversationPanel';
import { EvidenceView } from './evidenceView';
import { ContainedText } from '../../components/ContainedText';
import { useMediaQuery } from '../../components/auth/LoginVisual';
import { chainStateOf, loadMarketBundle } from './marketLoader';
import { supplementaryFromFeeds } from './feedAdapter';
import { OrderPreviewModal, buildOccSymbol, type OrderPreviewParams } from './OrderPreviewModal';
import { daysToExpiration, evaluationCutoff, isOperableOptionRow, pickCandidate, toContractSnapshot } from './scanEngine';
import { DELTA_MAX, DELTA_MIN, DTE_MAX, DTE_MIN, type ChainRowInput, type MarketBundle, type Opportunity } from './screenerTypes';
import { IconChevronDown } from '../../components/icons';

export interface AssetDetailMode2Props {
  /** Entrada desde una fila del screener (vía 2). */
  initialOpportunity?: Opportunity | null;
  /** Entrada directa (vía 1). */
  initialSymbol?: string;
  initialStrategy?: CoreStrategy;
  /** Opción seleccionada desde la cadena para evaluar (vía ChainView). */
  initialContract?: OptionQuote | null;
  /** Poder de compra libre conocido (null si la cartera no está disponible). */
  freeBuyingPowerUSD?: number | null;
  account?: AccountSnapshot | null;
  accountEvidence?: AccountEvidence | null;
  strategyObservations?: CoreEvaluationRequest['strategyObservations'];
  /** Corte histórico explícito; una entrada heredada conserva el suyo. */
  asOf?: string;
  now?: () => string;
  /** Inyectables para pruebas. */
  provider?: ICoreEvaluationProvider;
  loadMarket?: (symbol: string) => Promise<MarketBundle>;
  autoLoad?: boolean;
  /** Selección de cores y pesos del ranking de origen (Modo 1); sin ella, los siete con peso 1. */
  initialEnabled?: readonly CoreId[];
  initialWeights?: ConfluenceWeights;
  /** Preferencia de la persona sobre Estrategia propia al volver de otra pantalla (rev. 9); sin ella, la selección recibida o seleccionada. */
  initialOwnEnabled?: boolean;
  /** Informa cada cambio de la casilla para conservarlo al cambiar de pantalla. */
  onOwnEnabledChange?: (enabled: boolean) => void;
  /** Continuar desde la previsualización hacia el preflight y la confirmación del usuario (opcional; sin ella es solo lectura). */
  onContinueToOrder?: (params: OrderPreviewParams) => void;
}

const defaultProvider = createBrowserProvider();
const yieldToUi = () => new Promise<void>((resolve) => setTimeout(resolve, 0));
const currentInstant = () => new Date().toISOString();
const EMPTY_RESULTS: readonly CoreResultDTO[] = Object.freeze([]);

interface Evaluation {
  bundle: MarketBundle | null;
  contract: ReturnType<typeof toContractSnapshot> | null;
  requestedContractNotice?: string | null;
  results: CoreResultDTO[];
  computeMs: number | null;
  asOf: string;
  isScanCutoff?: boolean;
  /** Umbrales con que se calcularon `results` ([UMB-ED-07]); ausente = predeterminados. */
  coreConfig?: CoreThresholdConfig;
}

/**
 * «Estrategia propia · Opcional» en Modo 2: presenta la declaración existente en un desplegable. Solo presentación: no
 * cambia la selección de cores, la evidencia ni la evaluación. Plegar o desplegar no borra lo escrito (el estado vive en
 * el hook de supuestos y los campos permanecen montados).
 */
/**
 * Detalle de un core en Modo 2 (componente propio; la ficha compartida `CoreDiagnosisCard` no se edita). Cuatro zonas:
 * encabezado, métricas principales, resultado del análisis y dos desplegables («Datos y evidencia», «Limitaciones del
 * modelo»). Muestra todos los datos del resultado original —toda la evidencia, no solo las primeras métricas— sin
 * reformularlos; conserva los identificadores de prueba de la ficha compartida.
 */
const CoreDetail: React.FC<{
  coreId: CoreId;
  result: CoreResultDTO | undefined;
  disabled: boolean;
  conversationContext?: CoreDiagnosisConversationContext | undefined;
}> = ({ coreId, result, disabled, conversationContext }) => {
  const [showConversation, setShowConversation] = useState(false);
  if (disabled) {
    return (
      <article className="rounded-lg border border-dashed border-ss-border bg-ss-panel p-4 text-xs" data-testid={`card-${coreId}`}>
        <header className="flex items-center justify-between gap-2">
          <h4 className="text-sm font-semibold text-ss-text">{CORE_LABELS[coreId]}</h4>
          <Badge size="sm" variant="outline">Desactivado</Badge>
        </header>
        <p className="mt-2 text-ss-muted">No participa en la confluencia; sus señales y marcadores están ocultos.</p>
      </article>
    );
  }
  if (!result) {
    return (
      <article className="rounded-lg border border-ss-border bg-ss-panel p-4 text-xs" data-testid={`card-${coreId}`}>
        <h4 className="text-sm font-semibold text-ss-text">{CORE_LABELS[coreId]}</h4>
        <p className="mt-2 text-ss-muted">Sin evaluación.</p>
      </article>
    );
  }
  const noData = result.status === 'UNAVAILABLE';
  const news = newsReferences(result);
  const notListed = newsNotListed(result);
  const evidence = result.evidence.filter((e) => !e.metric.startsWith(NEWS_LINK_METRIC_PREFIX) && e.metric !== NEWS_LISTED_METRIC);
  const newsSummary = result.evidence.find((e) => e.metric === NEWS_LISTED_METRIC);
  const userModified = result.evidence.find((e) => e.metric === USER_MODIFIED_METRIC);
  const paragraphs = (result.explanation ?? '').split(/(?<=[.!?])\s+(?=[A-ZÁÉÍÓÚÑ¿¡0-9])/).filter((x) => x.trim());
  const variant = result.status === 'PASS' ? 'gain' : result.status === 'FAIL' ? 'error' : result.status === 'DEGRADED' ? 'warning' : 'neutral';
  const subtitle = result.status === 'PASS' ? 'Cumple reglas evaluadas' : result.status === 'FAIL' ? 'No cumple reglas evaluadas'
    : result.status === 'DEGRADED' ? 'Datos degradados' : noData ? 'Datos incompletos' : null;
  const value = (v: unknown) => (typeof v === 'number' ? String(Number(v.toFixed(4))) : String(v));
  return (
    <article className="min-w-0 space-y-4 rounded-lg border border-ss-border bg-ss-panel p-4 text-xs" data-testid={`card-${coreId}`}>
      {/* 1 · Encabezado */}
      <header className="flex min-w-0 flex-wrap items-start justify-between gap-2">
        <div className="min-w-0">
          <h4 className="flex min-w-0 items-center gap-1.5 text-sm font-semibold text-ss-text">
            <OutcomeMark outcome={coreOutcome(result.status)} testId={`core-outcome-${coreId}`} />
            {CORE_LABELS[coreId]}
          </h4>
          {subtitle && <p className={`mt-0.5 text-[11px] ${result.status === 'DEGRADED' || noData ? 'text-ss-warning' : 'text-ss-muted'}`}>{subtitle}</p>}
        </div>
        <Badge size="sm" variant={variant}>{result.status}</Badge>
      </header>
      {userModified && (
        // [UMB-ED-08]: aviso visible de umbrales modificados por el usuario; sin marca ✓/✗.
        <p className="min-w-0 space-y-0.5 text-[11px] text-ss-warning [overflow-wrap:anywhere]" data-testid={`user-modified-${coreId}`}>
          <Badge size="sm" variant="warning">Umbrales modificados por el usuario</Badge>{' '}
          <span className="tabular-nums">{String(userModified.observedValue)}</span>
        </p>
      )}

      {/* 2 · Métricas principales (valores originales) */}
      <dl className="grid grid-cols-3 gap-2 tabular-nums">
        <div className="rounded-md bg-ss-bg px-2.5 py-2"><dt className="text-[10px] uppercase tracking-wide text-ss-subtle">Señal</dt><dd className="mt-0.5 text-sm font-semibold text-ss-text" data-testid={`signal-${coreId}`}>{result.signal}</dd></div>
        <div className="rounded-md bg-ss-bg px-2.5 py-2"><dt className="text-[10px] uppercase tracking-wide text-ss-subtle">Score</dt><dd className="mt-0.5 text-sm font-semibold text-ss-text" data-testid={`score-${coreId}`}>{noData ? 'N/A' : result.score.toFixed(2)}</dd><dd className="text-[10px] text-ss-subtle">cumplimiento de reglas</dd></div>
        <div className="rounded-md bg-ss-bg px-2.5 py-2"><dt className="text-[10px] uppercase tracking-wide text-ss-subtle">Confianza</dt><dd className="mt-0.5 text-sm font-semibold text-ss-text">{result.confidence.toFixed(2)}</dd><dd className="text-[10px] text-ss-subtle">completitud de evidencia</dd></div>
      </dl>

      {/* 3 · Resultado del análisis */}
      <section className="min-w-0 space-y-2" aria-label="Resultado del análisis">
        <h5 className="text-[11px] font-semibold uppercase tracking-wide text-ss-subtle">{noData ? <span data-testid={`unavailable-${coreId}`}>Motivo de UNAVAILABLE</span> : 'Resultado del análisis'}</h5>
        <div className="max-w-prose space-y-2 text-[13px] leading-relaxed text-ss-text [overflow-wrap:anywhere]">
          {paragraphs.length > 0 ? paragraphs.map((t, i) => <p key={i}>{t}</p>) : <p className="text-ss-muted">Sin explicación disponible.</p>}
        </div>
      </section>

      {/* 4 · Detalles secundarios (plegados) */}
      <div className="space-y-2">
        <details className="min-w-0 rounded-md border border-ss-border/70" data-testid={`evidence-${coreId}`}>
          <summary className="cursor-pointer px-3 py-2 font-medium text-ss-text focus-visible:outline focus-visible:outline-2 focus-visible:outline-ss-brand">Datos y evidencia ({evidence.length + news.length})</summary>
          <div className="space-y-3 border-t border-ss-border/70 p-3 text-[11px]">
            <p className="tabular-nums text-ss-subtle [overflow-wrap:anywhere]" data-testid={`provenance-${coreId}`}>
              Fuente: {result.source} · corte {result.asOf} · antigüedad {formatFreshness(result.freshnessSeconds)} · {result.timeframe} · v{result.version}
            </p>
            <EvidenceView coreId={coreId} evidence={result.evidence} />
            {news.length > 0 && (
              <details className="min-w-0 text-ss-subtle" data-testid={`news-${coreId}`}>
                <summary className="cursor-pointer text-ss-text">Noticias y fuentes ({news.length}{notListed > 0 ? ` de ${news.length + notListed}` : ''})</summary>
                <ul className="mt-1 space-y-1" aria-label="Noticias y fuentes">
                  {news.map((item) => (
                    <li key={item.metric} className="min-w-0 break-words [overflow-wrap:anywhere]">
                      {item.url ? (
                        <a href={item.url} target="_blank" rel="noopener noreferrer nofollow" data-testid={`news-link-${item.metric}`}
                          className="text-ss-brand underline focus:outline-none focus-visible:ring-2 focus-visible:ring-ss-brand">{item.label}</a>
                      ) : (
                        <span data-testid={`news-text-${item.metric}`} className="text-ss-muted">{item.label}</span>
                      )}
                      <span className="block text-ss-subtle">Publicada: {item.publishedAt} · <ContainedText text={newsDetailText(item)} label={`Noticia ${item.metric}`} /></span>
                    </li>
                  ))}
                </ul>
                {newsSummary && <p className="mt-1">Listadas: {String(newsSummary.observedValue)} de {String(newsSummary.thresholdValue)}</p>}
                {notListed > 0 && <p className="mt-1" data-testid={`news-not-listed-${coreId}`}>{notListed} noticia(s) única(s) elegible(s) no listada(s) por el tope del core.</p>}
              </details>
            )}
          </div>
        </details>
        <details className="min-w-0 rounded-md border border-ss-border/70" data-testid={`limitations-${coreId}`}>
          <summary className="cursor-pointer px-3 py-2 font-medium text-ss-text focus-visible:outline focus-visible:outline-2 focus-visible:outline-ss-brand">Limitaciones del modelo ({result.limitations.length})</summary>
          <div className="border-t border-ss-border/70 p-3 text-[11px]">
            {result.limitations.length > 0
              ? <ul className="space-y-2">{result.limitations.map((l, i) => <li key={i} className="min-w-0 border-l-2 border-ss-border pl-2 text-ss-muted [overflow-wrap:anywhere]"><ContainedText text={l} label="Limitación" /></li>)}</ul>
              : <p className="text-ss-muted">El core no declaró limitaciones.</p>}
          </div>
        </details>
      </div>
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
    </article>
  );
};

/** Estado comprensible de cada core (no es una recomendación: describe el resultado de sus reglas). */
type DiagState = 'PASS' | 'FAIL' | 'UNAVAILABLE' | 'DEGRADED' | 'OTHER' | 'NONE' | 'OFF' | 'LOADING';
const DIAG_LABEL: Record<DiagState, string> = {
  PASS: 'Cumple reglas evaluadas', FAIL: 'No cumple reglas evaluadas', UNAVAILABLE: 'No se pudo evaluar',
  DEGRADED: 'Evaluado con datos degradados', OTHER: 'Otro estado', NONE: 'Sin evaluación', OFF: 'Desactivado', LOADING: 'Calculando…',
};
const DIAG_DOT: Record<DiagState, string> = {
  PASS: 'bg-ss-gain', FAIL: 'bg-ss-error', UNAVAILABLE: 'bg-ss-subtle', DEGRADED: 'bg-ss-warning', OTHER: 'bg-ss-subtle',
  NONE: 'border border-ss-subtle', OFF: 'border border-dashed border-ss-subtle', LOADING: 'bg-ss-brand/50',
};
const diagStateOf = (r: CoreResultDTO | undefined, off: boolean, loading: boolean): DiagState =>
  off ? 'OFF' : !r ? (loading ? 'LOADING' : 'NONE')
    : r.status === 'PASS' || r.status === 'FAIL' || r.status === 'UNAVAILABLE' || r.status === 'DEGRADED' ? r.status : 'OTHER';
/** Primera frase de la explicación real del core; sin explicación, una etiqueta neutral (nunca un diagnóstico nuevo). */
const shortReason = (r: CoreResultDTO | undefined, state: DiagState): string => {
  if (state === 'OFF') return 'No participa en la confluencia.';
  if (state === 'LOADING') return 'Evaluando con los datos actuales.';
  if (!r) return 'Activado, sin resultado en esta evaluación.';
  const text = (r.explanation ?? '').trim();
  if (!text) return 'Sin explicación breve disponible.';
  const first = text.split(/(?<=[.!?])\s/)[0]!;
  return first.length > 140 ? `${first.slice(0, 137).trimEnd()}…` : first;
};

/**
 * Panel de diagnósticos de Modo 2: resumen, lista compacta de los siete cores y un único detalle. El detalle es la ficha
 * compartida `CoreDiagnosisCard` completa (sin editarla): evidencia, reglas, umbrales, fuente, fecha y limitaciones
 * íntegros. Patrón de pestañas accesible (flechas, Inicio/Fin, Enter/Espacio).
 */
const DiagnosticsPanel: React.FC<{
  results: readonly CoreResultDTO[] | null;
  disabled: ReadonlySet<CoreId>;
  loading: boolean;
  error: string | null;
  summary: ConfluenceSummary | null;
  conversationContext?: CoreDiagnosisConversationContext | undefined;
}> = ({ results, disabled, loading, error, summary, conversationContext }) => {
  const wide = useMediaQuery('(min-width: 1280px)', true);
  const firstEnabled = CORE_IDS.find((id) => !disabled.has(id)) ?? CORE_IDS[0]!;
  const [selected, setSelected] = useState<CoreId>(firstEnabled);
  const tabRefs = useRef<Partial<Record<CoreId, HTMLButtonElement | null>>>({});
  const baseId = useId();
  const states = CORE_IDS.map((id) => {
    const r = results?.find((x) => x.coreId === id);
    return { id, r, state: diagStateOf(r, disabled.has(id), loading) };
  });
  const enabledCount = CORE_IDS.length - disabled.size;
  const count = (st: DiagState) => states.filter((x) => x.state === st).length;
  const chips: Array<[DiagState, string]> = [
    ['PASS', 'cumplen'], ['FAIL', 'no cumplen'], ['UNAVAILABLE', 'no se pudieron evaluar'], ['DEGRADED', 'con datos degradados'],
    ['OTHER', 'en otro estado'], ['NONE', 'sin evaluación'],
  ];
  const move = (from: CoreId, delta: number | 'home' | 'end') => {
    const i = CORE_IDS.indexOf(from);
    const next = delta === 'home' ? 0 : delta === 'end' ? CORE_IDS.length - 1 : (i + delta + CORE_IDS.length) % CORE_IDS.length;
    const id = CORE_IDS[next]!;
    setSelected(id);
    tabRefs.current[id]?.focus();
  };
  const detail = (id: CoreId, r: CoreResultDTO | undefined, state: DiagState) => (
    <div key={`panel-${id}`} role="tabpanel" id={`${baseId}-panel-${id}`} aria-labelledby={`${baseId}-tab-${id}`} hidden={selected !== id}
      className="min-w-0 space-y-2" data-testid={`diag-detail-${id}`}>
      <CoreDetail
        coreId={id}
        result={r}
        disabled={state === 'OFF'}
        conversationContext={conversationContext ? { ...conversationContext, coreResults: results ?? undefined } : undefined}
      />
    </div>
  );

  if (!results) {
    return <p className="rounded-lg border border-dashed border-ss-border px-3 py-2 text-xs text-ss-muted" data-testid="mode2-summary">
      {loading ? 'Calculando: todavía no hay resultado; no se muestra ninguna evaluación provisional.'
        : error ? 'La evaluación no se completó; revisa el error indicado arriba.' : 'Sin evaluación: elige el activo y pulsa «Evaluar».'}</p>;
  }
  return (
    <div className="min-w-0 space-y-3" data-testid="core-grid">
      <div className="flex min-w-0 flex-wrap items-baseline gap-x-4 gap-y-1 rounded-lg border border-ss-border bg-ss-panel px-3 py-2 text-xs" data-testid="mode2-summary">
        <span className="font-semibold text-ss-text" data-testid="mode2-summary-selected">{enabledCount} de {CORE_IDS.length} cores seleccionados</span>
        {loading ? <span className="text-ss-muted">Calculando con los datos actuales…</span>
          : chips.filter(([st]) => count(st) > 0).map(([st, txt]) => (
            <span key={st} className="inline-flex items-center gap-1.5 text-ss-text" data-testid={`mode2-summary-${st}`}>
              <span aria-hidden className={`inline-block h-2 w-2 rounded-full ${DIAG_DOT[st]}`} />
              <span className="tabular-nums font-semibold">{count(st)}</span> {txt}
            </span>
          ))}
        {!loading && summary && (
          <span className="text-ss-muted" data-testid="mode2-summary-confluence">Confluencia {summary.confluencePct === null ? 'no evaluable' : `${summary.confluencePct.toFixed(1)}%`} (no es PoP)</span>
        )}
      </div>
      <div className={`min-w-0 ${wide ? 'grid grid-cols-[16rem_minmax(0,1fr)] items-start gap-3' : ''}`}>
        <div role="tablist" aria-orientation="vertical" aria-label="Diagnósticos de los siete cores"
          className="min-w-0 divide-y divide-ss-border/70 overflow-hidden rounded-lg border border-ss-border bg-ss-panel">
          {states.map(({ id, r, state }) => {
            const isSel = selected === id;
            return (
              <React.Fragment key={id}>
                <button ref={(el) => { tabRefs.current[id] = el; }} type="button" role="tab" id={`${baseId}-tab-${id}`}
                  aria-selected={isSel} aria-controls={`${baseId}-panel-${id}`} tabIndex={isSel ? 0 : -1} data-testid={`diag-row-${id}`}
                  onClick={() => setSelected(id)}
                  onKeyDown={(e) => {
                    if (e.key === 'ArrowDown') { e.preventDefault(); move(id, 1); }
                    else if (e.key === 'ArrowUp') { e.preventDefault(); move(id, -1); }
                    else if (e.key === 'Home') { e.preventDefault(); move(id, 'home'); }
                    else if (e.key === 'End') { e.preventDefault(); move(id, 'end'); }
                  }}
                  className={`flex w-full min-w-0 items-start gap-2.5 px-3 py-2.5 text-left text-xs transition-colors focus-visible:outline focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-ss-brand ${isSel ? 'bg-ss-raised' : 'hover:bg-ss-raised/50'}`}>
                  <span aria-hidden className={`mt-1 inline-block h-2.5 w-2.5 shrink-0 rounded-full ${DIAG_DOT[state]}`} />
                  <span className="min-w-0 flex-1">
                    <span className="flex flex-wrap items-baseline justify-between gap-x-2">
                      <span className="font-semibold text-ss-text">{CORE_LABELS[id]}</span>
                      <span className={`text-[11px] ${state === 'FAIL' ? 'text-ss-error' : state === 'PASS' ? 'text-ss-gain' : state === 'DEGRADED' ? 'text-ss-warning' : 'text-ss-muted'}`} data-testid={`diag-state-${id}`}>{DIAG_LABEL[state]}</span>
                    </span>
                    <span className="mt-0.5 block text-[11px] text-ss-muted [overflow-wrap:anywhere]" data-testid={`diag-reason-${id}`}>{shortReason(r, state)}</span>
                  </span>
                </button>
                {!wide && isSel && <div className="bg-ss-bg/60 p-2">{detail(id, r, state)}</div>}
              </React.Fragment>
            );
          })}
        </div>
        {wide
          ? <div className="min-w-0">{states.map(({ id, r, state }) => detail(id, r, state))}</div>
          : <div hidden>{states.filter(({ id }) => id !== selected).map(({ id, r, state }) => detail(id, r, state))}</div>}
      </div>
    </div>
  );
};

const NONE_LOCKED: readonly CoreId[] = [];
type PortfolioReader = { status: 'OK' | 'NO_READER' | 'AMBIGUOUS' | 'NO_ACCOUNT'; label: string | null };
const OwnStrategyPanel: React.FC<{
  open: boolean; onToggle: (open: boolean) => void; participates: boolean;
  fromMode1: boolean; children: React.ReactNode; reader: PortfolioReader; transferSymbol: string;
}> = ({ open, onToggle, participates, fromMode1, children, reader, transferSymbol }) => (
  <details className="min-w-0 rounded border border-ss-border bg-ss-panel text-xs" data-testid="mode2-own-strategy" open={open}
    onToggle={(e) => onToggle((e.currentTarget as HTMLDetailsElement).open)}>
    <summary className="flex cursor-pointer flex-wrap items-center justify-between gap-2 px-3 py-2">
      <span className="font-semibold text-ss-text">Estrategia propia · Opcional</span>
      <span className="flex flex-wrap items-center gap-1.5" data-testid="mode2-own-strategy-state">
        <Badge size="sm" variant={participates ? 'brand' : 'outline'}>{participates ? 'Incluida' : 'No incluida'}</Badge>
        <span className="text-ss-muted">{participates ? 'Participa en la evaluación' : 'No participa'}</span>
      </span>
    </summary>
    <div className="min-w-0 space-y-2 border-t border-ss-border/70 p-3">
      <p className="text-ss-text">Puedes desmarcarla en la lista de cores; evalúa el activo y el contrato que eliges, sin cambiarlos.</p>
      {fromMode1 && participates && (
        <p className="text-ss-muted" data-testid="mode2-own-strategy-from-mode1">Incluida desde Modo 1 para {transferSymbol}.</p>
      )}
      {children}
      <p className={reader.status === 'OK' ? 'text-ss-muted' : 'text-ss-warning'} data-testid="mode2-own-strategy-reader">
        {reader.status === 'OK' ? `Datos de cartera: ${reader.label}, la cuenta de tu sesión (solo lectura).`
          : reader.status === 'NO_READER' ? `Tu cuenta de sesión (${reader.label}) no tiene lector de cartera: efectivo y acciones no disponibles; Estrategia propia quedará «sin datos». No se consultan cuentas de otro broker.`
            : reader.status === 'AMBIGUOUS' ? `La sesión no identifica cuál de tus cuentas ${reader.label} usar: no se lee ninguna; Estrategia propia quedará «sin datos».`
              : 'Sin cuenta conectada: efectivo y acciones no disponibles; Estrategia propia quedará «sin datos».'}
      </p>
      <p className="text-ss-muted">Incluirla no es una evaluación aprobada: sin cuenta verificada o contrato operable el resultado será «No se pudo evaluar».</p>
    </div>
  </details>
);

/** Presentación del modo: qué hace y su recorrido en tres pasos (solo texto; sin lógica). */
const ModeIntro: React.FC<{ mode: string; title: string; text: string; steps: readonly string[] }> = ({ mode, title, text, steps }) => (
  <header className="min-w-0 space-y-2" data-testid="mode-intro">
    <span className="text-xs font-semibold uppercase tracking-wider text-ss-brand">{mode}</span>
    <h2 className="text-xl font-bold text-ss-text">{title}</h2>
    <p className="max-w-3xl text-sm text-ss-text">{text}</p>
    <ol className="flex min-w-0 flex-wrap items-center gap-x-2 gap-y-1 text-xs text-ss-muted" aria-label="Cómo funciona">
      {steps.map((s, i) => (
        <li key={s} className="flex items-center gap-2">
          {i > 0 && <span aria-hidden className="text-ss-subtle">→</span>}
          <span className="rounded-full border border-ss-border bg-ss-panel px-2.5 py-0.5 font-medium text-ss-text">{s}</span>
        </li>
      ))}
    </ol>
  </header>
);

export const AssetDetailMode2: React.FC<AssetDetailMode2Props> = ({
  initialOpportunity = null,
  initialSymbol,
  initialStrategy = 'CASH_SECURED_PUT',
  initialContract = null,
  freeBuyingPowerUSD = null,
  account = null,
  accountEvidence,
  strategyObservations,
  asOf,
  now = currentInstant,
  provider = defaultProvider,
  loadMarket,
  autoLoad = true,
  initialEnabled,
  initialWeights,
  initialOwnEnabled,
  onOwnEnabledChange,
  onContinueToOrder,
}) => {
  const { api } = useApp();
  const accountInputs = useAccountAnalysisInputs({ now });
  // [UMB-ED-06]: la configuración se fija al iniciar cada evaluación (ref, sin reiniciar el callback).
  const thresholds = useCoreThresholds();
  const thresholdsRef = useRef(thresholds);
  thresholdsRef.current = thresholds;
  const initSym = (initialOpportunity?.symbol ?? initialSymbol ?? initialContract?.underlying ?? 'AAPL').toUpperCase();
  const initStrat: CoreStrategy = initialOpportunity?.strategy ?? (initialContract ? (initialContract.optionType === 'CALL' ? 'COVERED_CALL' : 'CASH_SECURED_PUT') : initialStrategy);
  const initOptSym = initialOpportunity?.optionSymbol ?? initialContract?.symbol ?? null;
  const initExp = initialOpportunity?.expirationDate ?? initialContract?.expiration ?? null;

  const [symbol, setSymbol] = useState(initSym);
  const [strategy, setStrategy] = useState<CoreStrategy>(initStrat);
  const [contractSymbol, setContractSymbol] = useState<string | null>(initOptSym);
  const [requestedContractSymbol, setRequestedContractSymbol] = useState<string | null>(initOptSym);
  const requestedContractRef = useRef(requestedContractSymbol);
  requestedContractRef.current = requestedContractSymbol;
  const [expiration, setExpiration] = useState<string | null>(initExp);
  const [pendingExpiration, setPendingExpiration] = useState<string | null>(null);
  const pendingExpirationRef = useRef<string | null>(null);
  pendingExpirationRef.current = pendingExpiration;
  const [assumptions, setAssumptions] = useState<ModelAssumptions>({ ...DEFAULT_ASSUMPTIONS });
  const [evaluation, setEvaluation] = useState<Evaluation | null>(null);
  const [hasEvaluated, setHasEvaluated] = useState(false);
  const [summary, setSummary] = useState<ConfluenceSummary | null>(null);
  const [ownOpen, setOwnOpen] = useState(false);
  // [M2UX-06], [M2UX-07] (rev. 9) Estrategia propia parte seleccionada en Modo 2, en entrada directa y desde Modo 1; sin
  // depender de evidencia de cuenta. Desde Modo 1 se respeta la selección recibida (incluida una desactivación explícita).
  const ownFromMode1 = Boolean(initialEnabled?.includes('ESTRATEGIA_PROPIA'));
  const startEnabled = useMemo(() => {
    const base = [...(initialEnabled ?? CORE_IDS)].filter((id) => id !== 'ESTRATEGIA_PROPIA');
    const own = initialOwnEnabled ?? (initialEnabled ? initialEnabled.includes('ESTRATEGIA_PROPIA') : true);
    return own ? [...base, 'ESTRATEGIA_PROPIA' as CoreId] : base;
  }, [initialEnabled, initialOwnEnabled]);
  const [enabledCores, setEnabledCores] = useState<ReadonlySet<CoreId>>(() => new Set(startEnabled));
  const ownSelected = enabledCores.has('ESTRATEGIA_PROPIA');
  useEffect(() => { onOwnEnabledChange?.(ownSelected); }, [ownSelected]); // eslint-disable-line react-hooks/exhaustive-deps
  const disabledCores = useMemo(() => new Set(CORE_IDS.filter((id) => !enabledCores.has(id))), [enabledCores]);
  const [coreWeights, setCoreWeights] = useState<ConfluenceWeights>(() => ({ ...(initialWeights ?? {}) }));
  const coreWeightsRef = useRef(coreWeights);
  coreWeightsRef.current = coreWeights;
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [previewOpen, setPreviewOpen] = useState(false);

  // Estados para controles de gráfica (temporalidad, rango de fechas, capas)
  const [chartTimeframe, setChartTimeframe] = useState<ChartTimeframe>('1Day');
  const [timeframeMenuOpen, setTimeframeMenuOpen] = useState(false);
  const timeframeMenuRef = useRef<HTMLDivElement | null>(null);

  const [emaMenuOpen, setEmaMenuOpen] = useState(false);
  const emaMenuRef = useRef<HTMLDivElement | null>(null);
  const [emaOptions, setEmaOptions] = useState<{
    ema20: boolean;
    ema50: boolean;
    ema200: boolean;
  }>({
    ema20: true,
    ema50: true,
    ema200: true,
  });

  const [intradayCache, setIntradayCache] = useState<Record<string, Candle[]>>({});
  const [loadingIntraday, setLoadingIntraday] = useState(false);

  const [datePreset, setDatePreset] = useState<'1M' | '3M' | '6M' | '1A' | 'ALL' | 'CUSTOM'>('ALL');
  const [startDate, setStartDate] = useState<string>('');
  const [endDate, setEndDate] = useState<string>('');
  const [visibleLayers, setVisibleLayers] = useState({
    spot: true,
    supportResistance: true,
    emas: true,
    bollinger: true,
    strikeBreakeven: true,
    monteCarlo: true,
  });

  // Estados para proyecciones avanzadas (Monte Carlo, P&L, Catalizadores)
  const [projectionOptions, setProjectionOptions] = useState<{
    cone: boolean;
    bellCurve: boolean;
    threeLevels: boolean;
    median: boolean;
    spaghetti: boolean;
    pnlZones: boolean;
    earningsCatalyst: boolean;
  }>({
    cone: true,
    bellCurve: true,
    threeLevels: false,
    median: true,
    spaghetti: false,
    pnlZones: true,
    earningsCatalyst: true,
  });
  const [projectionMenuOpen, setProjectionMenuOpen] = useState(false);
  const projectionMenuRef = useRef<HTMLDivElement | null>(null);

  useEffect(() => {
    if (!projectionMenuOpen && !timeframeMenuOpen && !emaMenuOpen) return;
    const handleClickOutside = (e: MouseEvent) => {
      const target = e.target as Node;
      if (projectionMenuOpen && projectionMenuRef.current && !projectionMenuRef.current.contains(target)) {
        setProjectionMenuOpen(false);
      }
      if (timeframeMenuOpen && timeframeMenuRef.current && !timeframeMenuRef.current.contains(target)) {
        setTimeframeMenuOpen(false);
      }
      if (emaMenuOpen && emaMenuRef.current && !emaMenuRef.current.contains(target)) {
        setEmaMenuOpen(false);
      }
    };
    document.addEventListener('mousedown', handleClickOutside);
    return () => document.removeEventListener('mousedown', handleClickOutside);
  }, [projectionMenuOpen, timeframeMenuOpen, emaMenuOpen]);

  const toggleLayer = useCallback((layer: keyof typeof visibleLayers) => {
    setVisibleLayers((prev) => ({ ...prev, [layer]: !prev[layer] }));
  }, []);

  const handleSelectPreset = useCallback((preset: '1M' | '3M' | '6M' | '1A' | 'ALL') => {
    setDatePreset(preset);
    if (preset === 'ALL') {
      setStartDate('');
      setEndDate('');
    } else {
      const s = getStartDateForPreset(preset);
      setStartDate(s ?? '');
      setEndDate(new Date().toISOString().slice(0, 10));
    }
  }, []);
  const runId = useRef(0);
  const evaluationRef = useRef<Evaluation | null>(null);
  evaluationRef.current = evaluation;
  const activeRequest = useRef<{
    symbol: string;
    strategy: CoreStrategy;
    contract: string | null;
    bundle?: MarketBundle;
    asOf?: string;
    isScanCutoff?: boolean;
  } | null>(null);
  const enabledRef = useRef(enabledCores);
  enabledRef.current = enabledCores;
  const selectionKey = CORE_IDS.filter((id) => enabledCores.has(id)).join(',');

  const invalidate = useCallback(() => {
    ++runId.current;
    setEvaluation(null);
    evaluationRef.current = null;
    activeRequest.current = null;
    setSummary(null);
    setLoading(false);
    setPreviewOpen(false);
    setPendingExpiration(null);
    pendingExpirationRef.current = null;
  }, []);

  const evaluate = useCallback(async (
    sym: string,
    strat: CoreStrategy,
    wantedContract: string | null,
    reuse?: MarketBundle,
    pendingExp?: string | null,
    reuseAsOf?: string,
    isScanCutoff?: boolean,
  ) => {
    const id = ++runId.current;
    // [UMB-ED-06]: la configuración de umbrales se fija al iniciar la evaluación, antes de cargar mercado y feeds.
    const coreConfig = thresholdsRef.current.config;
    const effectivePendingExp = pendingExp !== undefined ? pendingExp : pendingExpirationRef.current;
    setRequestedContractSymbol(wantedContract);
    requestedContractRef.current = wantedContract;
    setPendingExpiration(effectivePendingExp);
    pendingExpirationRef.current = effectivePendingExp;
    const effectiveReuseAsOf = reuse
      ? (reuseAsOf ?? (reuse === activeRequest.current?.bundle ? activeRequest.current?.asOf : undefined))
      : undefined;
    const effectiveIsScanCutoff = reuse
      ? (isScanCutoff ?? (activeRequest.current?.isScanCutoff ?? (reuse === initialOpportunity?.marketBundle)))
      : false;
    activeRequest.current = {
      symbol: sym,
      strategy: strat,
      contract: wantedContract,
      ...(reuse ? { bundle: reuse, asOf: effectiveReuseAsOf } : {}),
      isScanCutoff: effectiveIsScanCutoff,
    };
    setLoading(true);
    setError(null);
    setSummary(null);
    setPreviewOpen(false);
    setEvaluation((prev) => {
      if (!prev) return null;
      if (effectivePendingExp) {
        const next: Evaluation = {
          ...prev,
          contract: null,
          requestedContractNotice: `Elija un strike del vencimiento ${effectivePendingExp} para evaluar contratos.`,
          results: [],
          computeMs: 0,
        };
        evaluationRef.current = next;
        return next;
      }
      if (wantedContract && prev.contract && prev.contract.symbol !== wantedContract) {
        const next: Evaluation = {
          ...prev,
          contract: null,
          requestedContractNotice: null,
          results: [],
          computeMs: 0,
        };
        evaluationRef.current = next;
        return next;
      }
      return reuse ? prev : null;
    });
    try {
      const targetExp = effectivePendingExp || initialContract?.expiration || null;
      const loader = loadMarket ?? ((s: string) => loadMarketBundle(api, s, now, targetExp));
      const bundle = reuse ?? await loader(sym);
      if (id !== runId.current) return;
      activeRequest.current = {
        symbol: sym,
        strategy: strat,
        contract: wantedContract,
        bundle,
        ...(effectiveReuseAsOf ? { asOf: effectiveReuseAsOf } : {}),
        isScanCutoff: effectiveIsScanCutoff,
      };
      let contract: Evaluation['contract'] = null;
      let requestedContractNotice: string | null = null;

      const isOperable = (r: ChainRowInput): boolean => isOperableOptionRow(r, strat, bundle.fetchedAt);

      if (wantedContract) {
        // W-1: Si hay contrato solicitado (p. ej. desde screener o selección explícita), usar únicamente ese contrato si existe y es operable.
        // Si falta o es inoperable: contract = null, sin sustitución silenciosa por pickCandidate u otro contrato.
        const chosen = bundle.chain.find((r) => r.symbol === wantedContract);
        if (chosen && isOperable(chosen)) {
          contract = toContractSnapshot(chosen, bundle.chainSource ?? 'CHAIN', bundle.fetchedAt);
        } else {
          requestedContractNotice = chosen
            ? `El contrato solicitado (${wantedContract}) no es operable en la cadena; sin sustitución (evaluación cuantitativa sobre subyacente).`
            : `El contrato solicitado (${wantedContract}) ya no está en la cadena; sin sustitución (evaluación cuantitativa sobre subyacente).`;
        }
      } else if (effectivePendingExp) {
        // W-1 (Vencimiento): El usuario seleccionó un vencimiento explícito pero aún no ha elegido strike.
        // Sin sustitución silenciosa: contract = null, orden deshabilitada y aviso explícito sin autopick.
        contract = null;
        requestedContractNotice = `Elija un strike del vencimiento ${effectivePendingExp} para evaluar contratos.`;
      } else if (bundle.spot) {
        // Autopick: solo cuando no hay contrato solicitado ni filtro de vencimiento pendiente
        const row = pickCandidate(bundle.chain, strat, bundle.spot.price, bundle.fetchedAt, { requireStrategyPropiaBands: enabledRef.current.has('ESTRATEGIA_PROPIA') })?.row
          ?? bundle.chain.find((r) => isOperable(r)
            && (strat === 'COVERED_CALL' ? r.strike > bundle.spot!.price : r.strike < bundle.spot!.price));
        if (row) contract = toContractSnapshot(row, bundle.chainSource ?? 'CHAIN', bundle.fetchedAt);
      }
      await yieldToUi(); // permite pintar el estado "calculando" antes del cálculo síncrono de Monte Carlo
      const t0 = performance.now();
      // Datos generales de FUNDAMENTAL/INSTITUCIONAL/NOTICIAS (cada core declara su motivo si falta algo). Sin feed: sin datos, no inventados.
      const only = CORE_IDS.filter((coreId) => enabledRef.current.has(coreId));
      const needsFeeds = only.some((coreId) => ['FUNDAMENTAL', 'INSTITUCIONAL', 'NOTICIAS'].includes(coreId))
        || (strat === 'CASH_SECURED_PUT' && only.includes('ESTRATEGIA_PROPIA'));
      let feedError: unknown;
      const feeds = needsFeeds && bundle.spot
        ? await api.getCoreFeeds?.(sym, contract?.expirationDate, bundle.spot.price, contract?.symbol).catch((e: unknown) => { feedError = e; return null; }) ?? null
        : null;
      const { supplementary, feedDiagnostics } = supplementaryFromFeeds(feeds, feedError);
      const accountRead = accountEvidence === undefined && !account && only.includes('ESTRATEGIA_PROPIA')
        ? await accountInputs.load(sym) : null;
      const effectiveAccountEvidence = accountEvidence !== undefined ? accountEvidence : account ? undefined : accountRead?.evidence ?? null;
      const effectiveObservations = strategyObservations ?? accountInputs.observations(sym);
      const effectiveHistoricalAsOf = asOf ?? effectiveReuseAsOf;
      const evalAt = evaluationCutoff(bundle.fetchedAt, now, effectiveHistoricalAsOf);
      if (id !== runId.current) return;
      const queriedContract = contract?.symbol;
      if (!wantedContract && !effectivePendingExp && bundle.spot) {
        const selected = pickCandidate(bundle.chain, strat, bundle.spot.price, evalAt, { requireStrategyPropiaBands: enabledRef.current.has('ESTRATEGIA_PROPIA') })?.row
          ?? bundle.chain.find((r) => isOperable(r)
            && (strat === 'COVERED_CALL' ? r.strike > bundle.spot!.price : r.strike < bundle.spot!.price));
        contract = selected ? toContractSnapshot(selected, bundle.chainSource ?? 'CHAIN', bundle.fetchedAt) : null;
      }
      if (contract?.symbol !== queriedContract && supplementary.INSTITUCIONAL) {
        feedDiagnostics.INSTITUCIONAL = { status: 'UNAVAILABLE', reasonCode: 'INVALID_DATA', message: 'El contrato cambió al fijar el corte; el feed institucional corresponde al candidato previo.' };
      }
      const results = await provider.evaluate({
        symbol: sym,
        strategy: strat,
        ...(coreConfig ? { coreConfig } : {}),
        asOf: evalAt,
        evaluatedAt: evalAt,
        ...(Object.keys(supplementary).length > 0 ? { supplementary } : {}),
        feedDiagnostics,
        candles: bundle.candles,
        spot: bundle.spot,
        option: contract,
        account,
        ...(effectiveAccountEvidence !== undefined ? { accountEvidence: effectiveAccountEvidence } : {}),
        ...(effectiveObservations ? { strategyObservations: effectiveObservations } : {}),
        assumptions: { ...assumptions, ...accountInputs.assumptions },
        only,
        coreWeights: coreWeightsRef.current,
      });
      const computeMs = performance.now() - t0;
      if (id !== runId.current) return;
      const evalObj: Evaluation = { bundle, contract, requestedContractNotice, results, computeMs, asOf: evalAt, isScanCutoff: effectiveIsScanCutoff,
        ...(coreConfig ? { coreConfig } : {}) };
      setEvaluation(evalObj);
      evaluationRef.current = evalObj;
      activeRequest.current = { symbol: sym, strategy: strat, contract: wantedContract, bundle, asOf: evalAt, isScanCutoff: effectiveIsScanCutoff };
      setHasEvaluated(true);
      if (contract) {
        setContractSymbol(contract.symbol);
        setExpiration(contract.expirationDate);
      } else {
        setContractSymbol(null);
        if (effectivePendingExp) {
          setExpiration(effectivePendingExp);
        }
      }
      if (bundle.errors.length > 0 && !bundle.spot) setError(bundle.errors.join(' · '));
    } catch (e) {
      if (id === runId.current) {
        setError(e instanceof Error ? e.message : String(e));
        setEvaluation(null);
        evaluationRef.current = null;
      }
    } finally {
      if (id === runId.current) setLoading(false);
    }
  }, [account, accountEvidence, api, assumptions, asOf, loadMarket, now, provider, strategyObservations, accountInputs.load, accountInputs.observations, accountInputs.assumptions]);

  const evaluateRef = useRef(evaluate);
  evaluateRef.current = evaluate;
  const previousEvaluator = useRef(evaluate);
  useEffect(() => {
    previousEvaluator.current = evaluateRef.current;
    const sym = (initialOpportunity?.symbol ?? initialSymbol ?? initialContract?.underlying)?.toUpperCase();
    if (!autoLoad || !sym) return;
    const strat = initialOpportunity?.strategy ?? (initialContract ? (initialContract.optionType === 'CALL' ? 'COVERED_CALL' : 'CASH_SECURED_PUT') : initialStrategy);
    setSymbol(sym);
    setStrategy(strat);
    const effectiveContract = initialOpportunity?.optionSymbol ?? initialContract?.symbol ?? null;
    const effectiveExp = initialOpportunity?.expirationDate ?? initialContract?.expiration ?? null;
    setRequestedContractSymbol(effectiveContract);
    requestedContractRef.current = effectiveContract;
    setPendingExpiration(null);
    pendingExpirationRef.current = null;
    if (initialOpportunity && (initialOpportunity.marketBundle || initialOpportunity.results.length > 0)
      && (asOf === undefined || asOf === initialOpportunity.asOf)) {
      const inherited: Evaluation = {
        bundle: initialOpportunity.marketBundle ?? null, contract: initialOpportunity.contract,
        results: initialOpportunity.results, asOf: initialOpportunity.asOf, computeMs: null,
        isScanCutoff: true,
        ...(initialOpportunity.coreConfig ? { coreConfig: initialOpportunity.coreConfig } : {}),
      };
      evaluationRef.current = inherited;
      activeRequest.current = { symbol: sym, strategy: strat, contract: effectiveContract, ...(initialOpportunity.marketBundle ? { bundle: initialOpportunity.marketBundle, asOf: initialOpportunity.asOf } : {}), isScanCutoff: true };
      setEvaluation(inherited);
      setContractSymbol(effectiveContract);
      setExpiration(initialOpportunity.expirationDate);
      setHasEvaluated(true);
      setSummary(null);
      setLoading(false);
      setError(null);
      setPreviewOpen(false);
    } else {
      void evaluateRef.current(sym, strat, effectiveContract, undefined, null);
    }
    return () => { ++runId.current; };
  }, [autoLoad, initialOpportunity, initialSymbol, initialStrategy, initialContract]);

  useEffect(() => {
    if (previousEvaluator.current === evaluate) return;
    previousEvaluator.current = evaluate;
    const active = activeRequest.current;
    if (active) void evaluate(active.symbol, active.strategy, active.contract, active.bundle, pendingExpirationRef.current, active.asOf, active.isScanCutoff);
  }, [evaluate]);

  const previousSelection = useRef(selectionKey);
  useEffect(() => {
    if (previousSelection.current === selectionKey) return;
    previousSelection.current = selectionKey;
    const prior = evaluationRef.current;
    if (prior) void evaluate(symbol, strategy, requestedContractRef.current, activeRequest.current?.bundle, pendingExpirationRef.current, activeRequest.current?.asOf, activeRequest.current?.isScanCutoff);
  }, [selectionKey, evaluate, symbol, strategy]);

  useEffect(() => () => { ++runId.current; }, []);

  // [M2UX-07] (rev. 5) El símbolo es el activo evaluado; Estrategia propia no depende de una activación.
  const ownSym = symbol.trim().toUpperCase();
  const onEnabledChange = useCallback((next: ReadonlySet<CoreId>) => {
    setEnabledCores((previous) => CORE_IDS.every((id) => previous.has(id) === next.has(id)) ? previous : next);
  }, []);

  const side = strategy === 'COVERED_CALL' ? 'CALL' : 'PUT';
  const chainRows: ChainRowInput[] = useMemo(
    () => (evaluation?.bundle?.chain ?? []).filter((r) => r.optionType === side),
    [evaluation, side],
  );
  const expirations = useMemo(() => [...new Set(chainRows.map((r) => r.expiration))].sort(), [chainRows]);
  const chainView = useMemo(() => (evaluation?.bundle ? chainStateOf(evaluation.bundle) : null), [evaluation]);
  const strikesForExpiration = useMemo(
    () => chainRows.filter((r) => r.expiration === expiration).sort((a, b) => a.strike - b.strike),
    [chainRows, expiration],
  );

  const rawCandles = evaluation?.bundle?.candles?.bars ?? [];
  const filteredCandles = useMemo(() => {
    return filterCandlesByDate(rawCandles, startDate, endDate);
  }, [rawCandles, startDate, endDate]);

  const activeSymbol = symbol;

  // Carga bajo demanda de velas intradía (1H, 15M)
  useEffect(() => {
    if (chartTimeframe !== '1Hour' && chartTimeframe !== '15Min') return;
    if (!activeSymbol) return;
    const cacheKey = `${activeSymbol}_${chartTimeframe}`;
    if (intradayCache[cacheKey]) return;

    let cancelled = false;
    setLoadingIntraday(true);

    const refCandle = rawCandles.length > 0 ? rawCandles[rawCandles.length - 1] : null;
    const refDateMs = refCandle ? Date.parse(refCandle.timestamp) : Date.now();
    const daysBack = chartTimeframe === '15Min' ? 20 : 60;
    const startIso = new Date(refDateMs - daysBack * 86_400_000).toISOString();
    const endIso = new Date(refDateMs + 86_400_000).toISOString();

    api.getCandles(activeSymbol, chartTimeframe, { start: startIso, end: endIso, limit: 300 })
      .then((res) => {
        if (cancelled) return;
        if (res.success && Array.isArray(res.bars) && res.bars.length > 0) {
          setIntradayCache((prev) => ({ ...prev, [cacheKey]: res.bars }));
        }
      })
      .catch(() => {})
      .finally(() => {
        if (!cancelled) setLoadingIntraday(false);
      });

    return () => {
      cancelled = true;
    };
  }, [api, activeSymbol, chartTimeframe, intradayCache, rawCandles]);

  const activeCandles = useMemo(() => {
    if (chartTimeframe === '1Week') {
      return aggregateDailyToWeekly(filteredCandles);
    }
    if (chartTimeframe === '1Hour' || chartTimeframe === '15Min') {
      const cacheKey = `${activeSymbol}_${chartTimeframe}`;
      const cached = intradayCache[cacheKey];
      if (cached && cached.length > 0) {
        return filterCandlesByDate(cached, startDate, endDate);
      }
      return synthesizeIntradayFromDaily(filteredCandles, chartTimeframe);
    }
    return filteredCandles;
  }, [chartTimeframe, filteredCandles, intradayCache, activeSymbol, startDate, endDate]);

  // UI-1: paleta del tema activo para las etiquetas de la gráfica y el color de los marcadores (solo presentación).
  const chartColors = useChartPalette();
  const markersBuild = useMemo(() => {
    if (!evaluation?.bundle?.candles) return null;
    return buildMarkers(
      eventsFromCoreResults(evaluation.results.filter((r) => enabledCores.has(r.coreId))),
      activeCandles,
      chartTimeframe,
      () => {},
    );
  }, [evaluation, enabledCores, activeCandles, chartTimeframe, chartColors]);

  const { supportPrice, resistancePrice } = useMemo(() => {
    if (!evaluation?.results) return { supportPrice: null, resistancePrice: null };
    const tec = evaluation.results.find((r) => r.coreId === 'TECNICO');
    if (!tec) return { supportPrice: null, resistancePrice: null };
    const selEv = tec.evidence.find((e) => e.metric === 'TEC.selection');
    if (selEv && typeof selEv.observedValue === 'string') {
      try {
        const parsed = JSON.parse(selEv.observedValue);
        return {
          supportPrice: typeof parsed.support === 'number' ? parsed.support : null,
          resistancePrice: typeof parsed.resistance === 'number' ? parsed.resistance : null,
        };
      } catch {}
    }
    return { supportPrice: null, resistancePrice: null };
  }, [evaluation?.results]);

  const strikePrice = evaluation?.contract?.strike ?? null;

  const breakevenPrice = useMemo(() => {
    if (!evaluation?.contract) return null;
    const k = evaluation.contract.strike;
    const p = evaluation.contract.mid ?? evaluation.contract.bid ?? 0;
    if (strategy === 'CASH_SECURED_PUT') {
      return k - p;
    } else {
      const spot = evaluation.bundle?.spot?.price ?? k;
      return spot - p;
    }
  }, [evaluation?.contract, evaluation?.bundle?.spot?.price, strategy]);

  const monteCarloTargetPrice = useMemo(() => {
    if (!evaluation?.results) return null;
    const mc = evaluation.results.find((r) => r.coreId === 'MONTE_CARLO');
    if (!mc) return null;
    const p50Ev = mc.evidence.find((e) => e.metric === 'MC.price.p50');
    if (p50Ev && typeof p50Ev.observedValue === 'number') {
      return p50Ev.observedValue;
    }
    if (p50Ev && typeof p50Ev.observedValue === 'string') {
      const val = parseFloat(p50Ev.observedValue);
      return Number.isFinite(val) ? val : null;
    }
    return null;
  }, [evaluation?.results]);

  const monteCarloPercentiles = useMemo(() => {
    if (!evaluation?.results) return { p5: null, p50: null, p95: null };
    const mc = evaluation.results.find((r) => r.coreId === 'MONTE_CARLO');
    if (!mc) return { p5: null, p50: null, p95: null };

    const parseEv = (metric: string) => {
      const ev = mc.evidence.find((e) => e.metric === metric);
      if (!ev) return null;
      if (typeof ev.observedValue === 'number') return ev.observedValue;
      if (typeof ev.observedValue === 'string') {
        const val = parseFloat(ev.observedValue);
        return Number.isFinite(val) ? val : null;
      }
      return null;
    };

    return {
      p5: parseEv('MC.price.p5'),
      p50: parseEv('MC.price.p50'),
      p95: parseEv('MC.price.p95'),
    };
  }, [evaluation?.results]);

  const earningsDate = useMemo(() => {
    if (!evaluation?.results) return null;
    const nws = evaluation.results.find((r) => r.coreId === 'NOTICIAS');
    if (!nws) return null;
    const ev = nws.evidence.find((e) => e.metric === 'earnings.nextDate');
    if (
      ev &&
      typeof ev.observedValue === 'string' &&
      ev.observedValue !== 'NOT_APPLICABLE' &&
      ev.observedValue !== 'NA' &&
      ev.observedValue !== 'NO_DISPONIBLE' &&
      ev.observedValue !== 'null' &&
      ev.observedValue !== 'undefined' &&
      /^\d{4}-\d{2}-\d{2}$/.test(ev.observedValue)
    ) {
      return ev.observedValue;
    }
    return null;
  }, [evaluation?.results]);

  const monteCarloExpiration = evaluation?.contract?.expirationDate ?? null;

  const preview: OrderPreviewParams | null = useMemo(() => {
    const c = evaluation?.contract;
    if (!c || !evaluation?.bundle || Boolean(pendingExpiration)) return null;
    const contracts = accountInputs.assumptions.contractQuantity;
    return {
      strategyType: strategy,
      underlyingSymbol: symbol,
      optionSymbol: c.symbol || buildOccSymbol(symbol, c.expirationDate, c.optionType, c.strike),
      strikePriceUSD: c.strike,
      expirationDate: c.expirationDate,
      daysToExpiration: daysToExpiration(evaluation.asOf, c.expirationDate),
      limitPriceUSD: c.mid,
      contractsCount: contracts,
      estimatedCollateralUSD: strategy === 'CASH_SECURED_PUT' ? 100 * c.strike * contracts : 100 * (evaluation.bundle.spot?.price ?? c.strike) * contracts,
    };
  }, [evaluation, accountInputs.assumptions.contractQuantity, strategy, symbol, pendingExpiration]);

  const onSubmit = (e: React.FormEvent) => {
    e.preventDefault();
    void evaluate(symbol.trim().toUpperCase(), strategy, requestedContractRef.current, undefined, pendingExpirationRef.current);
  };

  return (
    <section className="min-w-0 space-y-5" aria-label="Analizar un activo" data-testid="mode2">
      <header className="flex min-w-0 flex-wrap items-end justify-between gap-3">
        <ModeIntro mode="Modo 2" title="Analizar un activo"
          text="Consulta los análisis disponibles de un activo, revisa los diagnósticos de los siete cores y comprende qué información respalda cada resultado."
          steps={['Selecciona un activo', 'Revisa los análisis', 'Consulta la evidencia']} />
        <a href="#m2-results" data-testid="mode2-skip-results"
          onClick={(e) => { e.preventDefault(); const el = document.getElementById('m2-results'); el?.scrollIntoView({ block: 'start' }); el?.focus({ preventScroll: true }); }}
          className="rounded border border-ss-border bg-ss-panel px-3 py-1.5 text-xs font-medium text-ss-text hover:border-ss-brand focus-visible:outline focus-visible:outline-2 focus-visible:outline-ss-brand">
          Ir a resultados <IconChevronDown aria-hidden className="ml-1 inline h-3 w-3" />
        </a>
      </header>

      <section aria-labelledby="m2-context" className="min-w-0 space-y-3 rounded-lg border border-ss-border bg-ss-panel p-4" data-testid="mode2-context">
      <h3 id="m2-context" className="flex items-center gap-2 text-sm font-semibold text-ss-text"><span aria-hidden className="flex h-5 w-5 shrink-0 items-center justify-center rounded-full bg-ss-brand text-[11px] font-bold text-ss-onBrand">1</span>Activo y contrato</h3>
      {accountInputs.renderControls(strategy, 'assumptions')}
      <OwnStrategyPanel open={ownOpen} onToggle={setOwnOpen}
        participates={enabledCores.has('ESTRATEGIA_PROPIA')} fromMode1={ownFromMode1} reader={accountInputs.portfolioReader}
        transferSymbol={initSym}>
        {accountInputs.renderOwnStatus({ strategy, symbol: ownSym })}
      </OwnStrategyPanel>
      <form onSubmit={onSubmit} className="flex min-w-0 flex-wrap items-end gap-3 text-xs">
        <label className="flex flex-col gap-1">
          <span className="text-ss-muted">Ticker</span>
          <input aria-label="Ticker" className="w-28 rounded border border-ss-border bg-ss-bg px-2 py-1 tabular-nums uppercase" value={symbol} onChange={(e) => { invalidate(); setSymbol(e.target.value.toUpperCase()); setRequestedContractSymbol(null); requestedContractRef.current = null; setPendingExpiration(null); pendingExpirationRef.current = null; }} />
        </label>
        <label className="flex flex-col gap-1">
          <span className="text-ss-muted">Estrategia</span>
          <select aria-label="Estrategia" className="rounded border border-ss-border bg-ss-bg px-2 py-1" value={strategy}
            onChange={(e) => { invalidate(); setStrategy(e.target.value as CoreStrategy); setContractSymbol(null); setRequestedContractSymbol(null); requestedContractRef.current = null; setPendingExpiration(null); pendingExpirationRef.current = null; setExpiration(null); }}>
            <option value="CASH_SECURED_PUT">Cash-Secured Put</option>
            <option value="COVERED_CALL">Covered Call</option>
          </select>
        </label>
        <Button type="submit" isLoading={loading}>Evaluar</Button>
        {initialOpportunity && (
          <span data-testid="screener-badge">
            <Badge variant="outline">
              Desde screener: {initialOpportunity.optionSymbol
                ? evaluation?.requestedContractNotice
                  ? `${initialOpportunity.optionSymbol} (sin coincidencia operable)`
                  : evaluation?.contract && evaluation.contract.symbol !== initialOpportunity.optionSymbol
                    ? `${initialOpportunity.optionSymbol} → evaluado ${evaluation.contract.symbol}`
                    : initialOpportunity.optionSymbol
                : 'sin contrato operable'}
            </Badge>
          </span>
        )}
      </form>

      {error && <p role="alert" className="rounded border border-ss-error/40 bg-ss-error/10 px-2 py-1.5 text-xs tabular-nums text-ss-error [overflow-wrap:anywhere]" data-testid="mode2-error">{error}</p>}
      {loading && <p role="status" className="text-xs tabular-nums text-ss-muted" data-testid="mode2-loading">Calculando los cores seleccionados…</p>}
      </section>

      {evaluation && (
        <>
          <p className="text-[11px] tabular-nums text-ss-subtle" data-testid="mode2-cutoff">
            {evaluation.isScanCutoff ? 'Corte del escaneo' : 'Corte de evaluación'}: {evaluation.asOf}
          </p>
          {evaluation.bundle === null && <p>Esta fila conserva los resultados del escaneo. Pulsa Evaluar para cargar el mercado actual.</p>}
          {evaluation.bundle && evaluation.bundle.errors.length > 0 && (
            <ul className="rounded border border-ss-warning/40 bg-ss-warning/10 px-3 py-2 text-xs text-ss-warning" data-testid="data-warnings">
              {evaluation.bundle.errors.map((m) => <li key={m}>{m}</li>)}
            </ul>
          )}

          {evaluation.bundle && <div className="rounded-lg border border-ss-border bg-ss-panel p-3 text-xs space-y-2" data-testid="chain-selector">
            <h3 className="font-semibold text-ss-text">Contrato · Cadena de opciones ({side === 'PUT' ? 'puts' : 'calls'})</h3>
            {expirations.length === 0 ? (
              <p className="text-ss-muted">
                {chainView && chainView.state !== 'UNAVAILABLE'
                  ? 'La cadena recibida no contiene contratos con IV y Delta publicados para esta estrategia: no se simulan contratos.'
                  : 'Cadena no disponible: no se simulan contratos.'}
              </p>
            ) : (
              <div className="flex flex-wrap gap-3">
                <label className="flex min-w-0 max-w-full flex-col gap-1">
                  <span className="text-ss-muted">Vencimiento</span>
                  <select aria-label="Vencimiento" className="rounded border border-ss-border bg-ss-bg px-2 py-1 tabular-nums" value={expiration ?? ''}
                    onChange={(e) => {
                      const val = e.target.value || null;
                      setExpiration(val);
                      setContractSymbol(null);
                      setRequestedContractSymbol(null);
                      requestedContractRef.current = null;
                      setPendingExpiration(val);
                      pendingExpirationRef.current = val;
                      setPreviewOpen(false);
                      const prior = evaluationRef.current;
                      if (prior) {
                        const nextEvaluation: Evaluation = {
                          ...prior,
                          contract: null,
                          requestedContractNotice: val ? `Elija un strike del vencimiento ${val} para evaluar contratos.` : null,
                          results: [],
                          computeMs: 0,
                        };
                        evaluationRef.current = nextEvaluation;
                        setEvaluation(nextEvaluation);
                        void evaluate(symbol, strategy, null, activeRequest.current?.bundle, val, activeRequest.current?.asOf, activeRequest.current?.isScanCutoff);
                      }
                    }}>
                    <option value="" disabled>Elegir…</option>
                    {expirations.map((x) => {
                      const dte = daysToExpiration(evaluation.asOf, x);
                      return <option key={x} value={x}>{x} ({dte} DTE{dte >= DTE_MIN && dte <= DTE_MAX ? ' · en banda' : ''})</option>;
                    })}
                  </select>
                </label>
                <label className="flex min-w-0 max-w-full flex-col gap-1">
                  <span className="text-ss-muted">Strike (en banda = Delta {DELTA_MIN.toFixed(2)}–{DELTA_MAX.toFixed(2)})</span>
                  <select aria-label="Strike" className="rounded border border-ss-border bg-ss-bg px-2 py-1 tabular-nums" value={contractSymbol ?? ''}
                    onChange={(e) => {
                      const chosen = e.target.value;
                      setPendingExpiration(null);
                      pendingExpirationRef.current = null;
                      setContractSymbol(chosen);
                      setRequestedContractSymbol(chosen);
                      requestedContractRef.current = chosen;
                      setPreviewOpen(false);
                      const prior = evaluationRef.current;
                      if (prior) {
                        const nextEvaluation: Evaluation = {
                          ...prior,
                          contract: null,
                          requestedContractNotice: null,
                          results: [],
                          computeMs: 0,
                        };
                        evaluationRef.current = nextEvaluation;
                        setEvaluation(nextEvaluation);
                      }
                      void evaluate(symbol, strategy, chosen, activeRequest.current?.bundle, null, activeRequest.current?.asOf, activeRequest.current?.isScanCutoff);
                    }}>
                    <option value="" disabled>Elegir…</option>
                    {strikesForExpiration.map((r) => {
                      const inBand = Math.abs(r.delta) >= DELTA_MIN && Math.abs(r.delta) <= DELTA_MAX;
                      return <option key={r.symbol} value={r.symbol}>${r.strike.toFixed(2)} · Δ {r.delta.toFixed(2)} · prima ${r.mid.toFixed(2)}{inBand ? ' · en banda' : ''}</option>;
                    })}
                  </select>
                </label>
              </div>
            )}
            {chainView && (
              <p className={chainView.state === 'COMPLETE' ? 'text-ss-muted' : 'text-ss-warning'} data-testid="chain-coverage">
                Cobertura de la cadena: {chainView.label} ({chainView.detail}).
                {chainView.provisional ? ` ${evaluation.contract ? 'El contrato evaluado es provisional' : 'La ausencia de contrato elegible no es concluyente'}: la búsqueda no fue exhaustiva.` : ''}
              </p>
            )}
            {evaluation.contract ? (
              <p className="tabular-nums text-ss-muted" data-testid="mode2-evaluated-contract">
                Contrato evaluado: {evaluation.contract.symbol} · IV {(evaluation.contract.iv * 100).toFixed(1)}% · fuente {evaluation.contract.source}
              </p>
            ) : evaluation.requestedContractNotice ? (
              <p className="text-ss-warning tabular-nums text-xs" data-testid="mode2-contract-notice">
                {evaluation.requestedContractNotice}
              </p>
            ) : (
              <p className="text-ss-warning" data-testid="mode2-no-contract">
                Sin contrato seleccionado: Monte Carlo y estrategia no pueden evaluarse.
              </p>
            )}
          </div>}

          {evaluation.bundle && <div className="rounded-lg border border-ss-border bg-ss-panel p-3 space-y-3" data-testid="mode2-chart-block">
            <h3 className="flex items-center gap-2 text-sm font-semibold text-ss-text"><span aria-hidden className="flex h-5 w-5 shrink-0 items-center justify-center rounded-full bg-ss-brand text-[11px] font-bold text-ss-onBrand">2</span>Gráfica del activo</h3>
            {/* Barra de Controles de Gráfica: Temporalidad, Rango de Fechas y Capas */}
            <div className="flex flex-wrap items-center justify-between gap-3 border-b border-ss-border pb-2 text-xs">
              {/* Temporalidad y Presets de Rango */}
              <div className="flex flex-wrap items-center gap-2">
                {/* Desplegable de Temporalidad (1S, 1D, 1H, 15M) */}
                <div className="relative" ref={timeframeMenuRef}>
                  <button
                    type="button"
                    data-testid="timeframe-dropdown"
                    aria-label="Temporalidad"
                    onClick={() => setTimeframeMenuOpen((v) => !v)}
                    aria-expanded={timeframeMenuOpen}
                    className="flex items-center gap-1.5 px-2 py-0.5 rounded border border-ss-border bg-ss-bg text-ss-text hover:border-ss-brand tabular-nums text-xs transition-colors"
                  >
                    <span className="text-ss-subtle text-[11px]">TF:</span>
                    <span className="font-semibold text-ss-brand">
                      {chartTimeframe === '1Week' && '1S'}
                      {chartTimeframe === '1Day' && '1D'}
                      {chartTimeframe === '1Hour' && '1H'}
                      {chartTimeframe === '15Min' && '15M'}
                    </span>
                    <IconChevronDown className={`h-3 w-3 opacity-70 transition-transform ${timeframeMenuOpen ? 'rotate-180' : ''}`} />
                    {loadingIntraday && <span className="inline-block w-1.5 h-1.5 rounded-full border border-ss-brand border-t-transparent animate-spin ml-0.5" />}
                  </button>

                  {timeframeMenuOpen && (
                    <div
                      role="menu"
                      data-testid="timeframe-dropdown-menu"
                      className="absolute left-0 top-full mt-1.5 w-44 rounded-md border border-ss-border bg-ss-panel p-1.5 shadow-2xl z-40 text-xs space-y-1 backdrop-blur-lg"
                    >
                      <div className="px-2 py-1 text-[10px] tabular-nums text-ss-subtle uppercase tracking-wider border-b border-ss-border/50">
                        Temporalidad
                      </div>
                      {[
                        { id: '1Week' as const, label: '1S', desc: 'Semanal' },
                        { id: '1Day' as const, label: '1D', desc: 'Diario' },
                        { id: '1Hour' as const, label: '1H', desc: '1 Hora' },
                        { id: '15Min' as const, label: '15M', desc: '15 Minutos' },
                      ].map((item) => (
                        <button
                          key={item.id}
                          type="button"
                          data-testid={`timeframe-option-${item.id}`}
                          onClick={() => {
                            setChartTimeframe(item.id);
                            setTimeframeMenuOpen(false);
                          }}
                          className={`w-full flex items-center justify-between px-2 py-1 rounded text-left tabular-nums transition-colors ${
                            chartTimeframe === item.id
                              ? 'bg-ss-brand/20 text-ss-brand font-semibold'
                              : 'text-ss-muted hover:bg-ss-bg hover:text-ss-text'
                          }`}
                        >
                          <span className="font-bold">{item.label}</span>
                          <span className="text-[11px] opacity-80">{item.desc}</span>
                        </button>
                      ))}
                    </div>
                  )}
                </div>

                <span className="text-ss-subtle tabular-nums">|</span>

                {/* Presets de Rango */}
                <div className="flex items-center gap-1">
                  {(['1M', '3M', '6M', '1A', 'ALL'] as const).map((preset) => (
                    <button
                      key={preset}
                      type="button"
                      onClick={() => handleSelectPreset(preset)}
                      className={`px-2 py-0.5 rounded tabular-nums transition-colors ${
                        datePreset === preset
                          ? 'bg-ss-panel border border-ss-brand text-ss-brand font-semibold'
                          : 'border border-ss-border bg-ss-bg text-ss-muted hover:text-ss-text'
                      }`}
                    >
                      {preset === 'ALL' ? 'Todo' : preset}
                    </button>
                  ))}
                </div>

                {/* Inputs Personalizados Desde / Hasta */}
                <div className="flex flex-wrap items-center gap-1.5 ml-1">
                  <span className="text-ss-muted text-[11px]">Desde</span>
                  <input
                    type="date"
                    aria-label="Fecha Desde"
                    value={startDate}
                    onChange={(e) => {
                      setStartDate(e.target.value);
                      setDatePreset('CUSTOM');
                    }}
                    className="rounded border border-ss-border bg-ss-bg px-1.5 py-0.5 tabular-nums text-[11px] text-ss-text"
                  />
                  <span className="text-ss-muted text-[11px]">Hasta</span>
                  <input
                    type="date"
                    aria-label="Fecha Hasta"
                    value={endDate}
                    onChange={(e) => {
                      setEndDate(e.target.value);
                      setDatePreset('CUSTOM');
                    }}
                    className="rounded border border-ss-border bg-ss-bg px-1.5 py-0.5 tabular-nums text-[11px] text-ss-text"
                  />
                </div>
              </div>

              {/* Píldoras de Capas de Indicadores */}
              <div className="flex flex-wrap items-center gap-1.5">
                <span className="text-ss-subtle text-[11px] tabular-nums mr-1">Capas:</span>

                {/* Spot / Último Precio */}
                <button
                  type="button"
                  onClick={() => toggleLayer('spot')}
                  title="Alternar Línea de Último Precio Spot"
                  className={`px-2 py-0.5 rounded text-[11px] tabular-nums border transition-all ${
                    visibleLayers.spot
                      ? 'border-ss-brand bg-ss-selected text-ss-text font-semibold'
                      : 'border-ss-border bg-ss-bg text-ss-muted hover:text-ss-text'
                  }`}
                >
                  Spot
                </button>

                {/* S/R (C03) */}
                <button
                  type="button"
                  disabled={!enabledCores.has('TECNICO')}
                  onClick={() => toggleLayer('supportResistance')}
                  title={enabledCores.has('TECNICO') ? 'Alternar Soportes y Resistencias (C03)' : 'C03 Técnico no seleccionado'}
                  className={`px-2 py-0.5 rounded text-[11px] tabular-nums border transition-all ${
                    !enabledCores.has('TECNICO')
                      ? 'opacity-40 border-ss-border bg-ss-bg text-ss-muted cursor-not-allowed'
                      : visibleLayers.supportResistance
                      ? 'border-ss-brand bg-ss-selected text-ss-text font-semibold'
                      : 'border-ss-border bg-ss-bg text-ss-muted hover:text-ss-text'
                  }`}
                >
                  S/R
                </button>

                {/* Menú Desplegable de EMAs (C04) */}
                <div className="relative" ref={emaMenuRef}>
                  <button
                    type="button"
                    data-testid="ema-dropdown"
                    aria-label="EMAs"
                    disabled={!enabledCores.has('INDICADORES')}
                    onClick={() => setEmaMenuOpen((v) => !v)}
                    aria-expanded={emaMenuOpen}
                    title={enabledCores.has('INDICADORES') ? 'Configurar Medias Móviles Exponenciales 20, 50, 200 (C04)' : 'C04 Indicadores no seleccionado'}
                    className={`px-2 py-0.5 rounded text-[11px] tabular-nums border transition-all flex items-center gap-1 ${
                      !enabledCores.has('INDICADORES')
                        ? 'opacity-40 border-ss-border bg-ss-bg text-ss-muted cursor-not-allowed'
                        : (emaOptions.ema20 || emaOptions.ema50 || emaOptions.ema200)
                        ? 'border-ss-brand bg-ss-selected text-ss-text font-semibold'
                        : 'border-ss-border bg-ss-bg text-ss-muted hover:text-ss-text'
                    }`}
                  >
                    <span>
                      EMAs
                      {(emaOptions.ema20 || emaOptions.ema50 || emaOptions.ema200)
                        ? ` (${[emaOptions.ema20 ? '20' : null, emaOptions.ema50 ? '50' : null, emaOptions.ema200 ? '200' : null].filter(Boolean).join(',')})`
                        : ' (0)'}
                    </span>
                    <IconChevronDown className={`h-3 w-3 opacity-70 transition-transform ${emaMenuOpen ? 'rotate-180' : ''}`} />
                  </button>

                  {emaMenuOpen && (
                    <div
                      role="menu"
                      data-testid="ema-dropdown-menu"
                      className="absolute left-0 top-full mt-1.5 w-60 rounded-md border border-ss-border bg-ss-panel p-2.5 shadow-2xl z-40 text-xs space-y-2 backdrop-blur-lg"
                    >
                      <div className="flex items-center justify-between border-b border-ss-border/50 pb-1.5">
                        <span className="text-[11px] font-semibold text-ss-text tabular-nums">EMAs (C04)</span>
                        <div className="flex items-center gap-1 text-[10px] tabular-nums">
                          <button
                            type="button"
                            onClick={() => setEmaOptions({ ema20: true, ema50: true, ema200: true })}
                            className="text-ss-brand hover:underline"
                          >
                            Todas
                          </button>
                          <span className="text-ss-subtle">|</span>
                          <button
                            type="button"
                            onClick={() => setEmaOptions({ ema20: false, ema50: false, ema200: false })}
                            className="text-ss-muted hover:underline"
                          >
                            Ninguna
                          </button>
                        </div>
                      </div>

                      <div className="space-y-1.5">
                        <label className="flex items-center justify-between cursor-pointer hover:bg-ss-bg/50 px-1.5 py-1 rounded">
                          <span className="flex items-center gap-2">
                            <input
                              type="checkbox"
                              data-testid="ema-20-checkbox"
                              checked={emaOptions.ema20}
                              onChange={(e) => setEmaOptions((prev) => ({ ...prev, ema20: e.target.checked }))}
                              className="rounded"
                            />
                            <span className="text-[11px] tabular-nums" style={{ color: chartColors.ema20 }}>EMA 20</span>
                          </span>
                          <span className="text-[9px] text-ss-muted tabular-nums">Corto plazo</span>
                        </label>

                        <label className="flex items-center justify-between cursor-pointer hover:bg-ss-bg/50 px-1.5 py-1 rounded">
                          <span className="flex items-center gap-2">
                            <input
                              type="checkbox"
                              data-testid="ema-50-checkbox"
                              checked={emaOptions.ema50}
                              onChange={(e) => setEmaOptions((prev) => ({ ...prev, ema50: e.target.checked }))}
                              className="rounded"
                            />
                            <span className="text-[11px] tabular-nums" style={{ color: chartColors.ema50 }}>EMA 50</span>
                          </span>
                          <span className="text-[9px] text-ss-muted tabular-nums">Medio plazo</span>
                        </label>

                        <label className="flex items-center justify-between cursor-pointer hover:bg-ss-bg/50 px-1.5 py-1 rounded">
                          <span className="flex items-center gap-2">
                            <input
                              type="checkbox"
                              data-testid="ema-200-checkbox"
                              checked={emaOptions.ema200}
                              onChange={(e) => setEmaOptions((prev) => ({ ...prev, ema200: e.target.checked }))}
                              className="rounded"
                            />
                            <span className="text-[11px] tabular-nums" style={{ color: chartColors.ema200 }}>EMA 200</span>
                          </span>
                          <span className="text-[9px] text-ss-muted tabular-nums">Institucional</span>
                        </label>
                      </div>
                    </div>
                  )}
                </div>

                {/* Bollinger (C04) */}
                <button
                  type="button"
                  disabled={!enabledCores.has('INDICADORES')}
                  onClick={() => toggleLayer('bollinger')}
                  title={enabledCores.has('INDICADORES') ? 'Alternar Bandas de Bollinger (C04)' : 'C04 Indicadores no seleccionado'}
                  className={`px-2 py-0.5 rounded text-[11px] tabular-nums border transition-all ${
                    !enabledCores.has('INDICADORES')
                      ? 'opacity-40 border-ss-border bg-ss-bg text-ss-muted cursor-not-allowed'
                      : visibleLayers.bollinger
                      ? 'border-ss-brand bg-ss-selected text-ss-text font-semibold'
                      : 'border-ss-border bg-ss-bg text-ss-muted hover:text-ss-text'
                  }`}
                >
                  BB
                </button>

                {/* Strike / BE */}
                <button
                  type="button"
                  onClick={() => toggleLayer('strikeBreakeven')}
                  title="Alternar Líneas de Strike y Breakeven del Contrato"
                  className={`px-2 py-0.5 rounded text-[11px] tabular-nums border transition-all ${
                    visibleLayers.strikeBreakeven
                      ? 'border-ss-brand bg-ss-selected text-ss-text font-semibold'
                      : 'border-ss-border bg-ss-bg text-ss-muted hover:text-ss-text'
                  }`}
                >
                  Strike/BE
                </button>

                {/* Menú de Proyección Agrupado */}
                <div className="relative" ref={projectionMenuRef}>
                  <button
                    type="button"
                    aria-label="MC Futuro"
                    disabled={!enabledCores.has('MONTE_CARLO')}
                    onClick={() => setProjectionMenuOpen((v) => !v)}
                    aria-expanded={projectionMenuOpen}
                    title={enabledCores.has('MONTE_CARLO') ? 'Configurar proyecciones a futuro (Monte Carlo, P&L, Catalizadores)' : 'C07 Monte Carlo no seleccionado'}
                    className={`px-2 py-0.5 rounded text-[11px] tabular-nums border transition-all flex items-center gap-1 ${
                      !enabledCores.has('MONTE_CARLO')
                        ? 'opacity-40 border-ss-border bg-ss-bg text-ss-muted cursor-not-allowed'
                        : (projectionOptions.cone || projectionOptions.bellCurve || projectionOptions.threeLevels || projectionOptions.median || projectionOptions.spaghetti)
                        ? 'border-ss-brand bg-ss-selected text-ss-text font-semibold'
                        : 'border-ss-border bg-ss-bg text-ss-muted hover:text-ss-text'
                    }`}
                  >
                    <span>Proyección (MC)</span>
                    <IconChevronDown className={`h-3 w-3 opacity-70 transition-transform ${projectionMenuOpen ? 'rotate-180' : ''}`} />
                  </button>

                  {projectionMenuOpen && (
                    <div
                      role="menu"
                      data-testid="projection-dropdown-menu"
                      className="absolute right-0 top-full mt-1.5 w-72 rounded-md border border-ss-border bg-ss-panel p-3 shadow-2xl z-40 text-xs space-y-3 backdrop-blur-lg"
                    >
                      {/* Sección 1: Monte Carlo (C07) */}
                      <div>
                        <div className="flex items-center justify-between pb-1 border-b border-ss-border/60">
                          <span className="font-semibold text-ss-text tabular-nums text-[11px]">Monte Carlo (C07)</span>
                          {!enabledCores.has('MONTE_CARLO') && (
                            <span className="text-[10px] text-ss-warning tabular-nums">No activo</span>
                          )}
                        </div>
                        {!enabledCores.has('MONTE_CARLO') ? (
                          <p className="text-[10px] text-ss-muted mt-1 tabular-nums">
                            Activa C07 Monte Carlo en el selector de cores para ver proyecciones estocásticas.
                          </p>
                        ) : (
                          <div className="mt-1.5 space-y-1">
                            {[
                              { key: 'cone', label: 'Cono de Probabilidad (P5–P95)', hint: 'Envolvente' },
                              { key: 'bellCurve', label: 'Campana de Gauss (Exp)', hint: 'Distribución' },
                              { key: 'threeLevels', label: 'Tres Percentiles (P5, P50, P95)', hint: 'Niveles' },
                              { key: 'median', label: 'Solo Mediana (P50)', hint: 'Línea fija' },
                              { key: 'spaghetti', label: 'Trayectorias (Spaghetti Plot)', hint: '5 caminos' },
                            ].map((opt) => (
                              <label
                                key={opt.key}
                                className={`flex items-center justify-between px-2 py-1 rounded cursor-pointer transition-colors ${
                                  projectionOptions[opt.key as keyof typeof projectionOptions]
                                    ? 'bg-ss-selected text-ss-text font-medium'
                                    : 'hover:bg-ss-bg text-ss-text/80'
                                }`}
                              >
                                <span className="flex items-center gap-2">
                                  <input
                                    type="checkbox"
                                    data-testid={`mc-option-${opt.key}`}
                                    checked={Boolean(projectionOptions[opt.key as keyof typeof projectionOptions])}
                                    onChange={(e) =>
                                      setProjectionOptions((prev) => ({
                                        ...prev,
                                        [opt.key]: e.target.checked,
                                      }))
                                    }
                                    className="rounded"
                                  />
                                  <span className="text-[11px]">{opt.label}</span>
                                </span>
                                <span className="text-[9px] text-ss-muted tabular-nums">{opt.hint}</span>
                              </label>
                            ))}
                          </div>
                        )}
                      </div>

                      {/* Sección 2: Estrategia y P&L */}
                      <div>
                        <div className="flex items-center justify-between pb-1 border-b border-ss-border/60">
                          <span className="font-semibold text-ss-text tabular-nums text-[11px]">Estrategia y P&L</span>
                          {!evaluation?.contract && (
                            <span className="text-[10px] text-ss-muted tabular-nums">Sin contrato</span>
                          )}
                        </div>
                        <label
                          className={`flex items-center justify-between px-2 py-1.5 mt-1 rounded transition-colors ${
                            !evaluation?.contract
                              ? 'opacity-40 cursor-not-allowed text-ss-muted'
                              : 'cursor-pointer hover:bg-ss-bg text-ss-text/90'
                          }`}
                        >
                          <span className="flex items-center gap-2">
                            <input
                              type="checkbox"
                              disabled={!evaluation?.contract}
                              checked={projectionOptions.pnlZones}
                              onChange={(e) => setProjectionOptions((prev) => ({ ...prev, pnlZones: e.target.checked }))}
                              className="rounded"
                            />
                            <span className="text-[11px]">Zonas de Ganancia / Riesgo</span>
                          </span>
                          <span className="text-[9px] text-ss-muted tabular-nums">Strike & BE</span>
                        </label>
                      </div>

                      {/* Sección 3: Catalizadores y Eventos (C06) */}
                      <div>
                        <div className="flex items-center justify-between pb-1 border-b border-ss-border/60">
                          <span className="font-semibold text-ss-text tabular-nums text-[11px]">Catalizadores (C06)</span>
                          {!enabledCores.has('NOTICIAS') && (
                            <span className="text-[10px] text-ss-muted tabular-nums">C06 inactivo</span>
                          )}
                        </div>
                        <label
                          className={`flex items-center justify-between px-2 py-1.5 mt-1 rounded transition-colors ${
                            !enabledCores.has('NOTICIAS') || !earningsDate
                              ? 'opacity-40 cursor-not-allowed text-ss-muted'
                              : 'cursor-pointer hover:bg-ss-bg text-ss-text/90'
                          }`}
                        >
                          <span className="flex items-center gap-2">
                            <input
                              type="checkbox"
                              disabled={!enabledCores.has('NOTICIAS') || !earningsDate}
                              checked={projectionOptions.earningsCatalyst}
                              onChange={(e) => setProjectionOptions((prev) => ({ ...prev, earningsCatalyst: e.target.checked }))}
                              className="rounded"
                            />
                            <span className="text-[11px]">Aviso de Earnings</span>
                          </span>
                          <span className="text-[9px] text-ss-muted tabular-nums">{earningsDate || 'N/A'}</span>
                        </label>
                      </div>
                    </div>
                  )}
                </div>
              </div>
            </div>

            <LightweightCandleChart
              candles={activeCandles}
              timeframe={chartTimeframe}
              source={evaluation.bundle.candles?.source}
              asOf={evaluation.bundle.candles?.asOf}
              markers={markersBuild?.markers ?? []}
              footnote={markersBuild && (markersBuild.clippedBeforeRange > 0 || markersBuild.unplotted > 0)
                ? `Eventos fuera de rango: ${markersBuild.clippedBeforeRange} anteriores al historial, ${markersBuild.unplotted} sin vela.`
                : undefined}
              spotPrice={evaluation.bundle.spot?.price ?? null}
              supportPrice={supportPrice}
              resistancePrice={resistancePrice}
              strikePrice={strikePrice}
              breakevenPrice={breakevenPrice}
              monteCarloTargetPrice={monteCarloPercentiles.p50 ?? monteCarloTargetPrice}
              monteCarloP5Price={monteCarloPercentiles.p5}
              monteCarloP95Price={monteCarloPercentiles.p95}
              monteCarloExpiration={monteCarloExpiration}
              earningsDate={earningsDate}
              layers={{
                spot: visibleLayers.spot,
                supportResistance: enabledCores.has('TECNICO') && visibleLayers.supportResistance,
                emas: enabledCores.has('INDICADORES') && (emaOptions.ema20 || emaOptions.ema50 || emaOptions.ema200),
                emaOptions: {
                  ema20: enabledCores.has('INDICADORES') && emaOptions.ema20,
                  ema50: enabledCores.has('INDICADORES') && emaOptions.ema50,
                  ema200: enabledCores.has('INDICADORES') && emaOptions.ema200,
                },
                bollinger: enabledCores.has('INDICADORES') && visibleLayers.bollinger,
                strikeBreakeven: visibleLayers.strikeBreakeven,
                monteCarlo: enabledCores.has('MONTE_CARLO') && (projectionOptions.cone || projectionOptions.bellCurve || projectionOptions.threeLevels || projectionOptions.median || projectionOptions.spaghetti),
              }}
              projections={{
                cone: enabledCores.has('MONTE_CARLO') && projectionOptions.cone,
                bellCurve: enabledCores.has('MONTE_CARLO') && projectionOptions.bellCurve,
                threeLevels: enabledCores.has('MONTE_CARLO') && projectionOptions.threeLevels,
                median: enabledCores.has('MONTE_CARLO') && projectionOptions.median,
                spaghetti: enabledCores.has('MONTE_CARLO') && projectionOptions.spaghetti,
                pnlZones: projectionOptions.pnlZones && Boolean(evaluation?.contract),
                earningsCatalyst: enabledCores.has('NOTICIAS') && projectionOptions.earningsCatalyst,
              }}
            />
            <p className="mt-1 text-[11px] text-ss-subtle">
              {evaluation.bundle.candles ? '' : 'Velas: no disponibles. '}
              {evaluation.bundle.spot
                ? `Spot $${evaluation.bundle.spot.price.toFixed(2)} · fuente ${evaluation.bundle.spot.source} (${evaluation.bundle.spot.feed}, ${evaluation.bundle.spot.priceBasis === 'LAST_TRADE' ? 'última operación' : evaluation.bundle.spot.priceBasis === 'DAILY_CLOSE' ? 'cierre diario' : 'punto medio de la cotización'}) · observado ${evaluation.bundle.spot.observedAt}`
                : 'Spot: no disponible.'}
              {' '}Sin marcadores de catalizadores en esta gráfica; las fechas de earnings, si el backend las entrega, se explican en la ficha de Noticias y earnings.
            </p>
          </div>}

        </>
      )}

      <section aria-labelledby="m2-results-title" id="m2-results" tabIndex={-1} className="min-w-0 scroll-mt-4 space-y-3 focus:outline-none" data-testid="mode2-results">
      <h3 id="m2-results-title" className="flex items-center gap-2 text-sm font-semibold text-ss-text"><span aria-hidden className="flex h-5 w-5 shrink-0 items-center justify-center rounded-full bg-ss-brand text-[11px] font-bold text-ss-onBrand">3</span>Resultados de la evaluación</h3>
      <div className="grid min-w-0 gap-4 lg:grid-cols-[minmax(0,1fr)_22rem]">
        <div className="min-w-0 space-y-4">
          {evaluation && (
            <>
              <DiagnosticsPanel
                results={evaluation.results}
                disabled={disabledCores}
                loading={loading}
                error={error}
                summary={summary}
                conversationContext={{
                  symbol,
                  strategy,
                  underlyingPrice: evaluation.bundle?.spot?.price,
                  contract: evaluation.contract ? {
                    strike: evaluation.contract.strike,
                    expiration: evaluation.contract.expirationDate,
                    type: evaluation.contract.optionType,
                  } : undefined,
                  activeCoreIds: Array.from(enabledCores).filter((id): id is AnalyticalCoreId => id !== 'IA'),
                  coreWeights,
                  confluenceScore: summary?.confluencePct !== null && summary?.confluencePct !== undefined ? summary.confluencePct / 100 : undefined,
                }}
              />
              <AiExplainerDrawer symbol={symbol} strategy={strategy} results={evaluation.results} summary={summary} />
            </>
          )}
          {!evaluation && <DiagnosticsPanel results={null} disabled={disabledCores} loading={loading} error={error} summary={null} />}
          {!evaluation && !loading && (
            <div className="rounded-lg border border-dashed border-ss-border p-6 text-center text-xs text-ss-muted" data-testid="mode2-idle">
              Selecciona los cores que participarán y presiona «Evaluar» para analizar {symbol}.
            </div>
          )}
        </div>
        <div className="min-w-0 space-y-4">
          {evaluation && !sameThresholdConfig(evaluation.coreConfig, thresholds.config) && (
            <p role="status" className="rounded border border-ss-warning/40 bg-ss-warning/10 p-2 text-xs text-ss-warning" data-testid="thresholds-changed">
              {evaluation.computeMs === null
                ? 'La configuración de umbrales actual es distinta de la del escaneo. Vuelve a evaluar para aplicarla.'
                : 'La configuración de umbrales actual es distinta de la usada en este resultado. Vuelve a evaluar para aplicarla.'}
            </p>
          )}
          <ConfluenceToggles
            results={evaluation?.results ?? EMPTY_RESULTS}
            expected={{ symbol, strategy, ...(evaluation ? { asOf: evaluation.asOf } : {}) }}
            onSummaryChange={setSummary}
            thresholds={thresholds}
            onEnabledChange={onEnabledChange}
            onWeightsChange={setCoreWeights}
            initialEnabled={startEnabled}
            lockedIds={NONE_LOCKED}
            initialWeights={coreWeights}
          />
          {evaluation && (
            <>
              <details className="rounded-lg border border-ss-border bg-ss-panel p-3 text-xs" data-testid="assumptions">
                <summary className="cursor-pointer font-semibold text-ss-text">Supuestos del modelo (educativos)</summary>
                <p className="mt-2 text-ss-subtle">No son políticas financieras aprobadas. La PoP de Monte Carlo es condicional a estos supuestos y a la IV de la cadena.</p>
                <div className="mt-2 flex flex-wrap gap-3">
                  <label className="flex flex-col gap-1">
                    <span className="text-ss-muted">Deriva anual (μ)</span>
                    <input aria-label="Deriva anual" type="number" step="0.01" className="w-24 rounded border border-ss-border bg-ss-bg px-2 py-1 tabular-nums" value={assumptions.annualDrift}
                      onChange={(e) => setAssumptions({ ...assumptions, annualDrift: Number(e.target.value) })} />
                  </label>
                  <label className="flex flex-col gap-1">
                    <span className="text-ss-muted">PoP mínima</span>
                    <input aria-label="PoP mínima" type="number" step="0.05" min={0} max={1} className="w-24 rounded border border-ss-border bg-ss-bg px-2 py-1 tabular-nums" value={assumptions.minPoP}
                      onChange={(e) => setAssumptions({ ...assumptions, minPoP: Number(e.target.value) })} />
                  </label>
                </div>
                <Button size="sm" variant="secondary" className="mt-2" onClick={() => void evaluate(symbol, strategy, requestedContractRef.current, undefined, pendingExpirationRef.current)}>Re-evaluar</Button>
              </details>
              {evaluation.results.length > 0 && evaluation.computeMs !== null && (
                <p className="text-[11px] tabular-nums text-ss-subtle" data-testid="compute-time">Cómputo de cores seleccionados: {evaluation.computeMs.toFixed(0)} ms</p>
              )}
              <Button variant="outline" disabled={!preview || Boolean(pendingExpiration)} onClick={() => setPreviewOpen(true)}>Previsualizar orden (solo lectura)</Button>
            </>
          )}
        </div>
      </div>
      </section>

      {preview && (
        <OrderPreviewModal isOpen={previewOpen} onClose={() => setPreviewOpen(false)} params={preview} freeBuyingPowerUSD={freeBuyingPowerUSD}
          {...(onContinueToOrder ? { onContinue: (p: OrderPreviewParams) => { setPreviewOpen(false); onContinueToOrder(p); } } : {})} />
      )}
    </section>
  );
};
