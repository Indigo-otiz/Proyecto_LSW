import React, { useState } from 'react';
import type { CoreResultDTO } from '@sixseven/contracts';
import { isIaAppliedConfigMatching } from '../confluence/confluenceAdapter';
import { ContainedText } from '../../components/ContainedText';
import { IconChevronDown } from '../../components/icons';
import { IaConversationPanel } from './IaConversationPanel';
import { newsDetailText, newsNotListed, newsReferences, NEWS_LISTED_METRIC, type CoreDiagnosisConversationContext } from './CoreDiagnosisCard';

/** Hasta este número de noticias se listan todas; por encima, la lista completa queda tras un control discreto (nada se descarta). */
export const NEWS_VISIBLE_LIMIT = 8;
const NEWS_COLLAPSED_COUNT = 5;

/** Dominio legible de un enlace; la URL completa sigue en el href y en el detalle de la noticia. */
function domainOf(url: string | null): string | null {
  if (!url) return null;
  try { return new URL(url).hostname.replace(/^www\./, ''); } catch { return null; }
}

/**
 * «Noticias recientes»: las mismas noticias que el core NOTICIAS declara en su evidencia (`news.link.*`), en el mismo orden y
 * sin resumir ni reescribir. Es solo una presentación propia, integrada en la página, que saca la lista del desplegable
 * «Datos y evidencia». Sin noticias declaradas no se muestra nada (no hay una sección vacía ni duplicada).
 */
export const RecentNewsSection: React.FC<{ result: CoreResultDTO | undefined }> = ({ result }) => {
  const [expanded, setExpanded] = useState(false);
  if (!result) return null;
  const news = newsReferences(result);
  if (news.length === 0) return null;
  const notListed = newsNotListed(result);
  const summary = result.evidence.find((e) => e.metric === NEWS_LISTED_METRIC);
  const collapsible = news.length > NEWS_VISIBLE_LIMIT;
  const shown = collapsible && !expanded ? news.slice(0, NEWS_COLLAPSED_COUNT) : news;
  return (
    <section aria-labelledby="m2-news-title" id="m2-news" className="min-w-0 space-y-3 rounded-lg border border-ss-border bg-ss-panel p-4 text-xs" data-testid="news-section">
      <header className="flex min-w-0 flex-wrap items-baseline justify-between gap-x-3 gap-y-1">
        <h3 id="m2-news-title" className="text-sm font-semibold text-ss-text">
          Noticias recientes <span className="font-normal text-ss-muted">({news.length}{notListed > 0 ? ` de ${news.length + notListed}` : ''})</span>
        </h3>
        <p className="min-w-0 text-[11px] tabular-nums text-ss-subtle [overflow-wrap:anywhere]" data-testid="news-provenance">
          Fuente: {result.source} · corte {result.asOf}
        </p>
      </header>
      <ul className="min-w-0 divide-y divide-ss-border/60" aria-label="Noticias recientes" data-testid="news-NOTICIAS">
        {shown.map((item) => {
          const domain = domainOf(item.url);
          const segments = item.description.split(' | ').slice(1).filter((s) => s.trim().length > 0 && !/^publicado\s/i.test(s.trim())); // la fecha ya se muestra como «Publicada»; el texto íntegro sigue en el detalle
          return (
            <li key={item.metric} className="min-w-0 space-y-1 py-2.5 first:pt-0 last:pb-0 [overflow-wrap:anywhere]">
              {item.url ? (
                <a href={item.url} target="_blank" rel="noopener noreferrer nofollow" data-testid={`news-link-${item.metric}`}
                  className="text-[13px] font-medium leading-snug text-ss-brand underline-offset-2 hover:underline focus:outline-none focus-visible:ring-2 focus-visible:ring-ss-brand">{item.label}</a>
              ) : (
                <span data-testid={`news-text-${item.metric}`} className="text-[13px] font-medium leading-snug text-ss-text">{item.label}</span>
              )}
              <p className="text-[11px] text-ss-subtle">
                Publicada: <span className="tabular-nums">{item.publishedAt}</span>
                {domain ? <> · {domain}</> : null}
                {segments.length > 0 ? <> · <ContainedText text={segments.join(' · ')} label={`Noticia ${item.metric}`} /></> : null}
              </p>
              <details className="min-w-0 text-[11px] text-ss-subtle">
                <summary className="cursor-pointer">Detalle y enlace</summary>
                <p className="mt-1"><ContainedText text={newsDetailText(item)} label="Detalle de la noticia" /></p>
              </details>
            </li>
          );
        })}
      </ul>
      {collapsible && (
        <button type="button" onClick={() => setExpanded((v) => !v)} aria-expanded={expanded} data-testid="news-toggle"
          className="text-xs font-semibold text-ss-brand hover:underline focus:outline-none focus-visible:ring-2 focus-visible:ring-ss-brand">
          {expanded ? 'Mostrar menos' : `Mostrar las ${news.length} noticias`}
        </button>
      )}
      {summary && <p className="text-[11px] text-ss-subtle">Listadas: {String(summary.observedValue)} de {String(summary.thresholdValue)}</p>}
      {notListed > 0 && (
        <p className="text-[11px] text-ss-subtle" data-testid="news-not-listed-NOTICIAS">{notListed} noticia(s) única(s) elegible(s) no listada(s) por el tope del core.</p>
      )}
    </section>
  );
};

