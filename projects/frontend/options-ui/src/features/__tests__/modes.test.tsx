import React from 'react';
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { render, screen, fireEvent, waitFor, within } from '@testing-library/react';

vi.mock('lightweight-charts', async () => (await import('./mockLightweightCharts')).lightweightChartsMock);

import { AppProvider } from '../../context/AppContext';
import { defaultApiClient } from '../../services/api';
import { OpportunityScreenerMode1 } from '../screener/OpportunityScreenerMode1';
import { AssetDetailMode2 } from '../screener/AssetDetailMode2';
import { StrategyRecommenderMode3 } from '../screener/StrategyRecommenderMode3';
import { OrderPreviewModal } from '../screener/OrderPreviewModal';
import { AiExplainerDrawer } from '../explainer/AiExplainerDrawer';
import { CoreDiagnosisCard, CoreDiagnosisGrid } from '../screener/CoreDiagnosisCard';
import { REGULATORY_NOTICE } from '../explainer/explainerText';
import { computeConfluence } from '../confluence/confluenceAdapter';
import { CORE_IDS } from '../confluence/confluenceTypes';
import { WATCHLIST_STORAGE_KEY } from '../screener/watchlistStore';
import { ALL_IDS, bundleFixture, dto } from './helpers';

const wrap = (ui: React.ReactElement) => render(<AppProvider>{ui}</AppProvider>);

let fetchCalls: { url: string; method: string }[] = [];
beforeEach(() => {
  // Los fixtures de este archivo están fechados el 2026-11-10: sin reloj fijo caducan por la política de frescura de 4 días.
  vi.useFakeTimers({ toFake: ['Date'] }); vi.setSystemTime(new Date('2026-11-10T21:00:00.000Z'));
  fetchCalls = [];
  localStorage.clear();
  vi.stubGlobal('fetch', vi.fn(async (url: string, init?: RequestInit) => {
    fetchCalls.push({ url: String(url), method: init?.method ?? 'GET' });
    return new Response(JSON.stringify({ status: 'error', error: { message: 'no backend in tests' } }), { status: 503 });
  }));
});
afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

