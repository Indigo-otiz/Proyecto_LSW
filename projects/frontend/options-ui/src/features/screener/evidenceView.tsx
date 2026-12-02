import React, { useId, useState } from 'react';
import type { CoreEvidence, CoreId } from '@sixseven/contracts';
import { ContainedText } from '../../components/ContainedText';
import { IconInfo } from '../../components/icons';
import { evidenceOutcome } from './evidenceOutcome';
import { NEWS_LINK_METRIC_PREFIX, NEWS_LISTED_METRIC, OutcomeMark, formatFreshness } from './CoreDiagnosisCard';

/**
 * Presentación legible de la evidencia de los siete cores en Modo 2 (solo presentación). Cada dato se muestra con un
 * nombre en español y su unidad SOLO cuando su significado consta en el código del core o en su propio texto; los
 * valores no se recalculan (una fracción se muestra como porcentaje, un número de segundos como antigüedad) y un dato
 * ausente nunca se convierte en cero. El criterio o umbral y la explicación del core se consultan en una ayuda «i». Todo
 * el contenido original queda en «Ver datos originales», íntegro y copiable.
 */

type Unit = 'usd' | 'pct' | 'num2' | 'num4' | 'int' | 'days' | 'age' | 'date' | 'text' | 'bool' | 'vote';
type Group = 'rule' | 'value' | 'provenance';
interface Spec { label: string; unit: Unit; group: Group }

const S = (label: string, unit: Unit, group: Group = 'value'): Spec => ({ label, unit, group });
const SOURCE_LABEL: Record<string, string> = { market: 'mercado', account: 'cuenta', technical: 'técnico', fundamental: 'fundamental', volatility: 'volatilidad', drift: 'deriva' };

