import { useAccountAnalysisInputs } from './accountAnalysisInputs';
import React, { useCallback, useEffect, useLayoutEffect, useMemo, useReducer, useRef, useState } from 'react';
import type { CoreId, CoreStrategy } from '@sixseven/contracts';
import { useApp } from '../../context/AppContext';
import { Badge } from '../../components/Badge';
import { Button } from '../../components/Button';
import { IconAlert, IconInfo } from '../../components/icons';
import type { ICoreEvaluationProvider } from '../confluence/coreProvider';
import { createBrowserProvider } from '../confluence/workerPlugins';
import { CORE_IDS, CORE_LABELS, MAX_CORE_WEIGHT } from '../confluence/confluenceTypes';
import { useCoreThresholds } from '../confluence/CoreThresholdsContext';
import { ConfigureCoreButton } from '../confluence/CoreThresholdsDialog';
import { sameThresholdConfig, type CoreThresholdConfig } from '../confluence/coreThresholds';
import { chainStateOf, loadMarketBundle, type ChainStateView } from './marketLoader';
import { supplementaryFromFeeds } from './feedAdapter';
import { DEFAULT_SELECTION, TOP_N_OPTIONS, rankOpportunities, sameSelection, type CoreSelection, type RankedRow, type TopN } from './ranking';
import { useMediaQuery } from '../../components/auth/LoginVisual';
import { runMonteCarloStage, runStagedScan, scanReducer, type ScanDeps } from './scanEngine';
import {
  DEFAULT_FILTERS,
  INITIAL_SCAN_STATE,
  LIQUID_UNIVERSE,
  DIVIDEND_DEFENSIVE_UNIVERSE,
  GROWTH_TECH_UNIVERSE,
  MAX_SYMBOLS_PER_BLOCK,
  type MarketBundle,
  type Opportunity,
  type ScreenerFilters,
  type SortKey,
} from './screenerTypes';
import { deleteWatchlist, loadWatchlists, normalizeSymbols, saveWatchlist, type Watchlist } from './watchlistStore';

export interface OpportunityScreenerMode1Props {
  /** Abre el análisis detallado (Modo 2) con la MISMA selección de cores y pesos del ranking. */
  onSelectOpportunity?: (opportunity: Opportunity, selection: CoreSelection) => void;
  /** Inyectables para pruebas. */
  provider?: ICoreEvaluationProvider;
  loadMarket?: (symbol: string) => Promise<MarketBundle>;
  accountBySymbol?: ScanDeps['accountBySymbol'];
  strategyObservationsBySymbol?: ScanDeps['strategyObservationsBySymbol'];
  now?: () => string;
  asOf?: string;
  /** Preferencia de la persona sobre Estrategia propia al volver de otra pantalla (rev. 9); sin ella, seleccionada. */
  initialOwnEnabled?: boolean;
  /** Informa cada cambio de la casilla para conservarlo al cambiar de pantalla. */
  onOwnEnabledChange?: (enabled: boolean) => void;
}

const SORT_LABELS: Record<SortKey, string> = {
  confluence: 'Confluencia %',
  premium: 'Prima neta',
  roc: 'RoC anualizado',
  pop: 'PoP % (Monte Carlo)',
  favorable: 'Proporción de cores favorables',
  iv: 'Volatilidad implícita',
  dte: 'Días al vencimiento',
};

/** «Estrategia propia» es opcional en Modo 1: parte seleccionada como cualquier otro core y la persona puede desmarcarla (rev. 9). */
const OWN: CoreId = 'ESTRATEGIA_PROPIA';
/** Ancho a partir del cual los resultados se muestran en tabla (por debajo, tarjetas con los mismos datos). */
export const TABLE_QUERY = '(min-width: 1024px)';
const defaultProvider = createBrowserProvider();
const yieldToUi = () => new Promise<void>((resolve) => setTimeout(resolve, 0));
const CHAIN_STATES: readonly ChainStateView['state'][] = ['COMPLETE', 'INCOMPLETE', 'UNKNOWN', 'UNAVAILABLE'];
const CHAIN_STATE_PLURAL: Record<ChainStateView['state'], string> = {
  COMPLETE: 'completas', INCOMPLETE: 'incompletas', UNKNOWN: 'de cobertura desconocida', UNAVAILABLE: 'no disponibles',
};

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

