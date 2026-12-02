import { CoreResultDTOSchema, type CoreEvidence, type CoreEvidenceOutcome, type CoreResultDTO } from '@sixseven/contracts';
import { assessEarnings, EARNINGS_WARNING_DAYS, type EarningsAssessment } from './earnings.js';
import { parseNoticiasInput, sourceKindOf, type NoticiasInput } from './input.js';
import { NOTICIAS_LEXICON_VERSION } from './lexicon.js';
import {
  CC_ASSIGNMENT_WARNING_THRESHOLD,
  decide,
  FULL_CONFIDENCE_ARTICLES,
  NOTICIAS_POLICY,
  CSP_ASSIGNMENT_WARNING_THRESHOLD,
  SENTIMENT_PASS_THRESHOLD,
  type PolicyDecision,
} from './policy.js';
import { aggregateSentiment, scoreArticle, type ScoredArticle } from './sentiment.js';
import { SOURCE_PRIORITY, unifyEligibleArticles } from './unify.js';

export const NOTICIAS_VERSION = 'noticias/1';
const NA = 'NO_DISPONIBLE';
const HEADLINE_PREVIEW = 160;
/** Decimales de S en evidencia: 6 evitan que un −0.20004 (FAIL) se muestre igual al umbral −0.2. */
const SENTIMENT_DISPLAY_DECIMALS = 6;
const TOP_HEADLINES = 3;
/**
 * Tope versionado de noticias listadas con enlace y fecha de publicación (NWS-12, design D-3). Sin tope, un símbolo
 * con el máximo de artículos admitidos produciría un DTO de cientos de kilobytes; el recorte solo es aceptable
 * porque `news.listed` declara cuántas quedaron sin listar.
 */
export const MAX_LINKED_NEWS = 10;
/** Prefijo que la UI reconoce para presentar una noticia como enlace accionable (design D-2). */
export const NEWS_LINK_METRIC_PREFIX = 'news.link.';

function round(value: number, digits = 4): number {
  const factor = 10 ** digits;
  return Math.round(value * factor) / factor;
}

function evidence(metric: string, observedValue: number | string, thresholdValue: number | string, interpretation: string, outcome?: CoreEvidenceOutcome): CoreEvidence {
  return { metric, observedValue, thresholdValue, interpretation, ...(outcome !== undefined ? { outcome } : {}) };
}

function preview(text: string): string {
  return text.length <= HEADLINE_PREVIEW ? text : `${text.slice(0, HEADLINE_PREVIEW - 1)}…`;
}

interface WeightedArticle {
  readonly item: ScoredArticle;
  readonly impact: number;
}

function byImpact(scored: readonly ScoredArticle[], weights: readonly number[]): WeightedArticle[] {
  return scored.map((item, index) => ({ item, impact: Math.abs(weights[index]! * item.score) }));
}

/**
 * Orden determinista de las noticias listadas (NWS-12-E, design D-4): impacto decreciente, desempate por publicación
 * más reciente y después por identificador y fuente. Es un comparador propio y explícito: reutilizar la lista de
 * `headline.N` ataría el orden de los enlaces a la estabilidad del `sort` ante empates y a su recorte de tres.
 */
function compareForLinking(a: WeightedArticle, b: WeightedArticle): number {
  if (a.impact !== b.impact) return b.impact - a.impact;
  const time = Date.parse(b.item.article.publishedAt) - Date.parse(a.item.article.publishedAt);
  if (time !== 0) return time;
  if (a.item.article.id !== b.item.article.id) return a.item.article.id < b.item.article.id ? -1 : 1;
  if (a.item.article.source !== b.item.article.source) return a.item.article.source < b.item.article.source ? -1 : 1;
  return 0;
}

function countBySource(scored: readonly ScoredArticle[]): string {
  const counts = new Map<string, number>();
  for (const item of scored) counts.set(item.article.source, (counts.get(item.article.source) ?? 0) + 1);
  return counts.size === 0 ? 'ninguno' : [...counts].sort(([a], [b]) => (a < b ? -1 : 1)).map(([s, n]) => `${s}=${n}`).join('; ');
}