describe('Modo 1: screener (task 4.1 / 4.2 / 4.3)', () => {
  const symbols = ['AAPL', 'MSFT'];
  const loadMarket = async (s: string) => bundleFixture(s);

  it('muestra IDLE, escanea, informa progreso/contadores y llega a COMPLETE con filas ordenables', async () => {
    const onSelect = vi.fn();
    wrap(<OpportunityScreenerMode1 loadMarket={loadMarket} onSelectOpportunity={onSelect} now={() => '2026-11-10T21:00:00.000Z'} />);
    expect(screen.getByTestId('scan-status').textContent).toContain('IDLE');
    expect(screen.getByTestId('empty-table').textContent).toContain('Inicia un escaneo');

    // universo propio de 2 activos mediante watchlist
    fireEvent.change(screen.getByLabelText('Nombre de watchlist'), { target: { value: 'Mis 2' } });
    fireEvent.change(screen.getByLabelText('Símbolos de watchlist'), { target: { value: symbols.join(', ') } });
    fireEvent.click(screen.getByText('Guardar watchlist'));
    expect((screen.getByLabelText('Universo') as HTMLSelectElement).value).toBe('Mis 2');
    // sin umbrales para que las oportunidades sintéticas sean visibles
    fireEvent.change(screen.getByLabelText('Confluencia mínima'), { target: { value: '0' } });

    fireEvent.click(screen.getByText('Iniciar escaneo'));
    await waitFor(() => expect(screen.getByTestId('scan-status').textContent).toContain('COMPLETE'), { timeout: 15000 });
    expect(screen.getByTestId('scan-counters').textContent).toContain('Activos escaneados 2/2');
    expect(screen.getByTestId('scan-counters').textContent).toContain('finalistas Monte Carlo 2/2');
    expect(screen.getByTestId('row-AAPL')).toBeDefined();
    expect(screen.getByTestId('row-MSFT')).toBeDefined();
    // PoP real (10,000 trayectorias) solo en finalistas -> aparece un porcentaje
    expect(within(screen.getByTestId('row-AAPL')).getAllByText(/%$/).length).toBeGreaterThan(0);

    fireEvent.click(screen.getByTestId('row-AAPL'));
    expect(onSelect).toHaveBeenCalledWith(expect.objectContaining({ symbol: 'AAPL', finalist: true }), expect.objectContaining({ enabled: expect.any(Array) })); // rev. 7: no viaja ninguna declaración
  }, 30000);

  it('un fallo de carga de un activo se informa como omitido y el resto se muestra', async () => {
    const mixed = async (s: string) => { if (s === 'BAD') throw new Error('HTTP 503'); return bundleFixture(s); };
    wrap(<OpportunityScreenerMode1 loadMarket={mixed} now={() => '2026-11-10T21:00:00.000Z'} />);
    fireEvent.change(screen.getByLabelText('Nombre de watchlist'), { target: { value: 'X' } });
    fireEvent.change(screen.getByLabelText('Símbolos de watchlist'), { target: { value: 'AAPL BAD' } });
    fireEvent.click(screen.getByText('Guardar watchlist'));
    fireEvent.change(screen.getByLabelText('Confluencia mínima'), { target: { value: '0' } });
    fireEvent.click(screen.getByText('Iniciar escaneo'));
    await waitFor(() => expect(screen.getByTestId('scan-status').textContent).toContain('COMPLETE'), { timeout: 15000 });
    expect(screen.getByTestId('skipped').textContent).toContain('BAD: HTTP 503');
    expect(screen.getByTestId('row-AAPL')).toBeDefined();
  }, 30000);

  it('watchlists: se guardan en localStorage, se recuperan al montar y se eliminan (4.3)', () => {
    const first = wrap(<OpportunityScreenerMode1 loadMarket={loadMarket} />);
    fireEvent.change(screen.getByLabelText('Nombre de watchlist'), { target: { value: 'Tech' } });
    fireEvent.change(screen.getByLabelText('Símbolos de watchlist'), { target: { value: 'nvda, amd' } });
    fireEvent.click(screen.getByText('Guardar watchlist'));
    expect(JSON.parse(localStorage.getItem(WATCHLIST_STORAGE_KEY)!)).toEqual([{ name: 'Tech', symbols: ['NVDA', 'AMD'] }]);
    first.unmount();

    wrap(<OpportunityScreenerMode1 loadMarket={loadMarket} />);
    expect(within(screen.getByTestId('watchlists')).getByText('NVDA, AMD')).toBeDefined();
    fireEvent.click(screen.getByText('Eliminar'));
    expect(JSON.parse(localStorage.getItem(WATCHLIST_STORAGE_KEY)!)).toEqual([]);
  });

  it('rechaza guardar una watchlist sin nombre o sin símbolos válidos', () => {
    wrap(<OpportunityScreenerMode1 loadMarket={loadMarket} />);
    fireEvent.click(screen.getByText('Guardar watchlist'));
    expect(screen.getByRole('status').textContent).toContain('nombre');
  });
});