export const OpportunityScreenerMode1: React.FC<OpportunityScreenerMode1Props> = ({
  onSelectOpportunity,
  provider = defaultProvider,
  loadMarket,
  accountBySymbol,
  strategyObservationsBySymbol,
  now,
  asOf,
  initialOwnEnabled,
  onOwnEnabledChange,
}) => {
  const { api } = useApp();
  const accountInputs = useAccountAnalysisInputs({ now });
  const [scan, dispatch] = useReducer(scanReducer, INITIAL_SCAN_STATE);
  // Sin filtro de rendimiento anual mínimo en Modo 1: 0 lo desactiva en el ranking (no se conserva el 15 % oculto).
  // El RoC anualizado se sigue calculando y mostrando, y el orden por RoC sigue disponible.
  const [filters, setFilters] = useState<ScreenerFilters>({ ...DEFAULT_FILTERS, minAnnualizedPct: 0 });
  const [sortKey, setSortKey] = useState<SortKey>('confluence');
  const [opportunities, setOpportunities] = useState<Opportunity[]>([]);
  // [M1UX-05] (rev. 9) Estrategia propia parte seleccionada junto con los demás cores; la persona puede desmarcarla y se respeta.
  const [selection, setSelection] = useState<CoreSelection>(() => ({
    enabled: DEFAULT_SELECTION.enabled.filter((id) => id !== OWN || initialOwnEnabled !== false), weights: {},
  }));
  // «Estrategia propia · Opcional»: panel desplegable con qué evalúa y qué queda pendiente de EP-10.
  const [ownOpen, setOwnOpen] = useState(false);
  const [scanSelection, setScanSelection] = useState<CoreSelection | null>(null);
  const [topN, setTopN] = useState<TopN>(5);
  // Top vigente al iniciar el escaneo: define cuántos finalistas de Monte Carlo se simulan.
  const [scanTopN, setScanTopN] = useState<TopN | null>(null);
  const [completing, setCompleting] = useState<{ done: number; total: number } | null>(null);
  const [completeError, setCompleteError] = useState<string | null>(null);
  const [skipped, setSkipped] = useState<{ symbol: string; reason: string }[]>([]);
  const [watchlists, setWatchlists] = useState<Watchlist[]>(() => loadWatchlists());
  const [universe, setUniverse] = useState<string>('__LIQUID__');
  const [wlName, setWlName] = useState('');
  const [wlSymbols, setWlSymbols] = useState('');
  const [wlMessage, setWlMessage] = useState<string | null>(null);
  const abortRef = useRef<AbortController | null>(null);
  // Estado de la cadena por símbolo, tomado del bundle que carga cada modo; no entra en la confluencia ni en el ranking.
  const [chainStates, setChainStates] = useState<Record<string, ChainStateView>>({});
  // Símbolos que exceden el límite operativo por bloque: se escanean solo cuando el usuario inicia el bloque siguiente.
  const [pending, setPending] = useState<string[]>([]);
  const blockParams = useRef<{ selection: CoreSelection; topN: TopN; filters: ScreenerFilters; assumptions: typeof accountInputs.assumptions;
    coreConfig: CoreThresholdConfig | undefined } | null>(null);
  // [UMB-ED-06]: umbrales compartidos; se fijan en `blockParams` al iniciar el escaneo y valen para todas sus etapas.
  const thresholds = useCoreThresholds();
  const thresholdsRef = useRef(thresholds);
  thresholdsRef.current = thresholds;
  const [scanCoreConfig, setScanCoreConfig] = useState<CoreThresholdConfig | undefined | null>(null);

  // Un cambio de la evidencia recibida invalida las oportunidades de la cuenta/corte anterior.
  const priorEvidence = useRef({ accountBySymbol, strategyObservationsBySymbol, asOf, inputs: accountInputs.identity });
  useEffect(() => {
    const prior = priorEvidence.current;
    priorEvidence.current = { accountBySymbol, strategyObservationsBySymbol, asOf, inputs: accountInputs.identity };
    if (prior.accountBySymbol === accountBySymbol && prior.strategyObservationsBySymbol === strategyObservationsBySymbol && prior.asOf === asOf && prior.inputs === accountInputs.identity) return;
    abortRef.current?.abort();
    abortRef.current = null;
    setOpportunities([]);
    setSkipped([]);
    setScanSelection(null);
    setScanCoreConfig(null);
    setPending([]);
    blockParams.current = null;
    dispatch({ type: 'RESET' });
  }, [accountBySymbol, strategyObservationsBySymbol, asOf, accountInputs.identity]);

  useEffect(() => () => { abortRef.current?.abort(); abortRef.current = null; }, []);

  const symbols = useMemo(() => {
    if (universe === '__LIQUID__') return [...LIQUID_UNIVERSE];
    if (universe === '__DIVIDEND__') return [...DIVIDEND_DEFENSIVE_UNIVERSE];
    if (universe === '__TECH__') return [...GROWTH_TECH_UNIVERSE];
    return watchlists.find((w) => w.name === universe)?.symbols ?? [];
  }, [universe, watchlists]);
  // Los pendientes pertenecen al universo con que se inició el escaneo: al cambiarlo dejan de ofrecerse.
  useEffect(() => { setPending([]); }, [symbols]);

  // Un bloque procesa como máximo MAX_SYMBOLS_PER_BLOCK símbolos. `fresh` = escaneo nuevo; si no, continúa con los
  // pendientes usando la selección, el Top y los filtros con que se inició, y acumula sus resultados.
  const runBlock = useCallback(async (queue: readonly string[], fresh: boolean) => {
    abortRef.current?.abort();
    const controller = new AbortController();
    abortRef.current = controller;
    if (fresh || !blockParams.current) blockParams.current = { selection, topN, filters, assumptions: accountInputs.assumptions, coreConfig: thresholdsRef.current.config };
    const params = blockParams.current;
    const unique = [...new Set(queue.map((s) => s.trim().toUpperCase()).filter(Boolean))];
    const block = unique.slice(0, MAX_SYMBOLS_PER_BLOCK);
    if (fresh) {
      setOpportunities([]);
      setSkipped([]);
      setChainStates({});
    }
    setPending(unique.slice(MAX_SYMBOLS_PER_BLOCK));
    const scanned = params.selection;
    setScanSelection(scanned);
    setScanCoreConfig(params.coreConfig);
    setScanTopN(params.topN);
    setCompleteError(null);
    const loader = loadMarket ?? ((s: string) => loadMarketBundle(api, s, () => new Date().toISOString()));
    const seen: Record<string, ChainStateView> = {};
    const loadedAccounts = new Map<string, import('../confluence/coreProvider').AccountEvidence | null>();
    const tracked = async (s: string) => {
      const [bundle, read] = await Promise.all([
        loader(s),
        scanned.enabled.includes('ESTRATEGIA_PROPIA') && !accountBySymbol ? accountInputs.load(s) : Promise.resolve(null),
      ]);
      loadedAccounts.set(s.toUpperCase(), read?.evidence ?? null);
      const view = chainStateOf(bundle);
      if (view) seen[bundle.symbol.trim().toUpperCase()] = view;
      return bundle;
    };
    const out = await runStagedScan(block, params.filters.strategy, params.filters, {
      loadMarket: tracked,
      provider,
      selection: scanned,
      maxFinalists: params.topN,
      accountBySymbol: accountBySymbol ?? ((symbol: string) => loadedAccounts.get(symbol.toUpperCase()) ?? null),
      assumptions: params.assumptions,
      ...(params.coreConfig ? { coreConfig: params.coreConfig } : {}),
      strategyObservationsBySymbol: strategyObservationsBySymbol ?? accountInputs.observations,
      ...(now ? { now } : {}),
      ...(asOf ? { asOf } : {}),
      loadSupplementary: async (symbol, contract, spot) => {
        let feedError: unknown;
        const feeds = await api.getCoreFeeds?.(symbol, contract?.expirationDate, spot, contract?.symbol).catch((e: unknown) => { feedError = e; return null; }) ?? null;
        return supplementaryFromFeeds(feeds, feedError);
      },
      yieldToUi,
      signal: controller.signal,
    }, (action) => { if (abortRef.current === controller) dispatch(action); });
    if (abortRef.current !== controller) return;
    setOpportunities((prev) => (fresh ? out.opportunities : [...prev, ...out.opportunities]));
    setSkipped((prev) => (fresh ? out.skipped : [...prev, ...out.skipped]));
    setChainStates((prev) => ({ ...(fresh ? {} : prev), ...seen }));
  }, [accountBySymbol, api, asOf, filters, loadMarket, now, provider, selection, strategyObservationsBySymbol, topN, accountInputs.load, accountInputs.observations, accountInputs.assumptions]);
  const start = useCallback(() => runBlock(symbols, true), [runBlock, symbols]);
  const continueScan = useCallback(() => runBlock(pending, false), [runBlock, pending]);

  // El ranking se RECALCULA con la selección vigente a partir de los resultados ya evaluados (mismo motor de
  // confluencia que el Modo 2). Lo que no se evaluó se declara «pendiente»; nunca se presenta como evaluación nueva.
  const ranking = useMemo(() => rankOpportunities(opportunities, selection, sortKey, filters), [opportunities, selection, sortKey, filters]);
  const visible = useMemo(() => ranking.ranked.slice(0, topN), [ranking, topN]);
  const selectionChanged = scanSelection !== null && !sameSelection(scanSelection, selection);
  // [UMB-ED-07]: los umbrales guardados difieren de los usados en el último escaneo.
  const thresholdsChanged = scanCoreConfig !== null && !sameThresholdConfig(scanCoreConfig, thresholds.config);
  // Empresas visibles sin simulación Monte Carlo (p. ej. al ampliar de Top 5 a Top 10): no cuentan como evaluadas.
  const mcSelected = selection.enabled.includes('MONTE_CARLO');
  const pendingMc = useMemo(() => (mcSelected && scan.status === 'COMPLETE' ? visible.filter((r) => !r.opportunity.finalist).map((r) => r.opportunity) : []), [mcSelected, scan.status, visible]);
  const completePending = useCallback(async () => {
    const controller = new AbortController();
    abortRef.current = controller;
    const targets = pendingMc;
    setCompleteError(null);
    setCompleting({ done: 0, total: targets.length });
    try {
      const coreConfig = blockParams.current ? blockParams.current.coreConfig : thresholdsRef.current.config;
      await runMonteCarloStage(targets, filters.strategy, selection, { provider, signal: controller.signal, yieldToUi, assumptions: blockParams.current?.assumptions ?? accountInputs.assumptions,
        ...(coreConfig ? { coreConfig } : {}) }, (done) => setCompleting({ done, total: targets.length }));
    } catch (e) {
      setCompleteError(e instanceof Error ? e.message : String(e));
    }
    setOpportunities((prev) => [...prev]);
    setCompleting(null);
  }, [pendingMc, filters.strategy, selection, provider, accountInputs.assumptions]);

  const ownEnabled = selection.enabled.includes(OWN);
  useEffect(() => { onOwnEnabledChange?.(ownEnabled); }, [ownEnabled]); // eslint-disable-line react-hooks/exhaustive-deps

  const toggleCore = (id: CoreId) => setSelection((prev) => ({
    ...prev,
    enabled: prev.enabled.includes(id) ? prev.enabled.filter((c) => c !== id) : CORE_IDS.filter((c) => c === id || prev.enabled.includes(c)),
  }));
  const setWeight = (id: CoreId, raw: string) => {
    const v = Number(raw);
    setSelection((prev) => ({ ...prev, weights: { ...prev.weights, [id]: Number.isFinite(v) ? Math.min(MAX_CORE_WEIGHT, Math.max(0, v)) : 1 } }));
  };

  const onSaveWatchlist = () => {
    const res = saveWatchlist(wlName, normalizeSymbols(wlSymbols));
    setWatchlists(res.watchlists);
    setWlMessage(res.ok ? `Watchlist «${wlName.trim()}» guardada.` : res.reason ?? 'No se pudo guardar.');
    if (res.ok) {
      setUniverse(wlName.trim());
      setWlName('');
      setWlSymbols('');
    }
  };

  const chainCounts = useMemo(() => {
    const counts: Record<ChainStateView['state'], number> = { COMPLETE: 0, INCOMPLETE: 0, UNKNOWN: 0, UNAVAILABLE: 0 };
    for (const v of Object.values(chainStates)) counts[v.state] += 1;
    return counts;
  }, [chainStates]);
  const provisionalCount = useMemo(() => opportunities.filter((o) => chainStates[o.symbol]?.provisional).length, [opportunities, chainStates]);
  const partialChains = chainCounts.INCOMPLETE + chainCounts.UNKNOWN;
  const quotaRetryAt = useMemo(() => Object.values(chainStates).map((v) => v.retryAt).filter((t): t is string => t !== null).sort().at(-1) ?? null, [chainStates]);

  // Selector de universo: se oculta si solo ofrece una opción real (se cuentan las opciones que pinta el bloque
  // reservado por #171, sin editarlo). El valor y la lógica del universo no cambian; reaparece si hay alternativas.
  const universeRef = useRef<HTMLDivElement | null>(null);
  const [universeChoices, setUniverseChoices] = useState(2);
  useLayoutEffect(() => {
    const n = universeRef.current?.querySelector('select')?.options.length ?? 0;
    if (n !== universeChoices) setUniverseChoices(n);
  });
  // Escritorio ancho: tabla; tableta y móvil: tarjetas. Sin matchMedia (pruebas) se usa la tabla.
  const isDesktop = useMediaQuery(TABLE_QUERY, true);
  const progressPct = scan.total > 0 ? Math.round((scan.scanned / scan.total) * 100) : 0;
  const scanning = scan.status === 'SCANNING';

  // M1UX-03: estado legible a partir del estado vigente del escaneo (sin estados nuevos en el motor).
  const notExhaustive = partialChains > 0 || quotaRetryAt !== null || pending.length > 0;
  const stateView: { title: string; detail: string; tone: 'neutral' | 'brand' | 'gain' | 'warning' | 'error' } =
    scan.status === 'IDLE' ? { title: 'Sin búsqueda', detail: 'Configura la búsqueda y pulsa «Iniciar escaneo». Todavía no hay resultados.', tone: 'neutral' }
      : scan.status === 'SCANNING' ? { title: 'Buscando oportunidades', detail: scan.eligible > 0 ? 'Los resultados que aparecen son provisionales hasta que termine la búsqueda.' : 'Procesando el universo elegido.', tone: 'brand' }
        : scan.status === 'ERROR' ? { title: 'La búsqueda falló', detail: 'Se muestra la causa recibida. Los resultados anteriores no se dan por definitivos.', tone: 'error' }
          : visible.length === 0
            ? { title: 'Búsqueda terminada sin oportunidades', detail: notExhaustive ? 'La cobertura fue parcial: la ausencia de oportunidades no es una conclusión exhaustiva.' : 'Ninguna empresa cumple los filtros con los cores seleccionados.', tone: notExhaustive ? 'warning' : 'neutral' }
            : notExhaustive
              ? { title: 'Resultados provisionales', detail: 'La búsqueda terminó con cobertura parcial, cuota o símbolos pendientes. Revisa los avisos.', tone: 'warning' }
              : { title: 'Búsqueda terminada', detail: `${visible.length} ${visible.length === 1 ? 'oportunidad mostrada' : 'oportunidades mostradas'} en el orden vigente.`, tone: 'gain' };
  const enabledCount = selection.enabled.length;
  const analyze = (o: Opportunity) => onSelectOpportunity?.(o, selection);

  return (
    <section className="min-w-0 space-y-5" aria-label="Buscar oportunidades" data-testid="mode1">
      <ModeIntro mode="Modo 1" title="Buscar oportunidades"
        text="Encuentra oportunidades de Covered Call o Cash-Secured Put en el universo que elijas, según tus criterios. Filtra los resultados y abre un candidato en Modo 2 para analizarlo con más detalle."
        steps={['Configura', 'Busca', 'Analiza candidatos']} />

      {/* Paso 1 · Configura la búsqueda (M1UX-01) */}
      <section aria-labelledby="m1-config" className="min-w-0 space-y-3 rounded-lg border border-ss-border bg-ss-panel p-4">
        <h3 id="m1-config" className="flex items-center gap-2 text-sm font-semibold text-ss-text">
          <span aria-hidden className="flex h-5 w-5 items-center justify-center rounded-full bg-ss-brand text-[11px] font-bold text-ss-onBrand">1</span>
          Configura la búsqueda
        </h3>
        {accountInputs.renderControls(filters.strategy, 'assumptions')}
        <div className={`grid min-w-0 grid-cols-1 gap-3 text-xs ${universeChoices > 1 ? 'sm:grid-cols-2 lg:grid-cols-[minmax(0,1fr)_minmax(0,2fr)]' : 'sm:max-w-xs'}`}>
          <label className="flex min-w-0 flex-col gap-1">
            <span className="font-medium text-ss-muted">Estrategia</span>
            <select aria-label="Estrategia" className="min-w-0 rounded border border-ss-border bg-ss-bg px-2 py-1.5 text-ss-text" value={filters.strategy}
              onChange={(e) => setFilters({ ...filters, strategy: e.target.value as CoreStrategy })}>
              <option value="CASH_SECURED_PUT">Cash-Secured Put</option>
              <option value="COVERED_CALL">Covered Call</option>
            </select>
          </label>
          <div ref={universeRef} hidden={universeChoices <= 1} className="min-w-0 space-y-1 [&_select]:w-full [&_select]:min-w-0 [&_select]:py-1.5 [&_select]:text-ss-text [&_label]:min-w-0" data-testid="universe-question">
            <p className="font-semibold text-ss-text">¿En qué empresas quieres buscar?</p>
            <p className="text-[11px] text-ss-muted">Selecciona el conjunto de activos que SIXSEVEN revisará para encontrar oportunidades. Los filtros y «Mostrar» se aplican después, sobre ese conjunto.</p>
        <label className="flex flex-col gap-1">
          <span className="text-ss-muted">Universo</span>
          <select aria-label="Universo" className="rounded border border-ss-border bg-ss-bg px-2 py-1" value={universe} onChange={(e) => setUniverse(e.target.value)}>
            <option value="__LIQUID__">Universo líquido (ETFs Tier 1 + mega-caps, {LIQUID_UNIVERSE.length})</option>
            <option value="__DIVIDEND__">Universo defensivo y dividendos (Blue Chips, {DIVIDEND_DEFENSIVE_UNIVERSE.length})</option>
            <option value="__TECH__">Universo tecnología y crecimiento (Tech leaders, {GROWTH_TECH_UNIVERSE.length})</option>
            {watchlists.map((w) => <option key={w.name} value={w.name}>Watchlist: {w.name} ({w.symbols.length})</option>)}
          </select>
        </label>
          </div>
        </div>

        <fieldset className="min-w-0 rounded border border-ss-border/70 p-3 text-xs">
          <legend className="px-1 font-medium text-ss-muted">Filtros y orden</legend>
          <div className="grid min-w-0 grid-cols-1 gap-3 sm:grid-cols-3">
            <label className="flex min-w-0 flex-col gap-1">
              <span className="text-ss-muted">Confluencia mínima %</span>
              <input aria-label="Confluencia mínima" type="number" min={0} max={100} className="w-full min-w-0 rounded border border-ss-border bg-ss-bg px-2 py-1.5 tabular-nums text-ss-text"
                value={filters.minConfluencePct} onChange={(e) => setFilters({ ...filters, minConfluencePct: Number(e.target.value) })} />
            </label>
            <label className="flex min-w-0 flex-col gap-1">
              <span className="text-ss-muted">Mostrar</span>
              <select aria-label="Mostrar" className="w-full min-w-0 rounded border border-ss-border bg-ss-bg px-2 py-1.5 text-ss-text" value={topN} onChange={(e) => setTopN(Number(e.target.value) as TopN)}>
                {TOP_N_OPTIONS.map((n) => <option key={n} value={n}>Mejores {n} empresas</option>)}
              </select>
            </label>
            <label className="flex min-w-0 flex-col gap-1">
              <span className="text-ss-muted">Ordenar por</span>
              <select aria-label="Ordenar por" className="w-full min-w-0 rounded border border-ss-border bg-ss-bg px-2 py-1.5 text-ss-text" value={sortKey} onChange={(e) => setSortKey(e.target.value as SortKey)}>
                {(Object.keys(SORT_LABELS) as SortKey[]).map((k) => <option key={k} value={k}>{SORT_LABELS[k]}</option>)}
              </select>
            </label>
          </div>
        </fieldset>

        <div className="min-w-0 rounded border border-ss-border/70 text-xs" data-testid="core-selector">
          <details>
            <summary className="flex cursor-pointer flex-wrap items-center justify-between gap-2 px-3 py-2 font-medium text-ss-text">
              <span>Análisis que participan (cores)</span>
              <span className="tabular-nums text-ss-muted" data-testid="cores-enabled-count">{enabledCount} de {CORE_IDS.length} habilitados · editar pesos</span>
            </summary>
            <div className="space-y-2 border-t border-ss-border/70 p-3">
              <ul className="grid gap-2 sm:grid-cols-2 lg:grid-cols-3">
                {CORE_IDS.map((id) => (
                  <li key={id} className="flex min-w-0 items-center justify-between gap-2" data-testid={`core-${id}`}>
                    <label className="flex min-w-0 items-center gap-2">
                      <input type="checkbox" checked={selection.enabled.includes(id)} onChange={() => toggleCore(id)} aria-label={`Incluir ${CORE_LABELS[id]}`} />
                      <span className="truncate">{CORE_LABELS[id]}</span>
                    </label>
                    <span className="flex shrink-0 items-center gap-1"><ConfigureCoreButton coreId={id} thresholds={thresholds} /></span>
                    <label className="flex shrink-0 items-center gap-1">
                      <span className="text-ss-muted">Peso</span>
                      <input type="number" min={0} max={MAX_CORE_WEIGHT} step={0.5} value={selection.weights[id] ?? 1} onChange={(e) => setWeight(id, e.target.value)}
                        aria-label={`Peso ${CORE_LABELS[id]}`} disabled={!selection.enabled.includes(id)} className="w-16 rounded border border-ss-border bg-ss-bg px-1 py-0.5 tabular-nums" />
                    </label>
                  </li>
                ))}
              </ul>
              <p className="text-ss-subtle">Un core desactivado no participa ni se cuenta. Un core activado sin datos suficientes se cuenta como «sin datos» y no aporta peso. Sin ningún core evaluable la empresa queda «no evaluable» (no se muestra una puntuación).</p>
            </div>
          </details>
          {(selection.enabled.length === 0 || selectionChanged || thresholdsChanged) && (
            <div className="space-y-1 border-t border-ss-border/70 px-3 py-2">
              {selection.enabled.length === 0 && (
                <p role="status" className="text-ss-warning tabular-nums" data-testid="zero-cores-notice">
                  Elige al menos un análisis para evaluar oportunidades (sin cores seleccionados la evaluación queda no evaluable).
                </p>
              )}
              {thresholdsChanged && (
                <p role="status" className="text-ss-warning tabular-nums" data-testid="thresholds-changed">
                  La configuración de umbrales cambió después del último escaneo: los resultados mostrados usan la anterior. Vuelve a escanear para aplicarla.
                </p>
              )}
              {selectionChanged && (
                <p role="status" className="text-ss-warning tabular-nums" data-testid="selection-changed">
                  La selección cambió después del último escaneo: el ranking se recalculó con los resultados existentes.
                  {ranking.pendingCores.length > 0 ? ` Sin evaluar todavía: ${ranking.pendingCores.map((c) => CORE_LABELS[c]).join(', ')}; ejecute de nuevo el escaneo.` : ''}
                </p>
              )}
            </div>
          )}
        </div>
        <details className="min-w-0 rounded border border-ss-border/70 text-xs" data-testid="own-strategy-panel" open={ownOpen}
          onToggle={(e) => setOwnOpen((e.currentTarget as HTMLDetailsElement).open)}>
          <summary className="flex cursor-pointer flex-wrap items-center justify-between gap-2 px-3 py-2">
            <span className="font-semibold text-ss-text">Estrategia propia · Opcional</span>
            <Badge size="sm" variant={ownEnabled ? 'brand' : 'outline'}>{ownEnabled ? 'Habilitada' : 'No participa'}</Badge>
          </summary>
          <div className="min-w-0 space-y-3 border-t border-ss-border/70 p-3">
            <p className="text-ss-text">Complementa el análisis con tus reglas. Puedes desmarcarla en la lista de análisis; no cambia el universo de empresas que se buscan.</p>
            {!ownEnabled && <p className="text-ss-muted" data-testid="own-strategy-off">Estrategia propia no participará en esta búsqueda.</p>}
            {accountInputs.renderOwnStatus({ strategy: filters.strategy })}
            <p className={`flex items-start gap-1.5 ${accountBySymbol || accountInputs.analysisAccountId ? 'text-ss-text' : 'text-ss-warning'}`} data-testid="own-strategy-account">
              {accountBySymbol || accountInputs.analysisAccountId
                ? <><IconInfo className="mt-0.5 h-3.5 w-3.5 shrink-0" />Cuenta de la sesión: {accountInputs.portfolioReader.label} (solo lectura al buscar).</>
                : <><IconAlert className="mt-0.5 h-3.5 w-3.5 shrink-0" />{accountInputs.portfolioReader.status === 'NO_READER'
                  ? `La cuenta de tu sesión (${accountInputs.portfolioReader.label}) no tiene lector de cartera: Estrategia propia quedará «sin datos» por efectivo y acciones.`
                  : accountInputs.portfolioReader.status === 'AMBIGUOUS'
                    ? 'La sesión no identifica cuál de tus cuentas usar: elígela en «Editar»; mientras tanto Estrategia propia quedará «sin datos».'
                    : 'Sin cuenta de la sesión con lector (Alpaca PAPER): Estrategia propia quedará «sin datos».'}</>}
            </p>
            <p className="flex items-start gap-1.5 text-ss-muted"><IconInfo className="mt-0.5 h-3.5 w-3.5 shrink-0" />
              {filters.strategy === 'CASH_SECURED_PUT'
                ? 'Se comprueba al buscar: efectivo verificado por el broker de tu sesión y un contrato de opción operable. Si faltan, el resultado será «sin datos», no una aprobación.'
                : 'Se comprueba al buscar: acciones libres y costo promedio de la cuenta de tu sesión, y un contrato de opción operable. Si faltan, el resultado será «sin datos», no una aprobación.'}
            </p>
          </div>
        </details>
      </section>

      {/* Paso 2 · Buscar (acción principal) y estado (M1UX-03) */}
      <section aria-labelledby="m1-search" className="min-w-0 space-y-3 rounded-lg border border-ss-brand/40 bg-ss-panel p-4 text-xs" data-testid="scan-status">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <h3 id="m1-search" className="flex items-center gap-2 text-sm font-semibold text-ss-text">
            <span aria-hidden className="flex h-5 w-5 items-center justify-center rounded-full bg-ss-brand text-[11px] font-bold text-ss-onBrand">2</span>
            Busca
          </h3>
          <div className="flex flex-wrap items-center gap-2">
            {(scanning || completing) && <Button variant="secondary" onClick={() => abortRef.current?.abort()}>Cancelar</Button>}
            <Button onClick={start} disabled={scanning || symbols.length === 0} isLoading={scanning} className="px-5">
              {scanning ? 'Escaneando…' : 'Iniciar escaneo'}
            </Button>
          </div>
        </div>
        <div className="flex min-w-0 flex-wrap items-center gap-2" aria-live="polite" data-testid="scan-state">
          <Badge variant={stateView.tone === 'error' ? 'error' : stateView.tone === 'gain' ? 'gain' : stateView.tone === 'brand' ? 'brand' : stateView.tone === 'warning' ? 'warning' : 'neutral'}>{stateView.title}</Badge>
          <span className="min-w-0 text-ss-muted">{stateView.detail}</span>
          <span className="ml-auto text-[10px] uppercase text-ss-subtle" title="Estado técnico del escaneo">{scan.status}</span>
        </div>
        <span className="block tabular-nums text-ss-muted" data-testid="scan-counters">
          Activos escaneados {scan.scanned}/{scan.total} · oportunidades elegibles {scan.eligible}
          {(scan.stage === 2 || scan.status === 'COMPLETE') && (scanSelection ?? selection).enabled.includes('MONTE_CARLO') ? ` · finalistas Monte Carlo ${scan.finalistsDone}/${scan.finalistsTotal}` : ''}
        </span>
        <div className="h-1.5 w-full overflow-hidden rounded bg-ss-bg" role="progressbar" aria-label="Progreso del escaneo" aria-valuemin={0} aria-valuemax={100} aria-valuenow={scan.status === 'COMPLETE' ? 100 : progressPct}>
          <div className="h-full bg-ss-brand transition-all" style={{ width: `${scan.status === 'COMPLETE' ? 100 : progressPct}%` }} />
        </div>
        {scan.status === 'ERROR' && <p role="alert" className="rounded border border-ss-error/40 bg-ss-error/10 px-2 py-1.5 text-ss-error tabular-nums [overflow-wrap:anywhere]">{scan.error}</p>}
        {Object.keys(chainStates).length > 0 && (
          <p className="tabular-nums text-ss-muted" data-testid="chain-coverage">
            Cadenas de opciones: {CHAIN_STATES.filter((st) => chainCounts[st] > 0).map((st) => `${chainCounts[st]} ${CHAIN_STATE_PLURAL[st]}`).join(' · ')}.
          </p>
        )}
        {partialChains > 0 && (
          <p className="text-ss-warning" data-testid="provisional-summary">
            {provisionalCount} {provisionalCount === 1 ? 'resultado provisional' : 'resultados provisionales'}: {partialChains} {partialChains === 1 ? 'cadena llegó parcial o con cobertura desconocida' : 'cadenas llegaron parciales o con cobertura desconocida'}. Este escaneo no es una búsqueda exhaustiva de contratos.
          </p>
        )}
        {quotaRetryAt && (
          <p role="status" className="text-ss-warning tabular-nums" data-testid="quota-notice">
            Proveedor bloqueado por cuota: no se le envían solicitudes hasta {quotaRetryAt}.
          </p>
        )}
        {pending.length > 0 && (
          <div className="flex flex-wrap items-center gap-2" data-testid="pending-symbols">
            <span className="min-w-0 [overflow-wrap:anywhere]">Pendientes de escanear (límite operativo de {MAX_SYMBOLS_PER_BLOCK} símbolos por bloque): <span className="tabular-nums">{pending.join(', ')}</span>.</span>
            <Button size="sm" variant="secondary" onClick={continueScan} disabled={scanning || completing !== null}>
              Escanear siguiente bloque ({Math.min(pending.length, MAX_SYMBOLS_PER_BLOCK)})
            </Button>
            <span className="text-ss-subtle">El bloque siguiente no empieza solo. El límite reduce el consumo por bloque; no garantiza evitar límites de tasa del proveedor.</span>
          </div>
        )}
      </section>

      {/* Paso 3 · Resultados: tabla en escritorio, tarjetas en móvil, misma colección y orden (M1UX-02) */}
      <section aria-labelledby="m1-results" className="min-w-0 space-y-3">
        <h3 id="m1-results" className="flex items-center gap-2 text-sm font-semibold text-ss-text">
          <span aria-hidden className="flex h-5 w-5 items-center justify-center rounded-full bg-ss-brand text-[11px] font-bold text-ss-onBrand">3</span>
          Analiza candidatos
          <span className="font-normal tabular-nums text-ss-muted">· {visible.length} de {ranking.ranked.length} evaluables</span>
        </h3>
        {isDesktop ? (
          <div className="max-w-full overflow-x-auto rounded-lg border border-ss-border bg-ss-panel" role="region" aria-label="Tabla de oportunidades" tabIndex={0}>
            <table className="w-full text-xs" data-testid="opportunity-table">
              <thead className="bg-ss-raised/50 text-left text-[11px] uppercase text-ss-muted">
                <tr>
                  {['#', 'Activo', 'Contrato', 'Strike · DTE', 'Delta · IV', 'Prima neta', 'RoC anual.', 'Confluencia', 'Cores', 'PoP', 'Datos', 'Etapa', 'Acción'].map((h) => <th key={h} scope="col" className="whitespace-nowrap px-2 py-2 font-semibold">{h}</th>)}
                </tr>
              </thead>
              <tbody>
                {visible.map((row, index) => {
                  const { opportunity: o, summary } = row;
                  return (
                    <tr key={o.id} className="cursor-pointer border-t border-ss-border align-top hover:bg-ss-raised/40" onClick={() => analyze(o)} data-testid={`row-${o.symbol}`}>
                      <td className="px-2 py-2 tabular-nums text-ss-muted" data-testid={`rank-${o.symbol}`}>{index + 1}</td>
                      <td className="whitespace-nowrap px-2 py-2 font-semibold text-ss-text">{o.symbol}{o.finalist && <span className="mt-0.5 block text-[10px] font-medium uppercase text-ss-brand">finalista MC</span>}</td>
                      <td className="whitespace-nowrap px-2 py-2 text-[11px] tabular-nums" data-testid={`contract-${o.symbol}`}>{o.optionSymbol ?? 'sin contrato operable'}</td>
                      <td className="whitespace-nowrap px-2 py-2 tabular-nums">{o.strike !== null ? `$${o.strike.toFixed(2)}` : '—'}<span className="block text-ss-muted">{o.dte !== null ? `${o.dte} días` : '—'}</span></td>
                      <td className="whitespace-nowrap px-2 py-2 tabular-nums">{o.delta !== null ? o.delta.toFixed(2) : '—'}<span className="block text-ss-muted">{o.iv !== null ? `${(o.iv * 100).toFixed(1)}%` : '—'}</span></td>
                      <td className="px-2 py-2 tabular-nums">{o.premiumNetUSD !== null ? `$${o.premiumNetUSD.toFixed(2)}` : '—'}</td>
                      <td className="px-2 py-2 tabular-nums">{o.rocAnnualizedPct !== null ? `${o.rocAnnualizedPct.toFixed(1)}%` : '—'}</td>
                      <td className="px-2 py-2 font-semibold tabular-nums text-ss-text" title={summary.label} data-testid={`confluence-${o.symbol}`}>{summary.confluencePct === null ? 'NO EVALUABLE' : `${summary.confluencePct.toFixed(1)}%`}</td>
                      <td className="w-24 px-2 py-2 tabular-nums" data-testid={`cores-${o.symbol}`} title={summary.label}>
                        <span className="block">{summary.favorableCount} fav. / {summary.evaluableCount} evaluables</span><span className="block text-ss-muted"> · {summary.neutralizedCount} sin datos</span>
                      </td>
                      <td className="px-2 py-2 tabular-nums" title={o.monteCarloStatus}>{o.popPct === null ? '—' : `${o.popPct.toFixed(1)}%`}</td>
                      <td className="px-2 py-2 text-[11px] tabular-nums text-ss-muted" data-testid={`data-${o.symbol}`}
                        title={`Corte de evaluación ${o.asOf}${o.contract ? ` · cotización del contrato: ${o.contract.source}, observada ${o.contract.observedAt ?? 'sin fecha'}` : ' · sin contrato'}`}>
                        <details onClick={(e) => e.stopPropagation()}>
                          <summary className="max-w-[6.5rem] cursor-pointer truncate">{o.spotSource}{o.contract && o.contract.source !== o.spotSource ? ` / ${o.contract.source}` : ''}</summary>
                          <div className="mt-1 w-56 space-y-0.5 [overflow-wrap:anywhere]">
                            <div>{o.spotSource} · spot {o.spotObservedAt}</div>
                            <div>{o.contract ? `opción ${o.contract.source} · ${o.contract.observedAt ?? 'sin fecha'}` : 'opción: sin contrato'}</div>
                            <div className="text-ss-subtle">corte {o.asOf}</div>
                          </div>
                        </details>
                      </td>
                      <td className="w-28 px-2 py-2" data-testid={`stage-${o.symbol}`}><StageBadges row={row} chain={chainStates[o.symbol]} /></td>
                      <td className="px-2 py-2">
                        <Button size="sm" variant="outline" onClick={(e) => { e.stopPropagation(); analyze(o); }} aria-label={`Analizar ${o.symbol} en Modo 2`}>Analizar</Button>
                      </td>
                    </tr>
                  );
                })}
                {visible.length === 0 && (
                  <tr><td colSpan={13} className="px-3 py-8 text-center text-ss-muted" data-testid="empty-table">
                    {scan.status === 'IDLE' ? 'Inicia un escaneo para ver oportunidades reales.' : scan.status === 'SCANNING' ? 'Buscando… las oportunidades aparecerán al terminar cada etapa.' : 'Ninguna oportunidad cumple los filtros.'}
                  </td></tr>
                )}
              </tbody>
            </table>
          </div>
        ) : (
          <ol className="min-w-0 space-y-3" data-testid="opportunity-cards" aria-label="Oportunidades">
            {visible.map((row, index) => (
              <OpportunityCard key={row.opportunity.id} row={row} rank={index + 1} chain={chainStates[row.opportunity.symbol]} onAnalyze={analyze} />
            ))}
            {visible.length === 0 && (
              <li className="rounded-lg border border-ss-border bg-ss-panel px-3 py-8 text-center text-xs text-ss-muted" data-testid="empty-table">
                {scan.status === 'IDLE' ? 'Inicia un escaneo para ver oportunidades reales.' : scan.status === 'SCANNING' ? 'Buscando… las oportunidades aparecerán al terminar cada etapa.' : 'Ninguna oportunidad cumple los filtros.'}
              </li>
            )}
          </ol>
        )}

        {mcSelected && scan.status === 'COMPLETE' && (
          <p className="text-xs tabular-nums text-ss-muted" data-testid="mc-coverage">
            Monte Carlo: {visible.length - pendingMc.length} de {visible.length} empresas mostradas simuladas
            {pendingMc.length > 0 ? ` · ${pendingMc.length} pendientes (preliminares)` : ''}
            {completing ? ` · completando ${completing.done}/${completing.total}` : ''}
          </p>
        )}
        {pendingMc.length > 0 && (
          <div className="flex flex-wrap items-center gap-2 text-xs" data-testid="mc-pending">
            <span className="text-ss-warning">El Top mostrado incluye empresas sin Monte Carlo: no son equivalentes a las completas.</span>
            <Button size="sm" variant="secondary" onClick={completePending} disabled={scanning || completing !== null}>Completar Monte Carlo pendiente</Button>
            <span className="text-ss-subtle">o ejecute un nuevo escaneo.</span>
          </div>
        )}
        {completeError && <p role="alert" className="text-xs text-ss-error tabular-nums">{completeError}</p>}
        {ranking.notEvaluable.length > 0 && (
          <p className="text-xs text-ss-muted" data-testid="not-evaluable">
            No evaluables con los cores seleccionados (excluidas del ranking): {ranking.notEvaluable.map((r) => r.opportunity.symbol).join(', ')}.
          </p>
        )}
        {skipped.length > 0 && (
          <details className="text-xs text-ss-muted" data-testid="skipped">
            <summary className="cursor-pointer">Activos omitidos ({skipped.length})</summary>
            <ul className="mt-1 list-disc pl-5 [overflow-wrap:anywhere]">
              {skipped.map((s) => {
                const view = chainStates[s.symbol];
                return (
                  <li key={s.symbol} data-testid={`skipped-${s.symbol}`}>
                    {s.symbol}: {s.reason}
                    {view && view.state !== 'COMPLETE' ? ` · ${view.label}${view.provisional ? ' (la búsqueda no fue exhaustiva)' : ''}: ${view.detail}` : ''}
                  </li>
                );
              })}
            </ul>
          </details>
        )}
        <details className="rounded-lg border border-ss-border/70 bg-ss-panel px-3 py-2 text-[11px] text-ss-subtle">
          <summary className="cursor-pointer font-medium text-ss-muted">Cómo se ordena y qué cubre la búsqueda</summary>
          <div className="mt-2 space-y-2">
      <p className="text-[11px] text-ss-subtle" data-testid="ranking-notes">
        Mejores {topN} de {ranking.ranked.length} empresas evaluables. Orden: filas completas con cobertura adecuada, luego baja cobertura, luego preliminares (no se mezcla una confluencia con Monte Carlo y otra sin él).
        PoP se calcula solo para las empresas simuladas con Monte Carlo (finalistas = Top pedido al iniciar el escaneo{scanTopN ? `: ${scanTopN}` : ''}); — = no simulado. La confluencia no es PoP.
        Preselección de finalistas: mayor confluencia de los demás cores y, en empate o si Monte Carlo es el único core seleccionado, mayor rendimiento anualizado.
        {ranking.ranked.length < topN ? ` Solo hay ${ranking.ranked.length} candidatos elegibles para el Top ${topN}; se muestra la cobertura obtenida.` : ''}
      </p>
      <p className="text-[11px] text-ss-subtle" data-testid="universe-note">
        Universo predeterminado: 12 símbolos líquidos (4 ETFs + 8 mega-caps). Universos predefinidos y watchlists acotados a ~10-12 símbolos para garantizar baja latencia y proteger límites de cuota de datos. El escaneo del S&amp;P 500 completo no está implementado; use una watchlist propia para otro conjunto. El ranking usa los candidatos preseleccionados por este escaneo (un contrato por empresa); no es una evaluación exhaustiva del mercado.
      </p>
          </div>
        </details>
      </section>

      <details className="min-w-0 rounded-lg border border-ss-border bg-ss-panel text-xs" data-testid="watchlists">
        <summary className="cursor-pointer px-3 py-2 font-semibold text-ss-text">Watchlists personalizadas <span className="font-normal text-ss-muted">({watchlists.length}) · universos propios para la búsqueda</span></summary>
        <div className="space-y-2 border-t border-ss-border/70 p-3">
          <div className="flex min-w-0 flex-wrap items-end gap-2">
            <input aria-label="Nombre de watchlist" placeholder="Nombre" className="min-w-0 rounded border border-ss-border bg-ss-bg px-2 py-1" value={wlName} onChange={(e) => setWlName(e.target.value)} />
            <input aria-label="Símbolos de watchlist" placeholder="AAPL, MSFT, SPY" className="min-w-0 flex-1 rounded border border-ss-border bg-ss-bg px-2 py-1 tabular-nums sm:min-w-[14rem]" value={wlSymbols} onChange={(e) => setWlSymbols(e.target.value)} />
            <Button size="sm" variant="secondary" onClick={onSaveWatchlist}>Guardar watchlist</Button>
          </div>
          {wlMessage && <p className="text-ss-muted" role="status">{wlMessage}</p>}
          <ul className="space-y-1">
            {watchlists.map((w) => (
              <li key={w.name} className="flex min-w-0 items-center justify-between gap-2">
                <span className="min-w-0 [overflow-wrap:anywhere]"><strong>{w.name}</strong> · <span className="tabular-nums">{w.symbols.join(', ')}</span></span>
                <Button size="sm" variant="ghost" onClick={() => { setWatchlists(deleteWatchlist(w.name)); if (universe === w.name) setUniverse('__LIQUID__'); }}>Eliminar</Button>
              </li>
            ))}
          </ul>
        </div>
      </details>
    </section>
  );
};