/** Procedencia: fuentes de noticias OK por prioridad, proveedor del calendario y motor local (hallazgo S1). */
function sourceLabel(input: NoticiasInput): string {
  const ok = input.sources
    .filter(s => s.status === 'OK')
    .map(s => s.source)
    .sort((a, b) => SOURCE_PRIORITY[sourceKindOf(a)!] - SOURCE_PRIORITY[sourceKindOf(b)!] || (a < b ? -1 : 1));
  return [...ok, `earnings:${input.earnings.source}`, 'LocalEngine'].join('+');
}

function explain(decision: PolicyDecision, earnings: EarningsAssessment, sentiment: number, articles: number): string {
  const scoreNote = 'El score resume sentimiento de noticias y no es probabilidad de éxito; confidence mide completitud de datos.';
  switch (decision.rule) {
    case 'EARNINGS_UNCERTIFIABLE':
      return `No se puede certificar la ausencia de earnings (${earnings.reason}); NOTICIAS no emite voto.`;
    case 'EARNINGS_IN_WINDOW':
      return `Advertencia: ${earnings.reason} Vender la opción expone a un movimiento binario; se veta la estrategia.`;
    case 'ALL_SOURCES_UNAVAILABLE':
      return 'Ninguna fuente de noticias respondió; no se sustituyen datos faltantes.';
    case 'STALE_DATA':
      return 'El corte asOf o la observación de una fuente de noticias OK supera el límite de frescura; resultado degradado.';
    default: {
      const verdict = decision.status === 'PASS' ? 'favorable o neutral' : 'negativo';
      const base = articles === 0
        ? 'Sin noticias elegibles en la ventana: se trata como sentimiento neutral (S=0).'
        : `Sentimiento agregado S=${round(sentiment, SENTIMENT_DISPLAY_DECIMALS)} sobre ${articles} noticia(s) única(s): ${verdict} (umbral ${SENTIMENT_PASS_THRESHOLD}).`;
      return `${base} ${earnings.reason} SELL indica solo una oportunidad candidata de vender la opción. ${scoreNote}`;
    }
  }
}