/**
 * «Asistente de análisis (Gemini)» en el recorrido de resultados, justo después del diagnóstico. Reutiliza sin cambios el
 * panel conversacional (preguntas sugeridas, personalizadas, Enviar, Reiniciar, estados de carga/error, aviso de que no
 * modifica la evaluación oficial). El panel permanece montado al ocultarlo para no perder la conversación.
 */
export const GeminiAssistantSection: React.FC<{
  results: readonly CoreResultDTO[] | null;
  conversationContext: CoreDiagnosisConversationContext | undefined;
}> = ({ results, conversationContext }) => {
  const [open, setOpen] = useState(false);
  const iaResult = results?.find((r) => r.coreId === 'IA');
  if (!results || !iaResult) return null;
  const isIaStale = conversationContext?.activeCoreIds !== undefined
    && !isIaAppliedConfigMatching(iaResult, conversationContext.activeCoreIds, conversationContext.coreWeights ?? {});
  return (
    <section aria-label="Asistente de análisis" id="m2-assistant" className="min-w-0 rounded-lg border border-ss-border bg-ss-panel p-4 text-xs" data-testid="assistant-section">
      <button type="button" onClick={() => setOpen((prev) => !prev)} aria-expanded={open} aria-controls="m2-assistant-body"
        className="flex items-center gap-1 text-xs font-semibold text-ss-brand hover:underline focus:outline-none focus-visible:ring-2 focus-visible:ring-ss-brand"
        data-testid="toggle-ia-conversation">
        <span>{open ? 'Ocultar conversación' : 'Consultar con Gemini'}</span>
        <IconChevronDown className={`h-3 w-3 text-ss-subtle transition-transform duration-200 ${open ? 'rotate-180 transform' : ''}`} />
      </button>
      <div id="m2-assistant-body" hidden={!open}>
        <IaConversationPanel
          symbol={conversationContext?.symbol ?? iaResult.symbol}
          strategy={conversationContext?.strategy ?? iaResult.strategy}
          underlyingPrice={conversationContext?.underlyingPrice}
          contract={conversationContext?.contract}
          activeCoreIds={conversationContext?.activeCoreIds}
          coreWeights={conversationContext?.coreWeights}
          coreResults={results}
          iaResult={iaResult}
          confluenceScore={conversationContext?.confluenceScore}
          isStale={isIaStale}
        />
      </div>
    </section>
  );
};