/** Nombres confirmados en el código de cada core (quant-core) o en su propio texto de interpretación. */
const EXACT: Record<string, Spec> = {
  // Estrategia propia (C02)
  'EP-04.dte': S('Días al vencimiento', 'days', 'rule'), 'EP-05.deltaUnitLong': S('Delta', 'num4', 'rule'),
  'EP-06.otm': S('Strike fuera del dinero', 'usd', 'rule'), 'EP-06.costProtection': S('Strike frente al costo promedio', 'usd', 'rule'),
  'EP-07.availableCash': S('Efectivo disponible', 'usd', 'rule'), 'EP-07.availableShares': S('Acciones disponibles', 'int', 'rule'),
  'EP-08.netPremium': S('Prima neta', 'usd', 'rule'), 'EP-08.grossPremium': S('Prima bruta', 'usd'), 'EP-08.totalFees': S('Comisiones', 'usd'),
  'EP-08.referenceCapital': S('Capital de referencia', 'usd'), 'EP-08.referenceBasis': S('Base del capital de referencia', 'text'),
  'EP-08.periodReturn': S('Rendimiento del periodo', 'pct'), 'EP-09.annualizedReturn': S('Rendimiento anualizado', 'pct', 'rule'),
  'EP-09.monthlyEquivalent': S('Equivalente mensual simple', 'pct'), 'EP-10.willingToOwn': S('Aceptación de asignación (se confirma en la orden)', 'bool'),
  'EP-10.eligibleToOwn': S('Apto para poseer (fundamental)', 'bool', 'rule'), 'EP-10.supportTestCount': S('Pruebas del soporte', 'int', 'rule'),
  'EP-10.majorSupport': S('Soporte principal', 'usd', 'rule'), 'EP-10.trend': S('Tendencia calculada automáticamente', 'text', 'rule'),
  'EP-02.currency': S('Moneda', 'text'), 'EP-02.contractQuantity': S('Contratos', 'int'), 'EP-02.contractMultiplier': S('Acciones por contrato', 'int'),
  'EP-02.units': S('Acciones cubiertas', 'int'), 'EP-12.contractId': S('Contrato evaluado', 'text', 'provenance'),
  'EP-12.policyId': S('Política aplicada', 'text', 'provenance'), 'EP-12.approvalRef': S('Referencia de aprobación', 'text', 'provenance'),
  // Soportes y resistencias (C03)
  'TEC.contractRef': S('Contrato evaluado', 'text', 'provenance'), 'TEC.currency': S('Moneda', 'text'),
  'TEC.historyAgeSeconds': S('Antigüedad del historial', 'age', 'provenance'), 'TEC.quoteAgeSeconds': S('Antigüedad de la cotización', 'age', 'provenance'),
  // Indicadores técnicos (C04)
  close: S('Cierre usado', 'usd'), rsi14: S('RSI (14)', 'num2', 'rule'), ema20: S('EMA 20', 'usd'), ema50: S('EMA 50', 'usd'), ema200: S('EMA 200', 'usd'),
  macd: S('MACD', 'num4'), macdSignal: S('Señal MACD', 'num4'), macdHistogram: S('Histograma MACD', 'num4', 'rule'), macdCross: S('Cruce del histograma MACD', 'text'),
  plusDi14: S('+DI (14)', 'num2'), minusDi14: S('−DI (14)', 'num2'), dx14: S('DX (14)', 'num2'), adx14: S('ADX (14)', 'num2', 'rule'),
  bollingerMiddle: S('Bollinger: media (SMA 20)', 'usd'), bollingerSigma: S('Bollinger: desviación', 'num4'), bollingerUpper: S('Bollinger: banda superior', 'usd'),
  bollingerLower: S('Bollinger: banda inferior', 'usd'), percentB: S('%B de Bollinger', 'num4'), bandwidth: S('Ancho de bandas', 'num4'), bandwidthChange: S('Cambio del ancho de bandas', 'num4'),
  rawScore: S('Puntuación bruta (media de votos)', 'num2', 'rule'), veto: S('Veto por tendencia EMA', 'int', 'rule'), policy: S('Política técnica', 'text', 'provenance'),
  closedCandles: S('Velas cerradas', 'int', 'provenance'), lastClosedAt: S('Último cierre elegible', 'date', 'provenance'), freshnessSeconds: S('Antigüedad del último cierre', 'age', 'provenance'),
  confidence: S('Completitud de datos', 'num2'), source: S('Fuente', 'text', 'provenance'), priceAdjustment: S('Ajuste de precios declarado', 'text', 'provenance'),
  // Fundamental (C05)
  'FND-02.eps': S('Beneficio por acción (EPS)', 'num2', 'rule'), 'FND-02.operatingMargin': S('Margen operativo', 'pct', 'rule'),
  'FND-02.revenueGrowthYoY': S('Crecimiento de ingresos interanual', 'pct'), 'FND-03.peRatio': S('Relación precio/beneficio (P/E)', 'num2'),
  'FND-04.currentRatio': S('Razón corriente', 'num2', 'rule'), 'FND-04.quickRatio': S('Prueba ácida', 'num2', 'rule'), 'FND-04.liquidityZone': S('Zona de liquidez', 'text', 'rule'),
  // Flujo institucional (C06)
  'INS-01.expirationDate': S('Vencimiento analizado', 'date'), 'INS-01.openInterestDate': S('Fecha del interés abierto', 'date', 'provenance'),
  'INS-01.quoteAsOf': S('Cotización al', 'date', 'provenance'), 'INS-01.spotPrice': S('Precio del subyacente', 'usd'), 'INS-01.strikeCount': S('Strikes analizados', 'int'),
  'INS-03.maxPainStrike': S('Strike de máximo dolor', 'usd', 'rule'), 'INS-03.cashLoss': S('Pérdida en efectivo en el máximo dolor', 'usd'),
  'INS-04.currentContractVolume': S('Volumen del contrato', 'int', 'rule'), 'INS-04.baseline': S('Volumen de referencia del contrato', 'num2', 'rule'),
  'INS-04.unusualVolumeRatio': S('Ratio de volumen inusual', 'num2', 'rule'), 'INS-04.alert': S('Alerta de volumen', 'text'), 'INS-04.scope': S('Alcance del volumen', 'text'),
  'INS-04.sessionStatus': S('Estado de la sesión', 'text'), 'INS-04.legacyAggregate.ratio': S('Ratio de volumen agregado (heredado)', 'num2'),
  'INS-05.pcrVolume': S('Put/Call por volumen', 'num4', 'rule'), 'INS-05.callOiBarrierConcentration': S('Concentración de interés abierto en calls', 'num4', 'rule'),
  'INS-05.selectedStrikeVsMaxPain': S('Strike elegido frente al máximo dolor', 'usd', 'rule'), PCR_VOLUME: S('Put/Call por volumen', 'num4'), PCR_OPEN_INTEREST: S('Put/Call por interés abierto', 'num4'),
  'INS-08.oiCoverage': S('Cobertura de interés abierto', 'text', 'provenance'), 'INS-08.volumeCoverage': S('Cobertura de volumen', 'text', 'provenance'),
  // Noticias y earnings (C07)
  'articles.unique': S('Artículos únicos', 'int'), 'articles.duplicatesMerged': S('Duplicados fusionados', 'int'), 'articles.withoutTerms': S('Artículos sin términos', 'int'),
  'sentiment.aggregate': S('Sentimiento agregado', 'num4', 'rule'), 'earnings.nextDate': S('Próximos resultados (earnings)', 'date', 'rule'),
  'earnings.daysToNext': S('Días hasta los resultados', 'days', 'rule'), 'earnings.status': S('Estado de la fecha de resultados', 'text'),
  'earnings.provenance': S('Origen de la fecha de resultados', 'text', 'provenance'), 'csp.assignmentRisk': S('Riesgo de asignación (CSP)', 'text', 'rule'),
  'cc.assignmentRisk': S('Riesgo de asignación (CC)', 'text', 'rule'), 'confidence.completeness': S('Completitud de datos', 'num2'),
  'freshness.ageSeconds': S('Antigüedad de las noticias', 'age', 'provenance'), 'window.lookbackHours': S('Ventana analizada (horas)', 'int', 'provenance'),
  'sources.unavailable': S('Fuentes no disponibles', 'text', 'provenance'), 'policy.rule': S('Regla de la política', 'text'),
  // Monte Carlo (C01)
  'MC.probabilityOfProfit': S('Probabilidad de beneficio del modelo (PoP)', 'pct', 'rule'), 'MC.minPoP': S('PoP mínima de la política', 'pct'),
  'MC.spot': S('Precio del subyacente', 'usd'), 'MC.strike': S('Strike', 'usd'), 'MC.annualIV': S('Volatilidad implícita anual', 'pct'), 'MC.annualDrift': S('Deriva anual supuesta', 'pct'),
  'MC.premiumPerUnit': S('Prima por acción', 'usd'), 'MC.netPremiumPerUnit': S('Prima neta por acción', 'usd'), 'MC.totalFees': S('Comisiones', 'usd'),
  'MC.breakeven': S('Punto de equilibrio', 'usd'), 'MC.maximumPnlPerUnit': S('Ganancia máxima por acción', 'usd'), 'MC.contractQuantity': S('Contratos', 'int'),
  'MC.contractMultiplier': S('Acciones por contrato', 'int'), 'MC.units': S('Acciones cubiertas', 'int'), 'MC.timeToExpiryYears': S('Tiempo al vencimiento (años)', 'num4'),
  'MC.pathCount': S('Trayectorias simuladas', 'int'), 'MC.requestedPaths': S('Trayectorias solicitadas', 'int'), 'MC.steps': S('Pasos por trayectoria', 'int'),
  'MC.nonNegativeCount': S('Trayectorias con resultado ≥ 0', 'int'), 'MC.samplingStandardError': S('Error estándar de muestreo', 'num4'),
  'MC.currency': S('Moneda', 'text'), 'MC.contractId': S('Contrato evaluado', 'text', 'provenance'), 'MC.policyId': S('Política aplicada', 'text', 'provenance'),
  'MC.approvalRef': S('Referencia de aprobación', 'text', 'provenance'), 'MC.maxObservationAgeSeconds': S('Antigüedad máxima permitida', 'age', 'provenance'),
  'MC.maximumObservedAgeSeconds': S('Antigüedad máxima observada', 'age', 'provenance'), 'MC.algorithm': S('Algoritmo', 'text', 'provenance'),
  'MC.version': S('Versión del modelo', 'text', 'provenance'), 'MC.seed': S('Semilla', 'int', 'provenance'), 'MC.ccBasis': S('Base del Covered Call', 'text'),
};

