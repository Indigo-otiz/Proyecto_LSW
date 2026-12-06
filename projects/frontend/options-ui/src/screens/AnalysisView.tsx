import React, { Suspense, lazy, useState, useEffect } from 'react';
import { useApp } from '../context/AppContext';
import type { SimulationResultMetrics, OptionQuote } from '../types';
import type { Opportunity } from '../features/screener/screenerTypes';
import type { CoreSelection } from '../features/screener/ranking';
import type { OrderPreviewParams } from '../features/screener/OrderPreviewModal';
import { CoreThresholdsProvider } from '../features/confluence/CoreThresholdsContext';

// Carga diferida: la gráfica, Quant Core y zod solo se descargan al abrir un modo (ver medición de bundle de C08).
const OpportunityScreenerMode1 = lazy(() =>
  import('../features/screener/OpportunityScreenerMode1').then((m) => ({ default: m.OpportunityScreenerMode1 })));
const AssetDetailMode2 = lazy(() =>
  import('../features/screener/AssetDetailMode2').then((m) => ({ default: m.AssetDetailMode2 })));
const StrategyRecommenderMode3 = lazy(() =>
  import('../features/screener/StrategyRecommenderMode3').then((m) => ({ default: m.StrategyRecommenderMode3 })));
// historical-backtesting: pestaña dentro de Estrategias; la navegación global conserva sus siete destinos (frontend-navigation-privacy).
const HistoricalSimulationPanel = lazy(() =>
  import('../features/backtest/HistoricalSimulationPanel').then((m) => ({ default: m.HistoricalSimulationPanel })));

const BrokerTradingHub = lazy(() =>
  import('../features/trading/BrokerTradingHub').then((m) => ({ default: m.BrokerTradingHub })));

export type AnalysisMode = 'trading' | 'simulator' | 'mode1' | 'mode2' | 'mode3' | 'backtest';

const MODE_TABS: { id: AnalysisMode; label: string }[] = [
  { id: 'trading', label: 'Mesa de Órdenes' },
  { id: 'mode1', label: 'Modo 1 · Buscar oportunidades' },
  { id: 'mode2', label: 'Modo 2 · Analizar un activo' },
  { id: 'mode3', label: 'Modo 3 · Comparar estrategias' },
  { id: 'backtest', label: 'Simulación histórica' },
];

export interface AnalysisViewProps {
  /** Pestaña inicial; por defecto la Mesa de Órdenes (Trading Hub). */
  initialMode?: AnalysisMode;
  initialOption?: OptionQuote | null;
  initialSpot?: number;
  onNavigateToOrders: () => void;
}

