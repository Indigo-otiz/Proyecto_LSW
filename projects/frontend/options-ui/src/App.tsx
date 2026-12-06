import React, { useState } from 'react';
import { AppProvider, useApp } from './context/AppContext';
import { Navbar, useIsDesktop } from './components/Navbar';
import { Header } from './components/Header';
import { PwaStatus } from './components/PwaStatus';
import { AuthScreen } from './screens/AuthScreen';
import { AccessView } from './screens/AccessView';
import { WatchlistView } from './screens/WatchlistView';
import { ChainView } from './screens/ChainView';
import { AnalysisView } from './screens/AnalysisView';
import { CoreThresholdsProvider } from './features/confluence/CoreThresholdsContext';
import { OrdersView } from './screens/OrdersView';
import { PortfolioView } from './screens/PortfolioView';
import { ConnectionsView } from './screens/ConnectionsView';
import type { OptionQuote } from './types';

const MainContent: React.FC = () => {
  const { isAuthenticated, userProfile, pendingView, clearPendingView } = useApp();
  const [currentView, setCurrentView] = useState<string>('analysis');
  const [selectedOption, setSelectedOption] = useState<OptionQuote | null>(null);
  // [ORD-UI-04] Sin spot fijo: solo el de un contrato o cotización elegidos.
  const [selectedSpot, setSelectedSpot] = useState<number | undefined>(undefined);
  const [analysisInitialMode, setAnalysisInitialMode] = useState<'trading' | 'simulator' | 'mode1' | 'mode2' | 'mode3'>('trading');
  // v2-bui-navegacion-clara (NAV-03): menú solo en memoria. Expandido y drawer cerrado en cada entrada; la elección
  // manual dura lo que dure la ejecución. Sin almacenamiento, URL ni servidor; no cambia autenticación ni sesión.
  const [navExpanded, setNavExpanded] = useState(true);
  const [drawerOpen, setDrawerOpen] = useState(false);
  const isDesktop = useIsDesktop();

  React.useEffect(() => {
    if (isAuthenticated) { setNavExpanded(true); setDrawerOpen(false); }
  }, [isAuthenticated]);

  // NAV-04: al pasar a escritorio desaparece el modal (el foco lo restaura Navbar).
  React.useEffect(() => { if (isDesktop) setDrawerOpen(false); }, [isDesktop]);

  React.useEffect(() => {
    if (isAuthenticated && pendingView) {
      setCurrentView(pendingView);
      clearPendingView();
    }
  }, [isAuthenticated, pendingView]);

  // If user has not authenticated or selected session datastore, gate with AuthScreen
  if (!isAuthenticated) {
    return <><PwaStatus context="access" /><AuthScreen /></>;
  }

  const handleSelectOptionFromChain = (opt: OptionQuote, spot: number) => {
    setSelectedOption(opt);
    setSelectedSpot(spot);
    setAnalysisInitialMode('trading');
    setCurrentView('analysis');
  };

  const handleEvaluateOptionFromChain = (opt: OptionQuote, spot: number) => {
    setSelectedOption(opt);
    setSelectedSpot(spot);
    setAnalysisInitialMode('mode2');
    setCurrentView('analysis');
  };

  const handleOrderOptionFromChain = (opt: OptionQuote, spot: number) => {
    setSelectedOption(opt);
    setSelectedSpot(spot);
    setAnalysisInitialMode('trading');
    setCurrentView('analysis');
  };

  return (
    <div className="flex flex-col md:flex-row min-h-screen bg-ss-bg text-ss-text">
      {/* Left persistent navigation */}
      <Navbar
        currentView={currentView}
        onNavigate={setCurrentView}
        expanded={navExpanded}
        onToggleExpanded={() => setNavExpanded((v) => !v)}
        drawerOpen={drawerOpen}
        onDrawerOpenChange={setDrawerOpen}
        isDesktop={isDesktop}
      />

      {/* Main workspace container: inerte mientras el drawer modal está abierto (NAV-04). */}
      <div className="flex-1 flex flex-col min-w-0" inert={drawerOpen || undefined} data-testid="app-content">
        <PwaStatus />
        {!userProfile && <p role="status" className="border-b border-ss-border bg-ss-panel px-4 py-2 text-xs text-ss-warning">Sesión educativa sin cuenta: entradas manuales de práctica, sin tenencias verificadas ni órdenes a brokers.</p>}
        <Header onNavigateToOrders={() => setCurrentView('orders')} />

        <main className="flex-1 p-3 sm:p-6 max-w-7xl w-full mx-auto">
          {currentView === 'access' && <AccessView />}
          {currentView === 'watchlist' && (
            <WatchlistView
              onNavigateToChain={() => setCurrentView('chain')}
              onNavigateToAnalysis={() => setCurrentView('analysis')}
            />
          )}
          {currentView === 'chain' && (
            <ChainView
              onSelectOptionForSimulation={handleSelectOptionFromChain}
              onSelectOptionForEvaluation={handleEvaluateOptionFromChain}
              onSelectOptionForOrder={handleOrderOptionFromChain}
            />
          )}
          {currentView === 'analysis' && (
            <AnalysisView
              initialMode={analysisInitialMode}
              initialOption={selectedOption}
              initialSpot={selectedSpot}
              onNavigateToOrders={() => setCurrentView('orders')}
            />
          )}
          {currentView === 'orders' && <OrdersView />}
          {currentView === 'portfolio' && <PortfolioView />}
          {currentView === 'connections' && <ConnectionsView />}
        </main>
      </div>
    </div>
  );
};

export const App: React.FC<{ initialAuthenticated?: boolean }> = ({ initialAuthenticated = false }) => {
  return (
    <AppProvider initialAuthenticated={initialAuthenticated}>
      {/* Umbrales editables de los cores: compartidos entre vistas y modos durante la sesión de la página (D7). */}
      <CoreThresholdsProvider>
        <MainContent />
      </CoreThresholdsProvider>
    </AppProvider>
  );
};

export default App;