/** Etapa, cobertura y provisionalidad de una fila (mismos datos en tabla y tarjeta). */
const StageBadges: React.FC<{ row: RankedRow; chain?: ChainStateView }> = ({ row, chain }) => (
  <span className="inline-flex flex-wrap gap-1">
    {row.stage === 'COMPLETE' ? <Badge size="sm" variant="gain">completa</Badge>
      : <span title={`Falta evaluar: ${row.pendingCores.map((c) => CORE_LABELS[c]).join(', ')}`}><Badge size="sm" variant="warning">preliminar</Badge></span>}
    {row.lowCoverage && <span title="Menos de la mitad de los cores activados aportan datos"><Badge size="sm" variant="outline">baja cobertura</Badge></span>}
    {chain?.provisional && (
      <span title={chain.detail} data-testid={`coverage-${row.opportunity.symbol}`}>
        <Badge size="sm" variant="warning">provisional · {chain.label}</Badge>
      </span>
    )}
  </span>
);

/** Tarjeta móvil: métricas clave visibles; el resto, con procedencia, en un detalle accesible (sin depender de `title`). */
const OpportunityCard: React.FC<{ row: RankedRow; rank: number; chain?: ChainStateView; onAnalyze: (o: Opportunity) => void }> = ({ row, rank, chain, onAnalyze }) => {
  const { opportunity: o, summary } = row;
  const metric = (label: string, value: string) => (
    <div className="min-w-0"><dt className="text-[10px] uppercase tracking-wide text-ss-subtle">{label}</dt><dd className="font-semibold tabular-nums text-ss-text">{value}</dd></div>
  );
  return (
    <li className="min-w-0 rounded-lg border border-ss-border bg-ss-panel p-3 text-xs" data-testid={`card-${o.symbol}`}>
      <div className="flex min-w-0 items-start justify-between gap-2">
        <div className="min-w-0">
          <div className="flex flex-wrap items-center gap-1.5">
            <span className="tabular-nums text-ss-muted">#{rank}</span>
            <span className="text-sm font-bold text-ss-text">{o.symbol}</span>
            {o.finalist && <Badge size="sm" variant="brand">finalista MC</Badge>}
          </div>
          <p className="mt-0.5 text-[11px] tabular-nums text-ss-muted [overflow-wrap:anywhere]">{o.optionSymbol ?? 'sin contrato operable'}</p>
        </div>
        <div className="shrink-0 text-right">
          <div className="text-[10px] uppercase tracking-wide text-ss-subtle">Confluencia</div>
          <div className="text-base font-bold tabular-nums text-ss-text">{summary.confluencePct === null ? 'NO EVALUABLE' : `${summary.confluencePct.toFixed(1)}%`}</div>
        </div>
      </div>
      <div className="mt-2"><StageBadges row={row} chain={chain} /></div>
      <dl className="mt-2 grid grid-cols-3 gap-2">
        {metric('Strike', o.strike !== null ? `$${o.strike.toFixed(2)}` : '—')}
        {metric('DTE', o.dte !== null ? String(o.dte) : '—')}
        {metric('Prima neta', o.premiumNetUSD !== null ? `$${o.premiumNetUSD.toFixed(2)}` : '—')}
        {metric('RoC anual.', o.rocAnnualizedPct !== null ? `${o.rocAnnualizedPct.toFixed(1)}%` : '—')}
        {metric('PoP', o.popPct === null ? '—' : `${o.popPct.toFixed(1)}%`)}
        {metric('Cores fav.', `${summary.favorableCount}/${summary.evaluableCount}`)}
      </dl>
      <details className="mt-2 rounded border border-ss-border/70">
        <summary className="cursor-pointer px-2 py-1.5 text-ss-muted">Más métricas y procedencia</summary>
        <dl className="space-y-1 border-t border-ss-border/70 p-2 text-[11px] [overflow-wrap:anywhere]">
          <div><dt className="inline text-ss-subtle">Delta · IV: </dt><dd className="inline tabular-nums">{o.delta !== null ? o.delta.toFixed(2) : '—'} · {o.iv !== null ? `${(o.iv * 100).toFixed(1)}%` : '—'}</dd></div>
          <div><dt className="inline text-ss-subtle">Cores: </dt><dd className="inline tabular-nums">{summary.favorableCount} fav. / {summary.evaluableCount} evaluables · {summary.neutralizedCount} sin datos · {summary.label}</dd></div>
          <div><dt className="inline text-ss-subtle">Monte Carlo: </dt><dd className="inline">{o.monteCarloStatus}</dd></div>
          <div><dt className="inline text-ss-subtle">Spot: </dt><dd className="inline tabular-nums">{o.spotSource} · observado {o.spotObservedAt}</dd></div>
          <div><dt className="inline text-ss-subtle">Contrato: </dt><dd className="inline tabular-nums">{o.contract ? `${o.contract.source} · observado ${o.contract.observedAt ?? 'sin fecha'}` : 'sin contrato'}</dd></div>
          <div><dt className="inline text-ss-subtle">Corte: </dt><dd className="inline tabular-nums">{o.asOf}</dd></div>
          {chain && chain.state !== 'COMPLETE' && <div><dt className="inline text-ss-subtle">Cadena: </dt><dd className="inline">{chain.label}: {chain.detail}</dd></div>}
          {row.stage !== 'COMPLETE' && <div><dt className="inline text-ss-subtle">Falta evaluar: </dt><dd className="inline">{row.pendingCores.map((c) => CORE_LABELS[c]).join(', ')}</dd></div>}
        </dl>
      </details>
      <Button size="sm" variant="primary" className="mt-3 w-full justify-center" onClick={() => onAnalyze(o)} aria-label={`Analizar ${o.symbol} en Modo 2`}>Analizar</Button>
    </li>
  );
};