describe('Modo 2: evaluación detallada (task 5.1 / 5.2)', () => {
  it('vía directa: carga mercado, evalúa los 7 cores, muestra gráfica, cadena, confluencia y 7 fichas', async () => {
    // D-Q(a): fecha contractual sintética explícita para conservar este recorrido positivo.
    const loadMarket = vi.fn(async (s: string) => {
      const bundle = bundleFixture(s);
      return { ...bundle, chain: bundle.chain.map((row) => ({ ...row, quoteObservedAt: '2026-11-10T20:59:00.000Z' })) };
    });
    wrap(<AssetDetailMode2 initialSymbol="AAPL" loadMarket={loadMarket} now={() => '2026-11-10T21:00:00.000Z'} />);
    await waitFor(() => expect(screen.getByTestId('core-grid')).toBeDefined(), { timeout: 15000 });
    expect(loadMarket).toHaveBeenCalledWith('AAPL');
    for (const id of ALL_IDS) expect(screen.getByTestId(`card-${id}`)).toBeDefined();
    expect(screen.getByTestId('lw-chart')).toBeDefined();
    expect(screen.getByTestId('chain-selector').textContent).toContain('Cadena de opciones');
    expect(screen.getByTestId('confluence-panel')).toBeDefined();
    // C05 y C06 sin proveedor de datos -> UNAVAILABLE, nunca inventados
    expect(within(screen.getByTestId('card-NOTICIAS')).getByText('UNAVAILABLE')).toBeDefined();
    expect(within(screen.getByTestId('card-FUNDAMENTAL')).getByText('UNAVAILABLE')).toBeDefined();
    // Monte Carlo evaluado con 10,000 trayectorias
    expect(['PASS', 'FAIL']).toContain(within(screen.getByTestId('card-MONTE_CARLO')).getByText(/^(PASS|FAIL)$/).textContent);
    expect(screen.getByTestId('compute-time').textContent).toMatch(/\d+ ms/);
  }, 30000);

  it('vía screener: una oportunidad seleccionada precarga ticker, estrategia y contrato', async () => {
    const { runStagedScan } = await import('../screener/scanEngine');
    const { LocalCoreEvaluationProvider } = await import('../confluence/coreProvider');
    const { DEFAULT_FILTERS } = await import('../screener/screenerTypes');
    const out = await runStagedScan(['MSFT'], 'CASH_SECURED_PUT', { ...DEFAULT_FILTERS, minAnnualizedPct: 0 },
      { loadMarket: async (s) => bundleFixture(s), provider: new LocalCoreEvaluationProvider(), yieldToUi: async () => {} }, () => {});
    const opportunity = out.opportunities[0]!;
    wrap(<AssetDetailMode2 initialOpportunity={opportunity} loadMarket={async (s) => bundleFixture(s)} />);
    await waitFor(() => expect(screen.getByTestId('core-grid')).toBeDefined(), { timeout: 15000 });
    expect((screen.getByLabelText('Ticker') as HTMLInputElement).value).toBe('MSFT');
    expect(screen.getByText(/Desde screener/)).toBeDefined();
    expect((screen.getByLabelText('Strike') as HTMLSelectElement).value).toBe(opportunity.optionSymbol);
  }, 30000);

  it('sin cotización spot informa el error y no inventa contrato ni resultados de mercado', async () => {
    const noSpot = async (s: string) => bundleFixture(s, { spot: null, chain: [], errors: ['Cotización spot no disponible: HTTP 503'] });
    wrap(<AssetDetailMode2 initialSymbol="AAPL" loadMarket={noSpot} />);
    await waitFor(() => expect(screen.getByTestId('mode2-error')).toBeDefined(), { timeout: 15000 });
    expect(screen.getByTestId('mode2-error').textContent).toContain('spot');
    expect(screen.getByText('Cadena no disponible: no se simulan contratos.')).toBeDefined();
    expect(within(screen.getByTestId('card-MONTE_CARLO')).getByText('UNAVAILABLE')).toBeDefined();
  }, 30000);

  it('alternar un core en la confluencia recalcula en cliente sin recargar el mercado', async () => {
    const loadMarket = vi.fn(async (s: string) => bundleFixture(s));
    wrap(<AssetDetailMode2 initialSymbol="AAPL" loadMarket={loadMarket} now={() => '2026-11-10T21:00:00.000Z'} />);
    await waitFor(() => expect(screen.getByTestId('confluence-pct')).toBeDefined(), { timeout: 15000 });
    const before = screen.getByTestId('confluence-label').textContent;
    fireEvent.click(screen.getByLabelText('Activar Monte Carlo (PoP)'));
    expect(screen.getByTestId('confluence-label').textContent).not.toBe(before);
    expect(loadMarket).toHaveBeenCalledTimes(1);
  }, 30000);
});