/** Evalúa el core NOTICIAS (D02–D07) y devuelve un DTO validado contra el schema común. */
export function evaluateNoticias(context: unknown): CoreResultDTO {
  const input = parseNoticiasInput(context);
  const unified = unifyEligibleArticles(input.articles, input.symbol, input.asOf, input.lookbackHours);
  const scored = unified.articles.map(scoreArticle);
  const sentiment = aggregateSentiment(scored, input.asOf);
  const earnings = assessEarnings(input.earnings, input.asOf, input.expirationDate, input.evaluatedAt, input.freshnessLimitSeconds);

  const sourcesOk = input.sources.filter(s => s.status === 'OK').length;
  const unavailable = input.sources.filter(s => s.status === 'UNAVAILABLE');
  const evaluatedAtMs = Date.parse(input.evaluatedAt);
  // Frescura: la mayor edad entre el corte asOf (las noticias posteriores al corte quedan fuera, W3) y la
  // observación más antigua de fuentes OK y calendario. Una fuente caída se declara aparte y no degrada
  // a las fuentes vigentes (S2).
  const oldestObservation = Math.min(
    Date.parse(input.earnings.observedAt),
    ...input.sources.filter(s => s.status === 'OK').map(s => Date.parse(s.observedAt)),
  );
  const asOfAgeSeconds = Math.max(0, (evaluatedAtMs - Date.parse(input.asOf)) / 1000);
  const observationAgeSeconds = Math.max(0, (evaluatedAtMs - oldestObservation) / 1000);
  const dataAgeSeconds = Math.max(asOfAgeSeconds, observationAgeSeconds);

  const decision = decide({
    strategy: input.strategy,
    earnings: earnings.classification,
    sourcesOk,
    sourcesConsulted: input.sources.length,
    dataAgeSeconds,
    freshnessLimitSeconds: input.freshnessLimitSeconds,
    uniqueArticles: scored.length,
    sentiment: sentiment.value,
  });
  const sentimentComputable = sourcesOk > 0;

  const limitations = [
    'Sentimiento por léxico: no entiende ironía, contexto ni noticias ya descontadas en el precio.',
    'La fecha UTC del corte aproxima la fecha de mercado para la ventana de earnings.',
    'C06 no acredita strike, prima, colateral, posición ni ejecución de órdenes.',
    ...unavailable.map(s => `Fuente ${s.source} no disponible${s.errorCode ? ` (${s.errorCode})` : ''}; no se sustituyó con datos simulados.`),
  ];
  if (sentimentComputable && scored.length === 0) limitations.push('Sin noticias elegibles en la ventana; confidence 0.');
  if (earnings.classification === 'UNCERTIFIABLE') limitations.push(earnings.reason);
  if (earnings.classification === 'CLEAR' && earnings.warnSoon && earnings.next !== undefined) {
    limitations.push(`Advertencia: earnings el ${earnings.next.date}, a ${earnings.daysToNext} días del corte (< ${EARNINGS_WARNING_DAYS}), poco después del vencimiento.`);
  }

  const weighted = byImpact(scored, sentiment.weights);
  // `ranked` conserva exactamente el criterio y el orden previos de `headline.N`; los enlaces usan su propio
  // comparador explícito sobre una copia, de modo que ninguna de las dos listas altere a la otra.
  const ranked = [...weighted].sort((a, b) => b.impact - a.impact).slice(0, TOP_HEADLINES);
  const linked = [...weighted].sort(compareForLinking).slice(0, MAX_LINKED_NEWS);

  const sentimentOutcome: CoreEvidenceOutcome = !sentimentComputable
    ? 'UNAVAILABLE'
    : sentiment.value >= SENTIMENT_PASS_THRESHOLD ? 'PASS' : 'FAIL';
  const earningsOutcome: CoreEvidenceOutcome = earnings.classification === 'IN_WINDOW'
    ? 'FAIL'
    : earnings.classification === 'CLEAR' ? 'PASS' : 'UNAVAILABLE';
  const freshnessOutcome: CoreEvidenceOutcome = dataAgeSeconds <= input.freshnessLimitSeconds ? 'PASS' : 'FAIL';

  const items: CoreEvidence[] = [
    evidence('sentiment.aggregate', sentimentComputable ? round(sentiment.value, SENTIMENT_DISPLAY_DECIMALS) : NA, SENTIMENT_PASS_THRESHOLD,
      'Media ponderada por recencia (vida media 24 h) en [-1, 1].', sentimentOutcome),
    evidence('articles.unique', scored.length, 'sin mínimo', 'Noticias únicas elegibles tras corte y deduplicación.'),
    evidence('articles.duplicatesMerged', unified.duplicatesMerged,
      unified.mergedSources.length === 0 ? 'ninguna' : unified.mergedSources.join(', '), 'Duplicados fusionados y fuentes descartadas.'),
    evidence('articles.withoutTerms', scored.filter(s => !s.hasTerms).length, 0, 'Noticias neutrales por no contener términos del léxico.'),
    evidence('articles.bySource', countBySource(scored), 'n/a', 'Noticias únicas conservadas por fuente.'),
    evidence('sources.unavailable', unavailable.length === 0 ? 'ninguna' : unavailable.map(s => `${s.source}(${s.errorCode})`).join(', '),
      `${sourcesOk}/${input.sources.length} OK`, 'Fuentes consultadas sin respuesta válida.'),
    evidence('earnings.status', earnings.classification, `${earnings.windowStart}..${earnings.windowEnd}`, earnings.reason, earningsOutcome),
    evidence('earnings.nextDate', earnings.next?.date ?? NA, earnings.next?.timing ?? NA, `Fuente ${input.earnings.source}.`),
    evidence('earnings.daysToNext', earnings.daysToNext ?? NA, EARNINGS_WARNING_DAYS,
      earnings.warnSoon ? 'Reporte cercano: advertencia.' : 'Sin reporte cercano.'),
    evidence('freshness.ageSeconds', round(dataAgeSeconds, 3), input.freshnessLimitSeconds,
      `Mayor edad entre el corte asOf (${round(asOfAgeSeconds, 3)} s) y la observación más antigua de fuentes OK y calendario (${round(observationAgeSeconds, 3)} s).`,
      freshnessOutcome),
    evidence('confidence.completeness', round(decision.confidence), FULL_CONFIDENCE_ARTICLES,
      'min(1, n/10) × fuentes OK / consultadas; completitud, no probabilidad.'),
    evidence('policy.rule', decision.rule, NOTICIAS_POLICY, `Léxico ${NOTICIAS_LEXICON_VERSION}.`),
    evidence('window.lookbackHours', input.lookbackHours, 'n/a', 'Ventana de búsqueda de noticias hacia atrás desde asOf.'),
  ];
  ranked.forEach(({ item }, index) => {
    // Términos reconocidos (S4 de la cuarta revisión): permiten auditar por qué el titular puntuó así.
    const terms = item.matches.length === 0
      ? 'sin términos'
      : item.matches.map(m => `${m.term}${m.negated ? ' (negado)' : ''} ${m.polarity > 0 ? '+' : '−'}`).join(', ');
    items.push(evidence(`headline.${index + 1}`, round(item.score), item.article.source, `${preview(item.article.headline)} | términos: ${terms}`));
  });
  if (decision.cspAssignmentWarning) {
    items.push(evidence('csp.assignmentRisk', round(sentiment.value, SENTIMENT_DISPLAY_DECIMALS), CSP_ASSIGNMENT_WARNING_THRESHOLD,
      'Sentimiento negativo: riesgo de asignación del CSP a un strike superior al precio de mercado.'));
  }
  if (decision.ccAssignmentWarning) {
    items.push(evidence('cc.assignmentRisk', round(sentiment.value, SENTIMENT_DISPLAY_DECIMALS), CC_ASSIGNMENT_WARNING_THRESHOLD,
      'Sentimiento muy positivo: riesgo de asignación del Covered Call por subida fuerte.'));
  }
  // NWS-12: enlaces y fechas de publicación de las noticias que sustentan el veredicto. Se añaden al final de la
  // evidencia (design D-5) para que las métricas clave que la ficha muestra primero no cambien de posición.
  linked.forEach(({ item }, index) => {
    const { url, publishedAt, source, headline } = item.article;
    // Una noticia sin enlace se lista igual: la ausencia es de la fuente y se declara, nunca se fabrica una URL.
    const missing = url === undefined ? ' | la fuente no publicó enlace' : '';
    items.push(evidence(`${NEWS_LINK_METRIC_PREFIX}${index + 1}`, url ?? NA, publishedAt,
      `${preview(headline)} | fuente ${source} | publicado ${publishedAt}${missing}`));
  });
  const withoutLink = linked.filter(({ item }) => item.article.url === undefined).length;
  const notListed = scored.length - linked.length;
  // `observedValue` listadas y `thresholdValue` total de únicas: así el consumidor obtiene las no listadas sin
  // interpretar texto libre. El tope es política y viaja en la interpretación.
  items.push(evidence('news.listed', linked.length, scored.length,
    `${scored.length} noticia(s) única(s) elegible(s); ${linked.length} listada(s) con el tope de ${MAX_LINKED_NEWS}; `
    + `${notListed} sin listar; ${withoutLink} listada(s) sin enlace publicado por su fuente. `
    + 'Los enlaces apuntan a páginas de terceros cuyo contenido la plataforma no verifica.'));
  // NWS-13: procedencia del calendario de earnings. El proveedor entrega eventos sin URL propia, de modo que se
  // declara proveedor, observación y cobertura, y no se enlaza una página genérica como si acreditara el dato.
  items.push(evidence('earnings.provenance', input.earnings.source, input.earnings.observedAt,
    `Calendario observado el ${input.earnings.observedAt}; cobertura declarada hasta ${input.earnings.coverageEnd ?? NA}. `
    + 'El proveedor no publica un enlace por evento.'));

  return CoreResultDTOSchema.parse({
    coreId: 'NOTICIAS',
    version: NOTICIAS_VERSION,
    symbol: input.symbol,
    strategy: input.strategy,
    timeframe: input.timeframe,
    evaluatedAt: input.evaluatedAt,
    asOf: input.asOf,
    source: sourceLabel(input),
    freshnessSeconds: dataAgeSeconds,
    status: decision.status,
    signal: decision.signal,
    score: decision.score,
    confidence: decision.confidence,
    explanation: explain(decision, earnings, sentiment.value, scored.length),
    limitations,
    evidence: items,
  });
}
