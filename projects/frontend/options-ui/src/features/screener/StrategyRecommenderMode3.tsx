import React, { useEffect, useMemo, useRef, useState } from 'react';
import type { CoreId, CoreResultDTO, CoreStrategy, AnalyticalCoreId } from '@sixseven/contracts';
import { useApp } from '../../context/AppContext';
import { Badge } from '../../components/Badge';
import { Button } from '../../components/Button';
import { OrderPreviewModal, buildOccSymbol, type OrderPreviewParams } from './OrderPreviewModal';
import { CORE_IDS, CORE_LABELS, type ConfluenceSummary, type ConfluenceWeights } from '../confluence/confluenceTypes';
import { ConfluenceToggles } from '../confluence/ConfluenceToggles';
import { useCoreThresholds } from '../confluence/CoreThresholdsContext';
import { sameThresholdConfig, type CoreThresholdConfig } from '../confluence/coreThresholds';
import { CoreDiagnosisGrid } from './CoreDiagnosisCard';
import { computeConfluence } from '../confluence/confluenceAdapter';
import { createBrowserProvider } from '../confluence/workerPlugins';
import { loadMarketBundle } from './marketLoader';
import { daysToExpiration, evaluationCutoff, isOperableOptionRow, pickCandidate, toContractSnapshot } from './scanEngine';
import { supplementaryFromFeeds } from './feedAdapter';
import {
  buildDeterministicIaCoreFallbackLocal,
  type AccountEvidence,
  type AccountSnapshot,
  type CoreEvaluationRequest,
  type ICoreEvaluationProvider,
  type OptionContractSnapshot,
  type StrategyObservations,
} from '../confluence/coreProvider';
import { accountReadFailureText, declarationOnlyEvidence, fieldReasons, hasAnalysisReader, readAnalysisEvidence } from './accountAnalysisInputs';
import { strategyBandsFrom, type ChainRowInput, type MarketBundle, type Opportunity } from './screenerTypes';
import type { CoreSelection } from './ranking';
import {
  buildConnectedSnapshot,
  buildEducationalSnapshot,
  evaluateRecommendation,
  type CashResult,
  type PortfolioSnapshot,
  type PositionsResult,
} from './portfolioLogic';

type Source = 'CONNECTED_ACCOUNT' | 'EDUCATIONAL_SIMULATION';

const num = (v: string) => (v.trim() === '' ? Number.NaN : Number(v));
const defaultProvider = createBrowserProvider();

export interface StrategyRecommenderMode3Props {
  /** Cuentas a ofrecer en lugar de las del perfil (pruebas). */
  accountsOverride?: { id: string; alias: string; broker: string }[];
  /**
   * Evaluación analítica del Modo 1/2 (misma selección de cores), solo INFORMATIVA: no modifica la viabilidad de
   * CC/CSP, que depende únicamente de la cartera, las acciones y el colateral. No hay un segundo ranking en este modo.
   */
  analysisContext?: { opportunity: Opportunity; selection: CoreSelection } | null;
  /** Inyectables para evaluación autónoma de cores */
  provider?: ICoreEvaluationProvider;
  loadMarket?: (symbol: string) => Promise<MarketBundle>;
  initialEnabled?: readonly CoreId[];
  initialWeights?: ConfluenceWeights;
  now?: () => string;
  asOf?: string;
  account?: AccountSnapshot | null;
  accountEvidence?: AccountEvidence | null;
  strategyObservations?: StrategyObservations;
  /** Continuar desde la previsualización hacia el preflight y la confirmación del usuario (opcional; sin ella es solo lectura). */
  onContinueToOrder?: (params: OrderPreviewParams) => void;
}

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