describe('CoreDiagnosisCard (task 5.2)', () => {
  it('muestra status, señal, score, métricas y limitaciones; UNAVAILABLE con badge y score N/A', () => {
    const r = dto('TECNICO', 'PASS', 0.8, {
      signal: 'SELL',
      evidence: [{ metric: 'TEC.support', observedValue: 98.123456789, thresholdValue: '>= 95', interpretation: 'Soporte' }],
      limitations: ['Solo velas cerradas'],
    });
    const { unmount } = render(<CoreDiagnosisCard coreId="TECNICO" result={r} />);
    expect(screen.getByText('PASS')).toBeDefined();
    expect(screen.getByTestId('signal-TECNICO').textContent).toBe('SELL');
    expect(screen.getByTestId('score-TECNICO').textContent).toBe('0.80');
    expect(screen.getByText(/TEC\.support/)).toBeDefined();
    expect(screen.getByText(/Limitaciones \(1\)/)).toBeDefined();
    unmount();
    render(<CoreDiagnosisCard coreId="NOTICIAS" result={dto('NOTICIAS', 'UNAVAILABLE', 0)} />);
    expect(screen.getByText('Datos incompletos')).toBeDefined();
    expect(screen.getByTestId('score-NOTICIAS').textContent).toBe('N/A');
  });

  it('la rejilla siempre muestra los siete cores, incluso sin resultado', () => {
    render(<CoreDiagnosisGrid results={[dto('TECNICO', 'PASS', 1)]} />);
    for (const id of CORE_IDS) expect(screen.getByTestId(`card-${id}`)).toBeDefined();
    expect(screen.getAllByText('Sin evaluación.')).toHaveLength(CORE_IDS.length - 1);
  });
});

describe('AiExplainerDrawer (task 5.3)', () => {
  it('no conserva explicaciones de un core desactivado tras cambiar selección', () => {
    const results = [dto('TECNICO','FAIL',0), { ...dto('MONTE_CARLO','PASS',0.9), explanation: 'MC_DISABLED_SENTINEL' }];
    render(<AiExplainerDrawer symbol="AAPL" strategy="CASH_SECURED_PUT" results={results} summary={computeConfluence(results, ['TECNICO'])} />);
    expect(screen.queryByText(/MC_DISABLED_SENTINEL/)).toBeNull();
  });

  const results = [dto('TECNICO', 'PASS', 0.9), dto('INDICADORES', 'FAIL', 0.2), dto('NOTICIAS', 'UNAVAILABLE', 0, { limitations: ['Sin proveedor'] })];

  it('muestra narrativa estructurada, la leyenda regulatoria y voto 0', () => {
    const summary = computeConfluence(results, CORE_IDS);
    render(<AiExplainerDrawer symbol="AAPL" strategy="CASH_SECURED_PUT" results={results} summary={summary} />);
    expect(screen.getByTestId('regulatory-notice').textContent).toBe('Herramienta analítica y educativa. No constituye asesoría financiera.');
    expect(REGULATORY_NOTICE).toContain('No constituye asesoría financiera');
    expect(screen.getByText('Lo que favorece la estrategia')).toBeDefined();
    expect(screen.getByText('Lo que merece cautela')).toBeDefined();
    expect(screen.getByText('Datos que faltan')).toBeDefined();
    expect(screen.getByText(/voto en confluencia: 0/)).toBeDefined();
  });

  it('no altera la confluencia: la confluencia se calcula sin el explicador y es idéntica con o sin él', () => {
    const before = computeConfluence(results, CORE_IDS);
    render(<AiExplainerDrawer symbol="AAPL" strategy="CASH_SECURED_PUT" results={results} summary={before} />);
    const after = computeConfluence(results, CORE_IDS);
    expect(after).toEqual(before);
    expect(CORE_IDS).not.toContain('IA_EXPLAINER' as never);
  });

  it('sin datos evaluables no sugiere señal bajista y se puede plegar', () => {
    const none = [dto('FUNDAMENTAL', 'UNAVAILABLE', 0)];
    render(<AiExplainerDrawer symbol="AAPL" strategy="COVERED_CALL" results={none} summary={computeConfluence(none, CORE_IDS)} />);
    expect(screen.getByTestId('explainer-headline').textContent).toContain('sin datos suficientes');
    fireEvent.click(screen.getByRole('button', { name: /Resumen del Analisis/ }));
    expect(screen.queryByTestId('regulatory-notice')).toBeNull();
  });
});