export const AnalysisView: React.FC<AnalysisViewProps> = ({
  initialMode = 'trading',
  initialOption,
  initialSpot,
  onNavigateToOrders,
}) => {
  const { strategy, selectedSymbol, api } = useApp();

  const [symbol, setSymbol] = useState(initialOption?.underlying || selectedSymbol || 'AAPL');
  // Cálculo heredado del simulador: conserva su valor educativo de referencia; la Mesa de Órdenes NO lo recibe ([ORD-UI-04]).
  const [spotPrice, setSpotPrice] = useState(initialSpot ?? 224.23);
  const [strikePrice, setStrikePrice] = useState(initialOption?.strike || 210.0);
  const [dte, setDte] = useState(20);
  const [contracts, setContracts] = useState(1);
  const [premiumPerShare, setPremiumPerShare] = useState(initialOption?.mid || 3.50);
  const [sharesOwned, setSharesOwned] = useState(100);

  const [metrics, setMetrics] = useState<SimulationResultMetrics | null>(null);
  const effectiveInitialMode = (initialMode === 'simulator' ? 'trading' : initialMode) as AnalysisMode;
  const [mode, setMode] = useState<AnalysisMode>(effectiveInitialMode);
  const [selectedOpportunity, setSelectedOpportunity] = useState<Opportunity | null>(null);
  const [selectedCores, setSelectedCores] = useState<CoreSelection | null>(null);
  // [M2UX-06] rev. 9: la decisión de la persona sobre Estrategia propia se conserva al cambiar de pantalla; sin decisión, seleccionada.
  const [ownPref, setOwnPref] = useState<boolean | null>(null);
  // Orden elegida en la previsualización de un modo: se pasa a la Mesa de Órdenes para confirmación y transmisión.
  const [modeOrder, setModeOrder] = useState<OrderPreviewParams | null>(null);

  // Recalculate simulation whenever inputs change
  useEffect(() => {
    let isCancelled = false;
    const runSim = async () => {
      const simStrategy = strategy === 'COVERED_CALL' ? 'COVERED_CALL' : 'CASH_SECURED_PUT';
      const res = await api.calculateSimulation(
        {
          underlyingSymbol: symbol,
          spotPrice,
          strikePrice,
          daysToExpiration: dte,
          contracts,
          premiumPerShare,
          sharesOwned,
        },
        simStrategy
      );
      if (!isCancelled) {
        setMetrics(res);
      }
    };
    runSim();
    return () => {
      isCancelled = true;
    };
  }, [symbol, spotPrice, strikePrice, dte, contracts, premiumPerShare, sharesOwned, strategy]);

  const modeTabs = (
    <nav className="flex flex-wrap gap-1 border-b border-ss-border" role="tablist" aria-label="Modos de análisis">
      {MODE_TABS.map((t) => (
        <button
          key={t.id}
          role="tab"
          aria-selected={mode === t.id}
          onClick={() => setMode(t.id)}
          className={`px-4 py-2 text-xs tabular-nums transition-colors border-b-2 ${
            mode === t.id ? 'border-ss-brand text-ss-text' : 'border-transparent text-ss-muted hover:text-ss-text'
          }`}
        >
          {t.label}
        </button>
      ))}
    </nav>
  );

  // Mesa de Órdenes conectada al broker activo (reemplazo de simulador)
  if (mode === 'trading' || mode === 'simulator') {
    return (
      <div className="max-w-6xl mx-auto space-y-6">
        {modeTabs}
        <Suspense fallback={<p role="status" className="text-xs tabular-nums text-ss-muted">Cargando Mesa de Órdenes…</p>}>
          <BrokerTradingHub
            initialOption={initialOption}
            {...(typeof initialSpot === 'number' ? { initialSpot } : {})}
            initialStrategy={strategy === 'COVERED_CALL' ? 'COVERED_CALL' : 'CASH_SECURED_PUT'}
            orderParams={modeOrder}
            onOrderSubmitted={onNavigateToOrders}
            onClearAssistedOrder={() => setModeOrder(null)}
          />
        </Suspense>
      </div>
    );
  }

  return (
    <div className="max-w-6xl mx-auto space-y-6">
      {modeTabs}
      {/* Umbrales compartidos por los tres modos ([UMB-ED-06], D7); reutiliza el proveedor de App si existe. */}
      <CoreThresholdsProvider>
      <Suspense fallback={<p role="status" className="text-xs tabular-nums text-ss-muted">Cargando módulo de análisis…</p>}>
        {mode === 'mode1' && (
          <OpportunityScreenerMode1
            onPrepareOrder={(params) => { setModeOrder(params); setMode('trading'); }}
            initialOwnEnabled={ownPref ?? true}
            onOwnEnabledChange={setOwnPref}
            onSelectOpportunity={(o, selection) => {
              setSelectedOpportunity(o);
              if (selection) setSelectedCores(selection);
              setMode('mode2');
            }}
          />
        )}
        {mode === 'mode2' && (
          <AssetDetailMode2
            key={selectedOpportunity?.id ?? initialOption?.symbol ?? 'direct'}
            initialOpportunity={selectedOpportunity}
            initialSymbol={selectedOpportunity ? undefined : symbol}
            initialContract={selectedOpportunity ? undefined : initialOption}
            autoLoad={selectedOpportunity !== null || initialOption !== null}
            {...(selectedCores ? { initialEnabled: selectedCores.enabled, initialWeights: selectedCores.weights } : {})}
            initialOwnEnabled={ownPref ?? true}
            onOwnEnabledChange={setOwnPref}
            onContinueToOrder={(params) => {
              setModeOrder(params);
              setMode('trading');
            }}
          />
        )}
        {mode === 'mode3' && (
          <StrategyRecommenderMode3
            {...(selectedOpportunity && selectedCores ? { analysisContext: { opportunity: selectedOpportunity, selection: selectedCores } } : {})}
            onContinueToOrder={(params) => {
              setModeOrder(params);
              setMode('trading');
            }}
          />
        )}
        {mode === 'backtest' && <HistoricalSimulationPanel />}
      </Suspense>
      </CoreThresholdsProvider>
    </div>
  );
};