export const StrategyRecommenderMode3: React.FC<StrategyRecommenderMode3Props> = ({
  accountsOverride,
  analysisContext = null,
  provider = defaultProvider,
  loadMarket,
  initialEnabled,
  initialWeights,
  now,
  asOf,
  account,
  accountEvidence,
  strategyObservations,
  onContinueToOrder,
}) => {
  const { api, userProfile, broker, sessionAccountId } = useApp();
  const accounts: { id: string; alias: string; broker: string }[] = accountsOverride ?? userProfile?.brokerAccounts ?? [];
  // [EPC-UI-03] (rev. 4) Cuenta de la sesión: la que identifica el login o, si no, la única del broker de la sesión.
  // ESTRATEGIA_PROPIA solo lee esa cuenta; elegir otra en Modo 3 no la sustituye en silencio.
  const sessionBrokerAccounts = broker ? accounts.filter((acc) => String(acc.broker) === String(broker)) : [];
  const sessionAccount = (sessionAccountId ? accounts.find((acc) => acc.id === sessionAccountId) : undefined)
    ?? (sessionBrokerAccounts.length === 1 ? sessionBrokerAccounts[0] : undefined);
  const [source, setSource] = useState<Source>('CONNECTED_ACCOUNT');
  const [accountId, setAccountId] = useState<string>(sessionAccount?.id ?? accounts[0]?.id ?? '');
  const [symbol, setSymbol] = useState(analysisContext?.opportunity.symbol ?? 'AAPL');
  const [expiration, setExpiration] = useState('');
  const [ccStrike, setCcStrike] = useState('');
  const [cspStrike, setCspStrike] = useState('');
  const [premium, setPremium] = useState('');
  const [shares, setShares] = useState('0');
  const [committed, setCommitted] = useState('0');
  const [avgCost, setAvgCost] = useState('');
  const [cash, setCash] = useState('0');
  const [snapshot, setSnapshot] = useState<PortfolioSnapshot | null>(null);
  const [loading, setLoading] = useState(false);
  const [previewOpen, setPreviewOpen] = useState(false);
  // [EPC-UI-03] Fechas originales: las entradas educativas se fechan al escribirlas (o al elegir la simulación);
  // nunca se usa el corte de evaluación como fecha de observación.
  const clock = now ?? (() => new Date().toISOString());
  const [eduInputAt, setEduInputAt] = useState<string | null>(null);

  // Selección y evaluación autónoma de cores en Modo 3
  const [enabledCores, setEnabledCores] = useState<ReadonlySet<CoreId>>(
    () => new Set(analysisContext?.selection.enabled ?? initialEnabled ?? CORE_IDS),
  );
  const [coreWeights, setCoreWeights] = useState<ConfluenceWeights>(
    () => ({ ...(analysisContext?.selection.weights ?? initialWeights ?? {}) }),
  );
  const [coreLoading, setCoreLoading] = useState(false);
  const [coreError, setCoreError] = useState<string | null>(null);
  const [showCoreConfig, setShowCoreConfig] = useState(false);
  const [autonomousResults, setAutonomousResults] = useState<{
    symbol: string;
    strategy: CoreStrategy;
    results: CoreResultDTO[];
    asOf: string;
    evaluatedContract?: OptionContractSnapshot | null;
    requestedFilterNotice?: string | null;
    /** Umbrales con que se calcularon `results` ([UMB-ED-07]). */
    coreConfig?: CoreThresholdConfig;
  } | null>(null);
  const thresholds = useCoreThresholds();
  const [inheritedDismissed, setInheritedDismissed] = useState(false);

  // Vigencia: cada evaluación toma un número; solo la vigente puede escribir el resultado o apagar `loading`.
  const requestSeq = useRef(0);
  const coreSeq = useRef(0);

  /** Modificar declaraciones de usuario o entradas de cuenta invalida la evaluación analítica vigente */
  const invalidateCores = () => {
    coreSeq.current += 1;
    iaSeq.current += 1;
    setAutonomousResults(null);
    setInheritedDismissed(true);
    setCoreError(null);
    setCoreLoading(false);
  };

  /** Cambiar cuenta, ticker u origen descarta el resultado, la previsualización y cualquier evaluación en curso. */
  const invalidate = () => {
    requestSeq.current += 1;
    coreSeq.current += 1;
    iaSeq.current += 1;
    setSnapshot(null);
    setLoading(false);
    setPreviewOpen(false);
    setAutonomousResults(null);
    setInheritedDismissed(true);
    setCoreError(null);
    setCoreLoading(false);
  };

  const weightsAndSelectionKey = useMemo(() => {
    return `${Array.from(enabledCores).sort().join(',')}:${JSON.stringify(coreWeights)}`;
  }, [enabledCores, coreWeights]);

  const prevWeightsAndSelectionKey = useRef(weightsAndSelectionKey);
  const iaSeq = useRef(0);

  useEffect(() => {
    if (prevWeightsAndSelectionKey.current === weightsAndSelectionKey) return;
    prevWeightsAndSelectionKey.current = weightsAndSelectionKey;

    const currentBase = autonomousResults
      ?? (!inheritedDismissed && analysisContext && analysisContext.opportunity.symbol.toUpperCase() === symbol.trim().toUpperCase()
        ? {
            symbol: analysisContext.opportunity.symbol,
            strategy: analysisContext.opportunity.strategy,
            results: analysisContext.opportunity.results,
            asOf: analysisContext.opportunity.asOf,
            evaluatedContract: analysisContext.opportunity.contract ?? null,
            requestedFilterNotice: null,
            ...(analysisContext.opportunity.coreConfig ? { coreConfig: analysisContext.opportunity.coreConfig } : {}),
          }
        : null);

    if (!currentBase || !enabledCores.has('IA')) {
      iaSeq.current += 1;
      return;
    }

    // Si cambian ponderaciones o selección de cores, re-evaluar la síntesis de IA usando el proveedor oficial
    const analyticalResults = currentBase.results.filter((r) => r.coreId !== 'IA');
    if (analyticalResults.length === 0) {
      iaSeq.current += 1;
      return;
    }

    const activeCoreIds = Array.from(enabledCores).filter((id): id is AnalyticalCoreId => id !== 'IA');
    const mySeq = ++iaSeq.current;
    const baseSeq = coreSeq.current;

    const realSpotPrice = analysisContext?.opportunity?.spot;
    const reqSpot = realSpotPrice !== undefined && Number.isFinite(realSpotPrice)
      ? {
          price: realSpotPrice,
          source: analysisContext?.opportunity?.spotSource ?? 'MARKET_DATA',
          observedAt: analysisContext?.opportunity?.spotObservedAt ?? currentBase.asOf,
        }
      : undefined;

    provider.evaluate({
      symbol: currentBase.symbol,
      strategy: currentBase.strategy,
      ...(currentBase.coreConfig ? { coreConfig: currentBase.coreConfig } : {}),
      asOf: currentBase.asOf,
      evaluatedAt: currentBase.asOf,
      spot: reqSpot,
      option: currentBase.evaluatedContract ?? undefined,
      only: ['IA'],
      activeCoreIds,
      coreWeights,
      coreResults: analyticalResults,
    }).then((iaResults) => {
      if (mySeq !== iaSeq.current || baseSeq !== coreSeq.current) return;
      if (symbol.trim().toUpperCase() !== currentBase.symbol.toUpperCase()) return;
      if (!enabledCores.has('IA')) return;

      const updatedIa = iaResults[0] ?? buildDeterministicIaCoreFallbackLocal({
        symbol: currentBase.symbol,
        strategy: currentBase.strategy,
        timeframe: '1Day',
        asOf: currentBase.asOf,
        evaluatedAt: currentBase.asOf,
        activeCoreIds,
        coreWeights,
        coreResults: analyticalResults,
      });
      setAutonomousResults((prev) => {
        if (prev && (prev.symbol.toUpperCase() !== currentBase.symbol.toUpperCase() || prev.asOf !== currentBase.asOf)) {
          return prev;
        }
        return {
          ...currentBase,
          results: [...analyticalResults, updatedIa],
        };
      });
    }).catch(() => {
      if (mySeq !== iaSeq.current || baseSeq !== coreSeq.current) return;
      if (symbol.trim().toUpperCase() !== currentBase.symbol.toUpperCase()) return;
      if (!enabledCores.has('IA')) return;

      const updatedIa = buildDeterministicIaCoreFallbackLocal({
        symbol: currentBase.symbol,
        strategy: currentBase.strategy,
        timeframe: '1Day',
        asOf: currentBase.asOf,
        evaluatedAt: currentBase.asOf,
        activeCoreIds,
        coreWeights,
        coreResults: analyticalResults,
      });
      setAutonomousResults((prev) => {
        if (prev && (prev.symbol.toUpperCase() !== currentBase.symbol.toUpperCase() || prev.asOf !== currentBase.asOf)) {
          return prev;
        }
        return {
          ...currentBase,
          results: [...analyticalResults, updatedIa],
        };
      });
    });
  }, [weightsAndSelectionKey, autonomousResults, analysisContext, inheritedDismissed, symbol, enabledCores, coreWeights, provider, snapshot]);

  const recommendation = useMemo(
    () => (snapshot ? evaluateRecommendation(snapshot, { ccStrike: num(ccStrike), cspStrike: num(cspStrike) }) : null),
    [snapshot, ccStrike, cspStrike],
  );

  const evaluateCores = async (strat?: CoreStrategy) => {
    const sym = symbol.trim().toUpperCase();
    if (!sym) return;
    const mine = ++coreSeq.current;
    iaSeq.current += 1;
    // [UMB-ED-06]: la configuración de umbrales se fija al iniciar la evaluación.
    const coreConfig = thresholds.config;
    const bands = strategyBandsFrom(coreConfig);
    const targetSym = sym;
    const targetAccountId = accountId;
    const targetStrat = strat ?? (recommendation?.recommended === 'COVERED_CALL' ? 'COVERED_CALL' : 'CASH_SECURED_PUT');
    setCoreLoading(true);
    setCoreError(null);
    try {
      const only = CORE_IDS.filter((id) => enabledCores.has(id));
      if (only.length === 0) {
        if (mine !== coreSeq.current || targetSym !== symbol.trim().toUpperCase()) return;
        setAutonomousResults({ symbol: sym, strategy: targetStrat, results: [], asOf: now?.() ?? new Date().toISOString(), evaluatedContract: null });
        return;
      }
      const loader = loadMarket ?? ((s: string) => loadMarketBundle(api, s, now ?? (() => new Date().toISOString()), null, bands));
      const bundle = await loader(sym);
      if (mine !== coreSeq.current || targetSym !== symbol.trim().toUpperCase()) return;
      let contract: OptionContractSnapshot | null = null;
      let requestedFilterNotice: string | null = null;
      const userStrike = targetStrat === 'COVERED_CALL' ? num(ccStrike) : num(cspStrike);
      const targetExp = expiration.trim();
      const hasStrike = Number.isFinite(userStrike);
      const hasExp = targetExp.length > 0;
      const hasUserFilter = hasStrike || hasExp;

      if (bundle.spot && bundle.chain && bundle.chain.length > 0) {
        const isStrategyPropia = enabledCores.has('ESTRATEGIA_PROPIA');
        const targetType = targetStrat === 'COVERED_CALL' ? 'CALL' : 'PUT';

        const isOperable = (r: ChainRowInput): boolean => isOperableOptionRow(r, targetStrat, bundle.fetchedAt);

        let selectedRow: ChainRowInput | null = null;

        if (hasStrike && hasExp) {
          // Coincidencia exacta de strike y vencimiento con contrato operable
          selectedRow = bundle.chain.find(
            (r) => isOperable(r)
              && Math.abs(r.strike - userStrike) < 0.001
              && r.expiration === targetExp,
          ) ?? null;
        } else if (hasStrike) {
          // Coincidencia de strike con contrato operable (priorizando cercanía a la banda DTE vigente)
          const strikeRows = bundle.chain.filter(
            (r) => isOperable(r) && Math.abs(r.strike - userStrike) < 0.001,
          );
          selectedRow = pickCandidate(strikeRows, targetStrat, bundle.spot.price, bundle.fetchedAt, { requireStrategyPropiaBands: false, bands })?.row
            ?? strikeRows[0]
            ?? null;
        } else if (hasExp) {
          // S-N2: Coincidencia de vencimiento con contrato operable (prioriza candidatos de la fecha indicada)
          const expRows = bundle.chain.filter(
            (r) => isOperable(r) && r.expiration === targetExp,
          );
          selectedRow = pickCandidate(expRows, targetStrat, bundle.spot.price, bundle.fetchedAt, { requireStrategyPropiaBands: isStrategyPropia, bands })?.row
            ?? pickCandidate(expRows, targetStrat, bundle.spot.price, bundle.fetchedAt, { requireStrategyPropiaBands: false, bands })?.row
            ?? expRows[0]
            ?? null;
        }

        let row: ChainRowInput | null = null;
        if (hasUserFilter) {
          // W-N3: Si el usuario especificó strike y/o vencimiento, se respeta estrictamente.
          // No se sustituye silenciosamente por otro contrato alternativo si no es operable o no existe.
          row = selectedRow;
          if (!row) {
            const parts: string[] = [];
            if (hasStrike) parts.push(`Strike $${userStrike}`);
            if (hasExp) parts.push(`Vto ${targetExp}`);
            requestedFilterNotice = parts.join(', ');
          }
        } else {
          // Selección automática cuando el usuario no especificó ni strike ni vencimiento
          row = pickCandidate(bundle.chain, targetStrat, bundle.spot.price, bundle.fetchedAt, { requireStrategyPropiaBands: isStrategyPropia, bands })?.row
            ?? pickCandidate(bundle.chain, targetStrat, bundle.spot.price, bundle.fetchedAt, { requireStrategyPropiaBands: false, bands })?.row
            ?? bundle.chain.find((r) => isOperable(r)
              && (targetStrat === 'COVERED_CALL' ? r.strike > bundle.spot!.price : r.strike < bundle.spot!.price))
            ?? null;
        }

        if (row) contract = toContractSnapshot(row, bundle.chainSource ?? 'CHAIN', bundle.fetchedAt);
      } else if (hasUserFilter) {
        const parts: string[] = [];
        if (hasStrike) parts.push(`Strike $${userStrike}`);
        if (hasExp) parts.push(`Vto ${targetExp}`);
        requestedFilterNotice = parts.join(', ');
      }
      const needsFeeds = only.some((id) => ['FUNDAMENTAL', 'INSTITUCIONAL', 'NOTICIAS'].includes(id))
        || (targetStrat === 'CASH_SECURED_PUT' && only.includes('ESTRATEGIA_PROPIA'));
      let feedError: unknown = undefined;
      const feeds = needsFeeds && bundle.spot
        ? await api.getCoreFeeds?.(sym, contract?.expirationDate, bundle.spot.price, contract?.symbol).catch((e: unknown) => { feedError = e; return null; }) ?? null
        : null;
      if (mine !== coreSeq.current || targetSym !== symbol.trim().toUpperCase()) return;
      const { supplementary, feedDiagnostics } = supplementaryFromFeeds(feeds, feedError);
      // [D1-07-UI] D1-07-H: el corte único se fija TRAS resolver bundle y feeds, igual que en el Modo 2. Fijarlo antes
      // dejaba todo feed sellado en su petición por detrás del corte y lo rechazaba siempre. Una sola lectura del reloj;
      // el observedAt del feed no eleva el piso y un asOf histórico explícito se conserva sin consultar el reloj.
      const evalAt = evaluationCutoff(bundle.fetchedAt, now ?? (() => new Date().toISOString()), asOf);

      let effectiveAccountEvidence: AccountEvidence | null = accountEvidence ?? null;
      if (accountEvidence === undefined && only.includes('ESTRATEGIA_PROPIA')) {
        // [EP-10] rev. 6: el análisis nunca aporta la aceptación de asignación CSP; es una condición de la orden.
        const willingField = null;
        if (source === 'EDUCATIONAL_SIMULATION') {
          // Entradas manuales fechadas al escribirlas; sin fecha de captura no se presentan como observación vigente.
          const entered = (value: number | null) => (eduInputAt ? { value, source: 'USER_INPUT', observedAt: eduInputAt } : null);
          effectiveAccountEvidence = {
            snapshotId: `mode3-edu-${sym}-${eduInputAt ?? 'sin-fecha'}`,
            accountId: 'EDUCATIONAL_SIMULATION',
            symbol: sym,
            currency: 'USD',
            origin: 'EDUCATIONAL_SIMULATION',
            educationalAccepted: true,
            cashBasis: 'USER_INPUT',
            availableCash: entered(num(cash)),
            availableShares: entered(Math.max(0, num(shares) - num(committed))),
            averageCostPerShare: entered(avgCost.trim() === '' ? null : num(avgCost)),
            willingToOwn: willingField,
            ...(eduInputAt ? {} : { unavailableReason: 'Entradas educativas sin fecha de captura.' }),
          };
        } else if (!targetAccountId) {
          effectiveAccountEvidence = declarationOnlyEvidence('NO_ANALYSIS_ACCOUNT', sym, willingField,
            'Sin cuenta conectada seleccionada: saldo y acciones no disponibles.');
        } else {
          // [EPC-UI-03] La evidencia de C02 sale del lector de análisis de la cuenta elegida, con la fecha de cada lectura.
          // El libro interno de la comparación CC/CSP no se entrega a C02 como caja del broker.
          const target = accounts.find((acc) => acc.id === targetAccountId);
          const outsideSession = sessionAccount ? targetAccountId !== sessionAccount.id
            : Boolean(broker && target && String(target.broker) !== String(broker));
          const ambiguousSession = !sessionAccount && sessionBrokerAccounts.length > 1;
          if (outsideSession) {
            effectiveAccountEvidence = declarationOnlyEvidence(targetAccountId, sym, willingField,
              'La cuenta elegida en Modo 3 no es la de tu sesión: Estrategia propia solo lee la cuenta con la que iniciaste sesión.');
          } else if (ambiguousSession) {
            effectiveAccountEvidence = declarationOnlyEvidence(targetAccountId, sym, willingField,
              'La sesión no identifica cuál de tus cuentas usar: Estrategia propia no lee ninguna.');
          } else if (!target || !hasAnalysisReader(String(target.broker))) {
            effectiveAccountEvidence = declarationOnlyEvidence(targetAccountId, sym, willingField, accountReadFailureText('BROKER_WITHOUT_READER'));
          } else {
            const read = await readAnalysisEvidence(api, targetAccountId, sym);
            if (mine !== coreSeq.current || targetSym !== symbol.trim().toUpperCase()) return;
            if (read.ok) {
              const reasons = fieldReasons(read.data);
              effectiveAccountEvidence = { ...read.data.evidence, willingToOwn: willingField, ...(reasons ? { unavailableReason: reasons } : {}) };
            } else {
              effectiveAccountEvidence = declarationOnlyEvidence(targetAccountId, sym, willingField, accountReadFailureText(read.kind));
            }
          }
        }
      }

      const req: CoreEvaluationRequest = {
        symbol: sym,
        strategy: targetStrat,
        ...(coreConfig ? { coreConfig } : {}),
        asOf: evalAt,
        evaluatedAt: evalAt,
        candles: bundle.candles,
        spot: bundle.spot,
        option: contract,
        only,
        coreWeights,
        ...(effectiveAccountEvidence !== undefined ? { accountEvidence: effectiveAccountEvidence } : {}),
        ...(account ? { account } : {}),
        ...(strategyObservations ? { strategyObservations } : {}),
        ...(Object.keys(supplementary).length > 0 ? { supplementary } : {}),
        feedDiagnostics,
      };
      const res = await provider.evaluate(req);
      if (mine !== coreSeq.current || targetSym !== symbol.trim().toUpperCase()) return;
      setAutonomousResults({
        symbol: sym,
        strategy: targetStrat,
        results: res,
        asOf: evalAt,
        evaluatedContract: contract,
        requestedFilterNotice,
        ...(coreConfig ? { coreConfig } : {}),
      });
    } catch (err) {
      if (mine !== coreSeq.current || targetSym !== symbol.trim().toUpperCase()) return;
      setCoreError(err instanceof Error ? err.message : String(err));
    } finally {
      if (mine === coreSeq.current) {
        setCoreLoading(false);
      }
    }
  };

  const analyze = async () => {
    const mine = ++requestSeq.current;
    setLoading(true);
    try {
      if (source === 'EDUCATIONAL_SIMULATION') {
        setSnapshot(buildEducationalSnapshot({
          sharesOwned: num(shares), committedShares: num(committed),
          averageCostBasis: avgCost.trim() === '' ? null : num(avgCost), // vacío = desconocido, nunca 0
          freeCash: num(cash),
        }));
      } else {
        const id = accountId.trim() || null;
        let cashRes: CashResult | null = null;
        let posRes: PositionsResult | null = null;
        if (id) {
          const [c, p] = await Promise.all([api.getAccountCashStrict(id), api.getPortfolioPositionsStrict(id)]);
          cashRes = c.available ? { available: true, freeCashUSD: c.freeCashUSD, totalCashUSD: c.totalCashUSD, reservedCollateralUSD: c.reservedCollateralUSD, cashSource: c.cashSource } : c;
          posRes = p;
        }
        if (mine !== requestSeq.current) return; // respuesta obsoleta: no sobrescribe la evaluación vigente
        setSnapshot(buildConnectedSnapshot(id, cashRes, posRes, symbol));
      }
    } finally {
      if (mine === requestSeq.current) setLoading(false);
    }
  };

  const preview: OrderPreviewParams | null = useMemo(() => {
    if (!recommendation?.canPreviewOrder || recommendation.recommended === 'NONE') return null;
    const strike = recommendation.recommended === 'COVERED_CALL' ? num(ccStrike) : num(cspStrike);
    const limit = num(premium);
    if (!/^\d{4}-\d{2}-\d{2}$/.test(expiration) || !Number.isFinite(strike) || !Number.isFinite(limit) || limit <= 0) return null;
    const type = recommendation.recommended === 'COVERED_CALL' ? 'CALL' : 'PUT';
    const contracts = recommendation.previewContracts;
    return {
      strategyType: recommendation.recommended,
      underlyingSymbol: symbol.toUpperCase(),
      optionSymbol: buildOccSymbol(symbol, expiration, type, strike),
      strikePriceUSD: strike,
      expirationDate: expiration,
      limitPriceUSD: limit,
      contractsCount: contracts,
      estimatedCollateralUSD: 100 * strike * contracts,
    };
  }, [recommendation, ccStrike, cspStrike, premium, expiration, symbol]);

  const analysis = useMemo(() => {
    const currentSym = symbol.trim().toUpperCase();
    if (autonomousResults && autonomousResults.symbol === currentSym) {
      const summary = computeConfluence(autonomousResults.results, enabledCores, coreWeights, {
        symbol: currentSym,
        strategy: autonomousResults.strategy,
        asOf: autonomousResults.asOf,
      });
      return {
        summary,
        results: autonomousResults.results,
        selection: { enabled: Array.from(enabledCores), weights: coreWeights },
        strategy: autonomousResults.strategy,
        evaluatedContract: autonomousResults.evaluatedContract ?? null,
        requestedFilterNotice: autonomousResults.requestedFilterNotice ?? null,
        coreConfig: autonomousResults.coreConfig,
        inherited: false,
      };
    }
    if (!inheritedDismissed && analysisContext && analysisContext.opportunity.symbol.toUpperCase() === currentSym) {
      const summary = computeConfluence(analysisContext.opportunity.results, enabledCores, coreWeights, {
        symbol: currentSym,
        strategy: analysisContext.opportunity.strategy,
        asOf: analysisContext.opportunity.asOf,
      });
      return {
        summary,
        results: analysisContext.opportunity.results,
        selection: { enabled: Array.from(enabledCores), weights: coreWeights },
        strategy: analysisContext.opportunity.strategy,
        evaluatedContract: analysisContext.opportunity.contract ?? null,
        requestedFilterNotice: null,
        coreConfig: analysisContext.opportunity.coreConfig,
        inherited: true,
      };
    }
    return null;
  }, [analysisContext, autonomousResults, enabledCores, coreWeights, symbol, inheritedDismissed]);
  const educational = source === 'EDUCATIONAL_SIMULATION';
  /** El efectivo proviene del libro interno PAPER: toda cifra es una estimación educativa, no una validación del broker. */
  const ledgerBasis = snapshot?.cashBasis === 'PLATFORM_LEDGER';
  const brokerBasis = snapshot?.origin === 'CONNECTED_ACCOUNT' && snapshot.cashBasis === 'BROKER';

  // M3UX-02: procedencia de cada cifra según el origen vigente (sin extender una lectura a otros campos).
  const cashOrigin = !snapshot ? null
    : snapshot.origin === 'EDUCATIONAL_SIMULATION' ? 'Entrada manual (simulación educativa)'
      : snapshot.cashBasis === 'BROKER' ? 'Consultado al broker (solo lectura)'
        : snapshot.cashBasis === 'PLATFORM_LEDGER' ? 'Libro interno de la plataforma (estimación educativa, no verificada)'
          : snapshot.cashBasis ? `Origen informado: ${snapshot.cashBasis}` : 'Sin origen informado';
  const sharesOrigin = !snapshot ? null
    : snapshot.origin === 'EDUCATIONAL_SIMULATION' ? 'Entrada manual (simulación educativa)'
      : 'No informado: el backend no expone tenencias ni costo promedio';
  const pendingText = loading ? 'Consultando la cartera…' : 'Pendiente: completa el contexto y pulsa «Evaluar cartera».';
  const unavailable = recommendation?.status === 'PORTFOLIO_UNAVAILABLE';
  const money = (v: number | null | undefined) => (v === null || v === undefined || !Number.isFinite(v) ? null : `$${v.toFixed(2)}`);

  return (
    <section className="min-w-0 space-y-5" aria-label="Comparar estrategias" data-testid="mode3">
      <ModeIntro mode="Modo 3" title="Comparar estrategias"
        text="Compara Covered Call y Cash-Secured Put para un activo, con los datos disponibles y los supuestos que declares. No elige por ti ni transmite órdenes al broker."
        steps={['Selecciona un activo', 'Compara CC y CSP', 'Revisa los requisitos']} />

      {/* 1 · Contexto de la cartera (M3UX-01) */}
      <section aria-labelledby="m3-context" className="min-w-0 space-y-3 rounded-lg border border-ss-border bg-ss-panel p-4" data-testid="mode3-context">
        <div className="flex min-w-0 flex-wrap items-center justify-between gap-3">
          <h3 id="m3-context" className="flex items-center gap-2 text-sm font-semibold text-ss-text">
            <span aria-hidden className="flex h-5 w-5 items-center justify-center rounded-full bg-ss-brand text-[11px] font-bold text-ss-onBrand">1</span>
            Contexto de la cartera
          </h3>
          <div className="inline-flex rounded border border-ss-border bg-ss-bg p-1 text-xs tabular-nums" role="tablist" aria-label="Origen de la cartera">
            <button role="tab" aria-selected={!educational} onClick={() => { setSource('CONNECTED_ACCOUNT'); invalidate(); }} className={`rounded px-3 py-1.5 ${!educational ? 'bg-ss-raised font-semibold text-ss-text' : 'text-ss-muted'}`}>Cuenta conectada</button>
            <button role="tab" aria-selected={educational} onClick={() => { setSource('EDUCATIONAL_SIMULATION'); setEduInputAt(clock()); invalidate(); }} className={`rounded px-3 py-1.5 ${educational ? 'bg-ss-raised font-semibold text-ss-text' : 'text-ss-muted'}`}>Simulación educativa</button>
          </div>
        </div>

        {educational ? (
          <p role="note" className="rounded border border-ss-warning/40 bg-ss-warning/10 px-3 py-2 text-xs text-ss-warning" data-testid="educational-banner">
            SIMULACIÓN EDUCATIVA: los valores que escribes no provienen de ninguna cuenta conectada.
          </p>
        ) : (
          <p className="rounded border border-ss-border bg-ss-bg px-3 py-2 text-xs text-ss-muted" data-testid="connected-note">
            {brokerBasis
              ? 'Cuenta conectada: el efectivo fue consultado al broker en una verificación de solo lectura. Esto no autoriza transmitir órdenes ni sustituye el preflight de C09b; el backend actual no expone acciones ni costo promedio, por lo que no se asumen.'
              : ledgerBasis
                ? 'Cuenta conectada: el efectivo se lee del libro interno de la plataforma (no es un saldo verificado del broker); el backend actual no expone acciones ni costo promedio, por lo que no se asumen.'
                : 'Cuenta conectada: el origen del efectivo (libro interno o broker) se informa tras evaluar; el backend actual no expone acciones ni costo promedio, por lo que no se asumen.'}
          </p>
        )}

        <div className="grid min-w-0 grid-cols-1 gap-3 text-xs sm:grid-cols-2 lg:grid-cols-4">
          <label className="flex min-w-0 flex-col gap-1"><span className="text-ss-muted">Ticker</span>
            <input aria-label="Ticker" className="min-w-0 rounded border border-ss-border bg-ss-bg px-2 py-1.5 tabular-nums uppercase text-ss-text" value={symbol} onChange={(e) => { setSymbol(e.target.value.toUpperCase()); invalidate(); }} /></label>
          {educational ? null : (
            <label className="flex min-w-0 flex-col gap-1"><span className="text-ss-muted">Cuenta</span>
              <select aria-label="Cuenta" className="min-w-0 rounded border border-ss-border bg-ss-bg px-2 py-1.5 text-ss-text" value={accountId} onChange={(e) => { setAccountId(e.target.value); invalidate(); }}>
                <option value="">Sin cuenta conectada</option>
                {accounts.map((a) => <option key={a.id} value={a.id}>{a.alias} · {a.broker}</option>)}
              </select></label>
          )}
          <label className="flex min-w-0 flex-col gap-1"><span className="text-ss-muted">Vencimiento (YYYY-MM-DD)</span>
            <input aria-label="Vencimiento" className="min-w-0 rounded border border-ss-border bg-ss-bg px-2 py-1.5 tabular-nums text-ss-text" value={expiration} onChange={(e) => { setExpiration(e.target.value); invalidateCores(); }} placeholder="2026-12-18" /></label>
          <label className="flex min-w-0 flex-col gap-1"><span className="text-ss-muted">Prima límite por acción</span>
            <input aria-label="Prima" type="number" step="0.01" className="min-w-0 rounded border border-ss-border bg-ss-bg px-2 py-1.5 tabular-nums text-ss-text" value={premium} onChange={(e) => setPremium(e.target.value)} /></label>
          <label className="flex min-w-0 flex-col gap-1"><span className="text-ss-muted">Strike Covered Call</span>
            <input aria-label="Strike CC" type="number" className="min-w-0 rounded border border-ss-border bg-ss-bg px-2 py-1.5 tabular-nums text-ss-text" value={ccStrike} onChange={(e) => { setCcStrike(e.target.value); invalidateCores(); }} /></label>
          <label className="flex min-w-0 flex-col gap-1"><span className="text-ss-muted">Strike Cash-Secured Put</span>
            <input aria-label="Strike CSP" type="number" className="min-w-0 rounded border border-ss-border bg-ss-bg px-2 py-1.5 tabular-nums text-ss-text" value={cspStrike} onChange={(e) => { setCspStrike(e.target.value); invalidateCores(); }} /></label>

          {educational && (
            <>
              <label className="flex min-w-0 flex-col gap-1"><span className="text-ss-muted">Acciones en cartera</span>
                <input aria-label="Acciones" type="number" className="min-w-0 rounded border border-ss-border bg-ss-bg px-2 py-1.5 tabular-nums text-ss-text" value={shares} onChange={(e) => { setShares(e.target.value); setEduInputAt(clock()); invalidateCores(); }} /></label>
              <label className="flex min-w-0 flex-col gap-1"><span className="text-ss-muted">Acciones comprometidas</span>
                <input aria-label="Comprometidas" type="number" className="min-w-0 rounded border border-ss-border bg-ss-bg px-2 py-1.5 tabular-nums text-ss-text" value={committed} onChange={(e) => { setCommitted(e.target.value); setEduInputAt(clock()); invalidateCores(); }} /></label>
              <label className="flex min-w-0 flex-col gap-1"><span className="text-ss-muted">Costo promedio</span>
                <input aria-label="Costo promedio" type="number" step="0.01" className="min-w-0 rounded border border-ss-border bg-ss-bg px-2 py-1.5 tabular-nums text-ss-text" value={avgCost} onChange={(e) => { setAvgCost(e.target.value); setEduInputAt(clock()); invalidateCores(); }} /></label>
              <label className="flex min-w-0 flex-col gap-1"><span className="text-ss-muted">Efectivo libre (USD)</span>
                <input aria-label="Efectivo libre" type="number" className="min-w-0 rounded border border-ss-border bg-ss-bg px-2 py-1.5 tabular-nums text-ss-text" value={cash} onChange={(e) => { setCash(e.target.value); setEduInputAt(clock()); invalidateCores(); }} /></label>
            </>
          )}
        </div>
        <div className="flex min-w-0 flex-col items-stretch gap-3 border-t border-ss-border/60 pt-3 sm:flex-row sm:items-center sm:justify-between">
          <p className="min-w-0 text-xs text-ss-muted sm:flex-1" data-testid="mode3-ep10-order-confirmation">
            La aceptación de asignación del Put (comprar 100 acciones por contrato) no se pide ni se registra en el análisis: es una condición de la orden.
          </p>
          <Button onClick={analyze} isLoading={loading} className="justify-center px-5">Evaluar cartera</Button>
        </div>
      </section>

      {/* 2 · Comparación persistente CC / CSP (M3UX-01, M3UX-02) */}
      <section aria-labelledby="m3-compare" className="min-w-0 space-y-3" data-testid="mode3-compare">
        <h3 id="m3-compare" className="flex items-center gap-2 text-sm font-semibold text-ss-text">
          <span aria-hidden className="flex h-5 w-5 items-center justify-center rounded-full bg-ss-brand text-[11px] font-bold text-ss-onBrand">2</span>
          Comparación de respaldo
        </h3>
        {recommendation && snapshot && (
          <div className="min-w-0 space-y-2 rounded-lg border border-ss-border bg-ss-panel p-3" data-testid="recommendation">
            <div className="flex flex-wrap items-center gap-2">
              {recommendation.status === 'PORTFOLIO_UNAVAILABLE'
                ? <Badge variant="neutral">PORTFOLIO_UNAVAILABLE</Badge>
                : <Badge variant={recommendation.recommended === 'NONE' || ledgerBasis ? 'warning' : 'gain'}>{recommendation.recommended === 'NONE' ? 'SIN RECOMENDACIÓN' : ledgerBasis ? `ESTIMACIÓN EDUCATIVA · ${recommendation.recommended}` : recommendation.recommended}</Badge>}
              <Badge variant="outline">{snapshot.origin === 'EDUCATIONAL_SIMULATION' ? 'Simulación educativa' : snapshot.status !== 'AVAILABLE' ? 'Sin saldo disponible' : brokerBasis ? 'Saldo consultado al broker (solo lectura)' : 'Libro de efectivo de la plataforma'}</Badge>
            </div>
            <p className="text-sm text-ss-text [overflow-wrap:anywhere]" data-testid="headline">{recommendation.headline}</p>
            {ledgerBasis && recommendation.status === 'AVAILABLE' && (
              <p className="text-xs text-ss-warning" data-testid="ledger-note">Efectivo del libro interno de la plataforma: estimación educativa no verificada con el broker.</p>
            )}
            {recommendation.status === 'AVAILABLE' && recommendation.availableShares === null && (
              <p className="text-xs text-ss-muted" data-testid="unknown-shares-note">Las acciones libres son desconocidas: cualquier mención a «menos de 100 acciones» refleja la falta de datos, no una tenencia verificada.</p>
            )}
          </div>
        )}

        <div className="grid min-w-0 grid-cols-1 gap-3 md:grid-cols-2">
          <article className="min-w-0 space-y-2 rounded-lg border border-ss-border bg-ss-panel p-4 text-xs" data-testid="compare-cc" aria-labelledby="m3-cc-title">
            <header className="flex min-w-0 flex-wrap items-start justify-between gap-2">
              <div className="min-w-0">
                <h4 id="m3-cc-title" className="text-sm font-bold text-ss-text">Covered Call</h4>
                <p className="text-ss-muted">Requiere 100 acciones libres por contrato y su costo promedio para proteger el precio de compra.</p>
              </div>
              <Badge size="sm" variant={!recommendation ? 'outline' : recommendation.cc.state === 'FEASIBLE' ? 'gain' : recommendation.cc.state === 'BLOCKED' ? 'error' : 'neutral'}>
                {!recommendation ? (loading ? 'Consultando' : 'Pendiente') : recommendation.cc.state}
              </Badge>
            </header>
            {!recommendation || !snapshot ? (
              <p className="text-ss-muted" data-testid="compare-cc-pending">{pendingText}</p>
            ) : unavailable ? (
              <div className="space-y-1 text-ss-muted"><p className="font-semibold text-ss-text">No calculable</p>{snapshot.reasons.map((r, i) => <p key={i} className="[overflow-wrap:anywhere]">{r}</p>)}</div>
            ) : (
              <div className="space-y-2" data-testid="cc-card">
                <p className="sr-only">Covered Call · {recommendation.cc.state}</p>
                <dl className="grid grid-cols-2 gap-2">
                  <div><dt className="text-[10px] uppercase text-ss-subtle">Acciones libres</dt><dd className="font-semibold tabular-nums text-ss-text">{recommendation.availableShares ?? 'Desconocidas'}</dd></div>
                  <div><dt className="text-[10px] uppercase text-ss-subtle">Contratos posibles</dt><dd className="font-semibold tabular-nums text-ss-text">{recommendation.cc.state === 'UNAVAILABLE' ? 'No calculable' : recommendation.cc.contracts}</dd></div>
                  <div><dt className="text-[10px] uppercase text-ss-subtle">Costo promedio</dt><dd className="font-semibold tabular-nums text-ss-text">{money(snapshot.averageCostBasis) ?? 'Desconocido'}</dd></div>
                  <div><dt className="text-[10px] uppercase text-ss-subtle">Origen</dt><dd className="text-ss-text [overflow-wrap:anywhere]">{sharesOrigin}</dd></div>
                </dl>
                <p className="tabular-nums text-ss-muted">Acciones libres: {recommendation.availableShares ?? 'desconocidas'} · contratos posibles: {recommendation.cc.contracts}</p>
                {recommendation.cc.reasons.map((r, i) => <p key={i} className="text-ss-warning [overflow-wrap:anywhere]">{r}</p>)}
              </div>
            )}
          </article>

          <article className="min-w-0 space-y-2 rounded-lg border border-ss-border bg-ss-panel p-4 text-xs" data-testid="compare-csp" aria-labelledby="m3-csp-title">
            <header className="flex min-w-0 flex-wrap items-start justify-between gap-2">
              <div className="min-w-0">
                <h4 id="m3-csp-title" className="text-sm font-bold text-ss-text">Cash-Secured Put</h4>
                <p className="text-ss-muted">Requiere efectivo libre como colateral: 100 × strike por contrato.</p>
              </div>
              <Badge size="sm" variant={!recommendation ? 'outline' : recommendation.csp.state === 'FEASIBLE' ? (ledgerBasis ? 'warning' : 'gain') : recommendation.csp.state === 'BLOCKED' ? 'error' : 'neutral'}>
                {!recommendation ? (loading ? 'Consultando' : 'Pendiente') : recommendation.csp.state}
              </Badge>
            </header>
            {!recommendation || !snapshot ? (
              <p className="text-ss-muted" data-testid="compare-csp-pending">{pendingText}</p>
            ) : unavailable ? (
              <div className="space-y-1 text-ss-muted"><p className="font-semibold text-ss-text">No calculable</p>{snapshot.reasons.map((r, i) => <p key={i} className="[overflow-wrap:anywhere]">{r}</p>)}</div>
            ) : (
              <div className="space-y-2" data-testid="csp-card">
                <p className="sr-only">Cash-Secured Put · {recommendation.csp.state}</p>
                {ledgerBasis && recommendation.csp.state !== 'UNAVAILABLE' && <p className="text-ss-warning">{recommendation.csp.state} (estimación según el libro interno, no verificada)</p>}
                <dl className="grid grid-cols-2 gap-2">
                  <div><dt className="text-[10px] uppercase text-ss-subtle">Efectivo libre</dt><dd className="font-semibold tabular-nums text-ss-text">{money(snapshot.freeCash) ?? 'Desconocido'}</dd></div>
                  <div><dt className="text-[10px] uppercase text-ss-subtle">Contratos posibles</dt><dd className="font-semibold tabular-nums text-ss-text">{recommendation.csp.state === 'UNAVAILABLE' ? 'No calculable' : recommendation.csp.contracts}</dd></div>
                  <div><dt className="text-[10px] uppercase text-ss-subtle">Colateral por contrato</dt><dd className="font-semibold tabular-nums text-ss-text">{money(recommendation.csp.requiredCollateralPerContractUSD) ?? 'No calculable'}</dd></div>
                  <div><dt className="text-[10px] uppercase text-ss-subtle">Origen del efectivo</dt><dd className="text-ss-text [overflow-wrap:anywhere]">{cashOrigin}</dd></div>
                </dl>
                <p className="tabular-nums text-ss-muted">
                  Colateral por contrato: {recommendation.csp.requiredCollateralPerContractUSD === null ? 'n/d' : `$${recommendation.csp.requiredCollateralPerContractUSD.toFixed(2)}`} · contratos posibles: {recommendation.csp.contracts}
                </p>
                {recommendation.csp.reasons.map((r, i) => <p key={i} className="text-ss-warning [overflow-wrap:anywhere]">{r}</p>)}
              </div>
            )}
          </article>
        </div>

        {recommendation && snapshot && (
          <div className="min-w-0 space-y-2">
            {snapshot.reasons.length > 0 && (
              <ul className="list-disc pl-5 text-[11px] text-ss-subtle [overflow-wrap:anywhere]" data-testid="snapshot-reasons">{snapshot.reasons.map((r, i) => <li key={i}>{r}</li>)}</ul>
            )}
            <div className="flex min-w-0 flex-col items-stretch gap-3 rounded-lg border border-ss-border bg-ss-panel p-3 text-xs sm:flex-row sm:items-center" data-testid="mode3-actions">
              <Button variant="outline" disabled={!preview} onClick={() => setPreviewOpen(true)}>Ver parámetros (solo lectura)</Button>
              <p className="min-w-0 text-ss-muted sm:flex-1">Muestra los parámetros de la orden sin crear una intención ni transmitir. Desde ahí, «Continuar» lleva a la Mesa de Órdenes como paso separado; la cuenta analizada no queda ligada al destino ni autoriza la ejecución.</p>
            </div>
            {!preview && recommendation.canPreviewOrder && <p className="text-[11px] text-ss-subtle">Completa vencimiento, strike y prima límite para previsualizar.</p>}
            {!recommendation.canPreviewOrder && <p className="text-[11px] text-ss-subtle" data-testid="preview-disabled">Generación de órdenes deshabilitada: no hay una recomendación factible.</p>}
          </div>
        )}
      </section>

      {/* 3 · Análisis complementario: los siete cores (M3UX-03) */}
      <section aria-labelledby="m3-cores" className="min-w-0 space-y-3 rounded-lg border border-ss-border/70 p-4" data-testid="mode3-cores">
        <div className="flex min-w-0 flex-wrap items-center justify-between gap-3">
          <h3 id="m3-cores" className="flex items-center gap-2 text-sm font-semibold text-ss-text">
            <span aria-hidden className="flex h-5 w-5 items-center justify-center rounded-full bg-ss-raised text-[11px] font-bold text-ss-text">3</span>
            Análisis complementario: siete cores
          </h3>
          <div className="flex flex-wrap items-center gap-3">
            <Button size="sm" variant="outline" onClick={() => void evaluateCores()} isLoading={coreLoading}>
              Evaluar cores analíticos ({symbol.toUpperCase()})
            </Button>
            <button
              type="button"
              onClick={() => setShowCoreConfig((prev) => !prev)}
              className="text-xs text-ss-brand hover:underline tabular-nums"
            >
              {showCoreConfig ? 'Ocultar selector de cores' : 'Configurar cores participantes…'}
            </button>
          </div>
        </div>
        <p className="text-xs text-ss-muted">Informativo: no cambia la comparación de respaldo ni elige la estrategia.</p>

        {showCoreConfig && (
          <ConfluenceToggles
            results={autonomousResults?.results ?? analysisContext?.opportunity.results ?? []}
            expected={{ symbol, strategy: (autonomousResults?.strategy ?? analysisContext?.opportunity.strategy ?? 'CASH_SECURED_PUT') }}
            onEnabledChange={setEnabledCores}
            onWeightsChange={setCoreWeights}
            initialEnabled={Array.from(enabledCores)}
            initialWeights={coreWeights}
            thresholds={thresholds}
          />
        )}
        {analysis && analysis.results.length > 0 && !sameThresholdConfig(analysis.coreConfig, thresholds.config) && (
          <p role="status" className="rounded border border-ss-warning/40 bg-ss-warning/10 p-2 text-xs text-ss-warning" data-testid="thresholds-changed">
            {analysis.inherited
              ? 'La configuración de umbrales actual es distinta de la del escaneo. Vuelve a evaluar para aplicarla.'
              : 'La configuración de umbrales actual es distinta de la usada en este resultado. Vuelve a evaluar para aplicarla.'}
          </p>
        )}
        {coreError && <p role="alert" className="text-xs text-ss-error tabular-nums">{coreError}</p>}

        {analysis && (
          <aside className="rounded border border-ss-border bg-ss-panel px-3 py-2 text-xs" data-testid="analysis-context">
            <p className="font-semibold text-ss-text">Evaluación analítica de {symbol.toUpperCase()} ({analysis.strategy === 'COVERED_CALL' ? 'Covered Call' : 'Cash-Secured Put'}) con los cores seleccionados</p>
            <p className="tabular-nums text-ss-muted" data-testid="analysis-confluence">
              {analysis.summary.confluencePct === null ? 'NO EVALUABLE' : `Confluencia ${analysis.summary.confluencePct.toFixed(1)}%`} · {analysis.summary.label}
              {' '}· cores: {analysis.selection.enabled.map((c) => CORE_LABELS[c]).join(', ') || 'ninguno'}
              {!analysis.evaluatedContract && analysis.summary.confluencePct !== null ? ' (sin cores de contrato)' : ''}
            </p>
            <p className="tabular-nums text-[11px] text-ss-subtle [overflow-wrap:anywhere]" data-testid="analysis-contract">
              {analysis.evaluatedContract
                ? `Contrato evaluado: ${analysis.evaluatedContract.symbol} (Strike $${analysis.evaluatedContract.strike}, Vto ${analysis.evaluatedContract.expirationDate})`
                : analysis.requestedFilterNotice
                  ? `Sin coincidencia operable para el contrato solicitado (${analysis.requestedFilterNotice}): evaluación cuantitativa sobre subyacente sin sustitución de contrato.`
                  : 'Sin contrato de opción operable (evaluación sobre subyacente)'}
            </p>
            <p className="tabular-nums text-[11px] text-ss-subtle [overflow-wrap:anywhere]" data-testid="analysis-provenance">
              Corte de evaluación: {analysis.results[0]?.asOf ?? 'sin resultados'}
              {analysis.evaluatedContract ? ` · cotización del contrato: ${analysis.evaluatedContract.source}, observada ${analysis.evaluatedContract.observedAt ?? 'sin fecha'}` : ' · sin cotización de contrato'}
            </p>
            <p className="text-ss-subtle">Informativa: no cambia la viabilidad de CC/CSP, que depende solo de la cartera, las acciones y el colateral. La confluencia no es PoP.</p>
          </aside>
        )}

        {analysis && analysis.results.length > 0 && (
          <CoreDiagnosisGrid
            results={analysis.results}
            disabled={new Set(CORE_IDS.filter((id) => !enabledCores.has(id)))}
            conversationContext={{
              symbol: symbol.trim().toUpperCase(),
              strategy: analysis.strategy,
              underlyingPrice: analysisContext?.opportunity?.spot,
              contract: analysis.evaluatedContract ? {
                strike: analysis.evaluatedContract.strike,
                expiration: analysis.evaluatedContract.expirationDate,
                type: analysis.evaluatedContract.optionType,
              } : undefined,
              activeCoreIds: Array.from(enabledCores).filter((id): id is AnalyticalCoreId => id !== 'IA'),
              coreWeights,
              confluenceScore: analysis.summary?.confluencePct !== null && analysis.summary?.confluencePct !== undefined ? analysis.summary.confluencePct / 100 : undefined,
            }}
          />
        )}
      </section>

      {preview && snapshot && (
        <OrderPreviewModal isOpen={previewOpen} onClose={() => setPreviewOpen(false)} params={preview} freeBuyingPowerUSD={snapshot.freeCash} fundsBasis={snapshot.cashBasis ?? 'UNVERIFIED'}
          {...(onContinueToOrder ? { onContinue: (p: OrderPreviewParams) => { setPreviewOpen(false); onContinueToOrder(p); } } : {})} />
      )}
    </section>
  );
};