/** Patrones con parte variable (prefijos de fuente, incidencias, percentiles y votos). */
function specOf(metric: string): Spec | null {
  if (EXACT[metric]) return EXACT[metric]!;
  let m: RegExpMatchArray | null;
  if ((m = metric.match(/^(?:EP-12|MC)\.(market|account|technical|fundamental|volatility|drift)\.(source|observedAt|symbol)$/))) {
    const what = SOURCE_LABEL[m[1]!]!;
    return S(m[2] === 'source' ? `Fuente (${what})` : m[2] === 'observedAt' ? `Observado (${what})` : `Símbolo (${what})`, m[2] === 'observedAt' ? 'date' : 'text', 'provenance');
  }
  if ((m = metric.match(/^(?:EP-03|MC)\.(market|account|technical|fundamental|volatility|drift)\.ageSeconds$/))) return S(`Antigüedad (${SOURCE_LABEL[m[1]!]})`, 'age', 'provenance');
  if ((m = metric.match(/^(?:EP-12|FND-01|INS-01)\.issue\.(.+)$/))) return S(`Dato faltante o inválido: ${m[1]}`, 'text', 'rule');
  if ((m = metric.match(/^(FND|INS)-01\.(asOf|observedAt|publishedAt|periodEnd|freshnessBasis|ageSeconds|source|policyId|approvalRef|maxObservationAgeSeconds)$/))) {
    const L: Record<string, Spec> = {
      asOf: S('Corte de la evaluación', 'date', 'provenance'), observedAt: S('Obtenido', 'date', 'provenance'), publishedAt: S('Publicado por la fuente', 'date', 'provenance'),
      periodEnd: S('Fin del periodo financiero', 'date', 'provenance'), freshnessBasis: S('Base de la antigüedad', 'text', 'provenance'),
      ageSeconds: S('Antigüedad', 'age', 'provenance'), source: S('Fuente', 'text', 'provenance'), policyId: S('Política aplicada', 'text', 'provenance'),
      approvalRef: S('Referencia de aprobación', 'text', 'provenance'), maxObservationAgeSeconds: S('Antigüedad máxima permitida', 'age', 'provenance'),
    };
    return L[m[2]!]!;
  }
  if (/^vote\.(rsi|macd|ema|adx|bollinger)$/.test(metric)) return S(`Voto ${metric.slice(5).toUpperCase()}`, 'vote', 'rule');
  return null;
}