describe('OrderPreviewModal: solo lectura (task 5.4)', () => {
  const params = {
    strategyType: 'CASH_SECURED_PUT' as const, underlyingSymbol: 'AAPL', optionSymbol: 'AAPL261218P00200000', strikePriceUSD: 200,
    expirationDate: '2026-12-18', daysToExpiration: 38, limitPriceUSD: 3.5, contractsCount: 2, estimatedCollateralUSD: 40000,
  };

  it('renderiza los ocho parámetros requeridos sin acciones de envío', () => {
    const onClose = vi.fn();
    render(<OrderPreviewModal isOpen onClose={onClose} params={params} freeBuyingPowerUSD={50000} />);
    const modal = screen.getByTestId('order-preview-modal');
    for (const text of ['Cash-Secured Put', 'AAPL', 'AAPL261218P00200000', '$200.00', '2026-12-18 (38 DTE)', '$3.50', '2', '$40000.00']) {
      expect(within(modal).getByText(text)).toBeDefined();
    }
    const est = screen.getByTestId('preview-sufficiency').textContent ?? '';
    expect(est).toContain('ESTIMACIÓN EDUCATIVA');
    expect(est).toContain('NO verificados con el broker');
    expect(est).not.toMatch(/Colateral suficiente|Colateral insuficiente/);
    expect(screen.getByTestId('preview-estimate').className).not.toMatch(/ss-gain|ss-error/);
    const buttons = within(modal).getAllByRole('button').map((b) => b.textContent);
    expect(buttons).toEqual(['Volver al análisis', 'Cerrar']);
    expect(within(modal).queryByRole('textbox')).toBeNull();
    fireEvent.click(screen.getByText('Cerrar'));
    expect(onClose).toHaveBeenCalled();
  });

  it('indica déficit exacto, cartera no disponible y Covered Call con cobertura en acciones', () => {
    const { rerender } = render(<OrderPreviewModal isOpen onClose={() => {}} params={params} freeBuyingPowerUSD={39000} />);
    expect(screen.getByTestId('preview-sufficiency').textContent).toContain('faltarían $1000.00');
    rerender(<OrderPreviewModal isOpen onClose={() => {}} params={params} freeBuyingPowerUSD={39000} fundsBasis="PLATFORM_LEDGER" />);
    expect(screen.getByTestId('preview-sufficiency').textContent).toContain('libro interno PAPER');
    rerender(<OrderPreviewModal isOpen onClose={() => {}} params={params} freeBuyingPowerUSD={39000} fundsBasis="USER_INPUT" />);
    expect(screen.getByTestId('preview-sufficiency').textContent).toContain('introducido manualmente');
    rerender(<OrderPreviewModal isOpen onClose={() => {}} params={params} freeBuyingPowerUSD={null} />);
    expect(screen.getByTestId('preview-sufficiency').textContent).toContain('PORTFOLIO_UNAVAILABLE');
    rerender(<OrderPreviewModal isOpen onClose={() => {}} params={{ ...params, strategyType: 'COVERED_CALL', optionSymbol: 'AAPL261218C00200000' }} freeBuyingPowerUSD={null} />);
    expect(screen.getByText('200 acciones')).toBeDefined();
    expect(screen.getByTestId('preview-sufficiency').textContent).toContain('acciones en cartera');
  });

  it('cerrado no renderiza nada', () => {
    render(<OrderPreviewModal isOpen={false} onClose={() => {}} params={params} freeBuyingPowerUSD={null} />);
    expect(screen.queryByTestId('order-preview-modal')).toBeNull();
  });
});