/** Valores especiales declarados por los cores: se muestran tal cual en lenguaje claro, nunca como cero. */
const SPECIAL: Record<string, string> = {
  NOT_PROVIDED: 'No proporcionado', MISSING_DATA: 'Faltan datos', NO_POLICY_SUPPLIED: 'Sin política aprobada', true: 'Sí', false: 'No',
  NONE: 'Ninguno', STRIKE_NOTIONAL: 'Nocional del strike', NEUTRAL: 'Neutral', SLIGHTLY_BULLISH: 'Ligeramente alcista', OTHER: 'Otra',
  UNAVAILABLE: 'No disponible', AVAILABLE: 'Disponible', NO_DISPONIBLE: 'No disponible', STALE_DATA: 'Dato desactualizado',
  INSUFFICIENT_OPTION_VOLUME: 'Volumen de opciones insuficiente', NO_CONTRACT_BASELINE: 'Sin historial de 20 sesiones del contrato',
  CLEAR: 'Sin resultados programados en el periodo', SENTIMENT_PASS: 'Sentimiento dentro del criterio',
  SOURCE_DATES: 'Fechas de las fuentes', SNAPSHOT_SPOT: 'Precio del snapshot', UI_MODEL_ASSUMPTION: 'Supuesto del modelo',
  ORDER_CONFIRMATION: 'Se confirma al preparar la orden', INVALID_DATA: 'Dato inválido',
};
const isoLike = (v: string) => /^\d{4}-\d{2}-\d{2}(T\d{2}:\d{2}(:\d{2}(\.\d+)?)?Z?)?$/.test(v);
const fmtDate = (v: string) => (v.includes('T') ? `${v.slice(0, 10)} ${v.slice(11, 16)} UTC` : v);
const usd = (n: number) => `${n < 0 ? '−' : ''}$${Math.abs(n).toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;

export function formatValue(v: unknown, unit: Unit): string {
  if (v === null || v === undefined) return 'No proporcionado';
  if (typeof v === 'boolean') return v ? 'Sí' : 'No';
  if (typeof v === 'string') {
    if (SPECIAL[v] !== undefined) return SPECIAL[v]!;
    if (isoLike(v)) return fmtDate(v);
    const n = Number(v);
    if (v.trim() !== '' && Number.isFinite(n) && unit !== 'text') return formatValue(n, unit);
    return v;
  }
  if (typeof v !== 'number' || !Number.isFinite(v)) return String(v);
  switch (unit) {
    case 'usd': return usd(v);
    case 'pct': return `${(v * 100).toFixed(2)} %`;
    case 'num2': return v.toFixed(2);
    case 'num4': return String(Number(v.toFixed(4)));
    case 'int': return Number.isInteger(v) ? v.toLocaleString('en-US') : String(Number(v.toFixed(4)));
    case 'days': return `${v} ${v === 1 ? 'día' : 'días'}`;
    case 'age': return formatFreshness(v);
    case 'vote': return v === 1 ? 'Favorable' : v === 0.5 ? 'Neutral' : v === 0 ? 'Desfavorable' : String(v);
    default: return String(Number(v.toFixed(4)));
  }
}
/** Umbral en la misma unidad cuando es un número; si es texto, el criterio original del core. */
function formatThreshold(t: unknown, unit: Unit): string {
  if (typeof t === 'number' && (unit === 'pct' || unit === 'usd')) return formatValue(t, unit);
  return String(t);
}

/** Ayuda contextual: criterio/umbral real y explicación del propio core. Clic, foco o cursor; Escape la cierra. */
const InfoTip: React.FC<{ label: string; criterion: string; explanation: string | null }> = ({ label, criterion, explanation }) => {
  const [open, setOpen] = useState(false);
  const id = useId();
  return (
    <span className="relative inline-flex shrink-0" onMouseEnter={() => setOpen(true)} onMouseLeave={() => setOpen(false)}>
      <button type="button" aria-label={`Criterio de ${label}`} aria-expanded={open} aria-controls={id}
        onClick={() => setOpen((v) => !v)} onFocus={() => setOpen(true)} onBlur={() => setOpen(false)}
        onKeyDown={(e) => { if (e.key === 'Escape') setOpen(false); }}
        className="rounded-full text-ss-subtle hover:text-ss-brand focus-visible:outline focus-visible:outline-2 focus-visible:outline-ss-brand">
        <IconInfo className="h-3.5 w-3.5" />
      </button>
      <span id={id} role="tooltip" hidden={!open}
        className="absolute left-0 top-full z-30 mt-1 w-64 max-w-[80vw] rounded-md border border-ss-border bg-ss-panel p-2 text-[11px] leading-snug text-ss-text shadow-lg [overflow-wrap:anywhere]">
        <span className="block"><span className="font-semibold">Criterio:</span> {criterion}</span>
        {explanation && <span className="mt-1 block text-ss-muted">{explanation}</span>}
      </span>
    </span>
  );
};

const parse = (v: unknown): unknown => { if (typeof v !== 'string') return null; try { return JSON.parse(v); } catch { return null; } };
const roleEs = (r: unknown) => (r === 'SUPPORT' ? 'Soporte' : r === 'RESISTANCE' ? 'Resistencia' : String(r ?? '—'));
const d = (v: unknown) => (typeof v === 'string' && v ? fmtDate(v) : '—');
const px = (v: unknown) => (typeof v === 'number' ? usd(v) : '—');

const Table: React.FC<{ caption: string; note?: string; head: string[]; rows: (string | React.ReactNode)[][]; testId?: string }> = ({ caption, note, head, rows, testId }) => (
  <div className="min-w-0 space-y-1" data-testid={testId}>
    <p className="font-medium text-ss-text">{caption}</p>
    {note && <p className="text-ss-subtle">{note}</p>}
    <div className="max-w-full overflow-x-auto rounded border border-ss-border/70">
      <table className="w-full text-left tabular-nums">
        <thead className="bg-ss-bg text-[10px] uppercase text-ss-subtle"><tr>{head.map((h) => <th key={h} scope="col" className="whitespace-nowrap px-2 py-1 font-semibold">{h}</th>)}</tr></thead>
        <tbody>{rows.map((r, i) => <tr key={i} className="border-t border-ss-border/60">{r.map((c, j) => <td key={j} className="whitespace-nowrap px-2 py-1 text-ss-text">{c}</td>)}</tr>)}</tbody>
      </table>
    </div>
  </div>
);

/** Evidencias que son estructuras de auditoría (entradas originales, identidades, políticas): solo en datos originales. */
const AUDIT = /^(D1\.|OBS\.|EP-15\.|EP-12\.inputId$|TEC\.(inputId|identity|policy|channel)$|MC\.inputId$|FND-04\.policy\.|articles\.bySource$)/;

export const EvidenceView: React.FC<{ coreId: CoreId; evidence: readonly CoreEvidence[] }> = ({ coreId, evidence }) => {
  const items = evidence.filter((e) => !e.metric.startsWith(NEWS_LINK_METRIC_PREFIX) && e.metric !== NEWS_LISTED_METRIC);
  const rows: { e: CoreEvidence; spec: Spec }[] = [];
  const other: CoreEvidence[] = [];
  const levels: Record<string, unknown>[] = [];
  let pivots: Record<string, unknown>[] | null = null;
  let selection: Record<string, unknown> | null = null;
  let quote: Record<string, unknown> | null = null;
  let history: Record<string, unknown> | null = null;
  const mcPrice: Record<string, unknown> = {};
  const mcPnl: Record<string, unknown> = {};
  const ruleCodes: CoreEvidence[] = [];
  for (const e of items) {
    if (e.metric === 'TEC.pivots') { const p = parse(e.observedValue); if (Array.isArray(p)) { pivots = p as Record<string, unknown>[]; continue; } }
    if (/^TEC\.level\.\d+$/.test(e.metric)) { const p = parse(e.observedValue); if (p && typeof p === 'object') { levels.push(p as Record<string, unknown>); continue; } }
    if (e.metric === 'TEC.selection') { const p = parse(e.observedValue); if (p && typeof p === 'object') { selection = p as Record<string, unknown>; continue; } }
    if (e.metric === 'TEC.quote') { const p = parse(e.observedValue); if (p && typeof p === 'object') { quote = p as Record<string, unknown>; continue; } }
    if (e.metric === 'TEC.history') { const p = parse(e.observedValue); if (p && typeof p === 'object') { history = p as Record<string, unknown>; continue; } }
    if (/^TEC\.rule\./.test(e.metric)) { ruleCodes.push(e); continue; }
    let m: RegExpMatchArray | null;
    if ((m = e.metric.match(/^MC\.price\.(p\d+)$/))) { mcPrice[m[1]!] = e.observedValue; continue; }
    if ((m = e.metric.match(/^MC\.pnl\.(p\d+|mean|min|max)$/))) { mcPnl[m[1]!] = e.observedValue; continue; }
    if (AUDIT.test(e.metric)) continue;
    const spec = specOf(e.metric);
    if (spec) rows.push({ e, spec }); else other.push(e);
  }
  // Fila etiqueta/valor: la etiqueta ocupa el espacio flexible (≥ 40 %), el valor hasta el 60 % y ajusta en varias líneas;
  // los identificadores sin espacios se parten donde haga falta. Nada se recorta.
  const ROW = 'flex min-w-0 items-start justify-between gap-3 py-1.5';
  const LABEL = 'flex min-w-0 flex-1 basis-2/5 items-start gap-1.5';
  const VALUE = 'min-w-0 max-w-[60%] text-right text-ss-text [overflow-wrap:anywhere]';
  const groups: [Group, string][] = [['rule', 'Reglas evaluadas'], ['value', 'Valores'], ['provenance', 'Procedencia y fechas']];
  const row = ({ e, spec }: { e: CoreEvidence; spec: Spec }) => {
    const outcome = evidenceOutcome(e);
    const interp = e.interpretation && !/^(PASS|FAIL|UNAVAILABLE|DEGRADED)$/.test(e.interpretation) ? e.interpretation : null;
    return (
      <li key={e.metric} className={ROW} data-testid={`ev-${coreId}-${e.metric}`}>
        <span className={LABEL}>
          <span className="inline-flex w-3.5 shrink-0 justify-center"><OutcomeMark outcome={outcome} testId={`metric-outcome-${coreId}-${e.metric}`} /></span>
          <span className="min-w-0 text-ss-text [overflow-wrap:anywhere]" data-ev="label">{spec.label}</span>
          <InfoTip label={spec.label} criterion={formatThreshold(e.thresholdValue, spec.unit)} explanation={interp} />
        </span>
        <span className={`${VALUE} font-semibold tabular-nums`} data-ev="value">{formatValue(e.observedValue, spec.unit)}</span>
      </li>
    );
  };
  const hasRaw = evidence.length > 0;
  return (
    <div className="min-w-0 space-y-3 text-[11px]">
      {groups.map(([g, title]) => {
        const list = rows.filter((r) => r.spec.group === g);
        if (g === 'rule' && ruleCodes.length === 0 && list.length === 0) return null;
        if (g !== 'rule' && list.length === 0 && !(g === 'provenance' && (quote || history))) return null;
        return (
          <section key={g} className="min-w-0" aria-label={title}>
            <h6 className="mb-0.5 text-[10px] font-semibold uppercase tracking-wide text-ss-subtle">{title}</h6>
            <ul className="divide-y divide-ss-border/60">
              {g === 'rule' && ruleCodes.map((e) => (
                <li key={e.metric} className={ROW} data-testid={`ev-${coreId}-${e.metric}`}>
                  <span className={LABEL}>
                    <span className="inline-flex w-3.5 shrink-0 justify-center"><OutcomeMark outcome={evidenceOutcome(e)} testId={`metric-outcome-${coreId}-${e.metric}`} /></span>
                    <span className="min-w-0 text-ss-text">Regla técnica</span>
                    <InfoTip label="la regla técnica" criterion={String(e.thresholdValue)} explanation={null} />
                  </span>
                  <span className={VALUE}>{`Resultado: ${String(e.observedValue)}`}</span>
                </li>
              ))}
              {list.map(row)}
              {g === 'provenance' && quote && (
                <li className={ROW} data-testid={`ev-${coreId}-TEC.quote`}>
                  <span className="min-w-0 flex-1 basis-2/5 text-ss-text">Cotización usada</span>
                  <span className={`${VALUE} tabular-nums`}>{`${px(quote.spot)} · ${String(quote.source ?? '—')} · ${d(quote.observedAt)}`}</span>
                </li>
              )}
              {g === 'provenance' && history && (
                <li className={ROW} data-testid={`ev-${coreId}-TEC.history`}>
                  <span className="min-w-0 flex-1 basis-2/5 text-ss-text">Historial de precios</span>
                  <span className={VALUE}>{`${String(history.timeframe ?? '—')} · ${String(history.source ?? '—')} · ajuste ${String(history.priceAdjustment ?? '—')}`}</span>
                </li>
              )}
            </ul>
          </section>
        );
      })}

      {(levels.length > 0 || selection) && (
        <div className="space-y-2" data-testid={`ev-${coreId}-levels`}>
          {selection && (
            <p className="text-ss-text">{`Nivel seleccionado para la estrategia: soporte ${px(selection.support)} · resistencia ${px(selection.resistance)}`}{selection.support === null && selection.resistance === null ? ' (ningún nivel validado del lado correcto del precio)' : ''}</p>
          )}
          {levels.length > 0 && (
            <Table caption="Niveles de soporte y resistencia reconstruidos al corte"
              note="Detectado: primer pivote del nivel. Válido desde: segunda prueba confirmada. Disponible: cuando el nivel podía conocerse sin usar datos posteriores. Solo los validados cuentan para la regla."
              head={['Tipo', 'Precio', 'Rango', 'Pruebas', 'Detectado', 'Válido desde', 'Disponible', 'Validado', 'Última ruptura']}
              rows={levels.map((l) => [roleEs(l.role), px(l.price), `${px(l.lower)} – ${px(l.upper)}`, String(Array.isArray(l.touches) ? l.touches.length : '—'),
                d(l.anchorAt), d(l.validFrom), d(l.availableAt), l.validated === true ? 'Sí' : 'No', d(l.lastBreakAt)])} />
          )}
        </div>
      )}
      {pivots && (
        <details className="min-w-0" data-testid={`ev-${coreId}-pivots`}>
          <summary className="cursor-pointer text-ss-text">Pivotes históricos detectados ({pivots.length}) · no son niveles vigentes</summary>
          <div className="mt-1">
            <Table caption="Pivotes (origen y confirmación separados)" head={['Tipo', 'Precio', 'Origen', 'Confirmado']}
              rows={pivots.map((p) => [roleEs(p.role), px(p.price), d(p.originAt), d(p.confirmedAt)])} />
          </div>
        </details>
      )}
      {(Object.keys(mcPrice).length > 0 || Object.keys(mcPnl).length > 0) && (
        <div className="grid min-w-0 gap-2 sm:grid-cols-2" data-testid={`ev-${coreId}-mc`}>
          {Object.keys(mcPrice).length > 0 && (
            <Table caption="Precio terminal simulado (por acción)" head={['Percentil', 'Precio']}
              rows={Object.entries(mcPrice).map(([k, v]) => [k.toUpperCase(), formatValue(v, 'usd')])} />
          )}
          {Object.keys(mcPnl).length > 0 && (
            <Table caption="Resultado simulado total (P&L)" note="El mínimo es muestral, no un límite de pérdida garantizado."
              head={['Medida', 'P&L']}
              rows={Object.entries(mcPnl).map(([k, v]) => [({ mean: 'Media', min: 'Mínimo', max: 'Máximo' } as Record<string, string>)[k] ?? k.toUpperCase(), formatValue(v, 'usd')])} />
          )}
        </div>
      )}
      {other.length > 0 && (
        <details className="min-w-0" data-testid={`ev-${coreId}-other`}>
          <summary className="cursor-pointer text-ss-text">Otros datos técnicos ({other.length})</summary>
          <ul className="mt-1 divide-y divide-ss-border/60">
            {other.map((e) => (
              <li key={e.metric} className="min-w-0 py-1 [overflow-wrap:anywhere]">
                <span className="block text-ss-muted">{`${e.metric}: ${formatValue(e.observedValue, 'num4')}`}</span>
              </li>
            ))}
          </ul>
        </details>
      )}
      {hasRaw && (
        <details className="min-w-0" data-testid={`ev-${coreId}-raw`}>
          <summary className="cursor-pointer text-ss-subtle">Ver datos originales ({evidence.length})</summary>
          <ul className="mt-1 space-y-1.5 border-l-2 border-ss-border pl-2">
            {evidence.map((e) => (
              <li key={e.metric} className="min-w-0 space-y-0.5 [overflow-wrap:anywhere]">
                <span className="block font-medium text-ss-text"><ContainedText text={e.metric} label="Métrica" /></span>
                {typeof e.observedValue === 'string' && e.observedValue.length > 80
                  ? <span className="block text-ss-muted">Valor: <ContainedText text={e.observedValue} label={`Valor de ${e.metric.slice(0, 40)}`} /></span>
                  : <span className="block text-ss-muted">{`Valor: ${String(e.observedValue)}`}</span>}
                {String(e.thresholdValue).length > 80
                  ? <span className="block text-ss-subtle">Umbral: <ContainedText text={String(e.thresholdValue)} label="Umbral" /></span>
                  : <span className="block text-ss-subtle">{`Umbral: ${String(e.thresholdValue)}`}</span>}
                {e.interpretation && (e.interpretation.length > 240
                  ? <span className="block text-ss-subtle">Interpretación: <ContainedText text={e.interpretation} label="Interpretación" /></span>
                  : <span className="block text-ss-subtle">{`Interpretación: ${e.interpretation}`}</span>)}
              </li>
            ))}
          </ul>
        </details>
      )}
    </div>
  );
};