describe('Modo 3: recomendador (task 6.1 / 6.2 / 6.3)', () => {
  it('sin cuenta conectada muestra PORTFOLIO_UNAVAILABLE y no simula nada', async () => {
    wrap(<StrategyRecommenderMode3 />);
    fireEvent.click(screen.getByText('Evaluar cartera'));
    await waitFor(() => expect(screen.getByTestId('recommendation')).toBeDefined());
    expect(screen.getAllByText('PORTFOLIO_UNAVAILABLE').length).toBeGreaterThan(0);
    expect(screen.getByTestId('preview-disabled')).toBeDefined();
    expect(screen.queryByTestId('cc-card')).toBeNull();
    expect(fetchCalls.some((c) => /accounts\/.+\/cash/.test(c.url))).toBe(false); // sin cuenta no hay consulta ficticia
  });

  it('simulación educativa rotulada: recomienda CC, calcula contratos y habilita la previsualización', async () => {
    wrap(<StrategyRecommenderMode3 />);
    fireEvent.click(screen.getByRole('tab', { name: 'Simulación educativa' }));
    expect(screen.getByTestId('educational-banner').textContent).toContain('SIMULACIÓN EDUCATIVA');
    fireEvent.change(screen.getByLabelText('Acciones'), { target: { value: '250' } });
    fireEvent.change(screen.getByLabelText('Comprometidas'), { target: { value: '50' } });
    fireEvent.change(screen.getByLabelText('Costo promedio'), { target: { value: '90' } });
    fireEvent.change(screen.getByLabelText('Efectivo libre'), { target: { value: '1000' } });
    fireEvent.change(screen.getByLabelText('Strike CC'), { target: { value: '100' } });
    fireEvent.change(screen.getByLabelText('Strike CSP'), { target: { value: '95' } });
    fireEvent.change(screen.getByLabelText('Vencimiento'), { target: { value: '2026-12-18' } });
    fireEvent.change(screen.getByLabelText('Prima'), { target: { value: '2.1' } });
    fireEvent.click(screen.getByText('Evaluar cartera'));
    await waitFor(() => expect(screen.getByTestId('cc-card')).toBeDefined());
    expect(screen.getByTestId('headline').textContent).toContain('Covered Call viable: hasta 2 contrato(s)');
    expect(screen.getByTestId('cc-card').textContent).toContain('Acciones libres: 200');
    const button = screen.getByText('Ver parámetros (solo lectura)') as HTMLButtonElement;
    expect(button.disabled).toBe(false);
    fireEvent.click(button);
    expect(screen.getByTestId('order-preview-modal').textContent).toContain('AAPL261218C00100000');
  });

  it('déficit exacto de colateral deshabilita la generación de órdenes', async () => {
    wrap(<StrategyRecommenderMode3 />);
    fireEvent.click(screen.getByRole('tab', { name: 'Simulación educativa' }));
    fireEvent.change(screen.getByLabelText('Acciones'), { target: { value: '0' } });
    fireEvent.change(screen.getByLabelText('Costo promedio'), { target: { value: '0' } });
    fireEvent.change(screen.getByLabelText('Efectivo libre'), { target: { value: '9500' } });
    fireEvent.change(screen.getByLabelText('Strike CSP'), { target: { value: '100' } });
    fireEvent.click(screen.getByText('Evaluar cartera'));
    await waitFor(() => expect(screen.getByTestId('csp-card')).toBeDefined());
    expect(screen.getByTestId('csp-card').textContent).toContain('Déficit: $500.00');
    expect((screen.getByText('Ver parámetros (solo lectura)') as HTMLButtonElement).disabled).toBe(true);
    expect(screen.getByTestId('preview-disabled')).toBeDefined();
  });

  it('cuenta conectada con saldo caído -> PORTFOLIO_UNAVAILABLE con el motivo del endpoint', async () => {
    const cash = vi.spyOn(defaultApiClient, 'getAccountCashStrict').mockResolvedValue({ available: false, reason: 'HTTP 500' });
    vi.spyOn(defaultApiClient, 'getPortfolioPositionsStrict').mockResolvedValue({ available: false, reason: 'HTTP 500' });
    const { AppProvider: AP } = await import('../../context/AppContext');
    render(
      <AP>
        <AccountedMode3 />
      </AP>,
    );
    fireEvent.click(screen.getByText('Evaluar cartera'));
    await waitFor(() => expect(screen.getByTestId('snapshot-reasons')).toBeDefined());
    expect(cash).toHaveBeenCalledWith('acc-1');
    expect(screen.getByTestId('snapshot-reasons').textContent).toContain('HTTP 500');
    expect(screen.getAllByText('PORTFOLIO_UNAVAILABLE').length).toBeGreaterThan(0);
  });
});

/** Mode 3 con una cuenta de usuario: se simula el perfil sin pasar por el login. */
function AccountedMode3() {
  return <StrategyRecommenderMode3 accountsOverride={[{ id: 'acc-1', alias: 'Paper', broker: 'ALPACA_PAPER' }]} />;
}
