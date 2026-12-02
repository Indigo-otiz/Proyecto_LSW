import React from 'react';
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { render, screen, fireEvent, waitFor } from '@testing-library/react';

const api = vi.hoisted(() => ({ getBacktestContracts: vi.fn(), runBacktest: vi.fn(), runAutoBacktest: vi.fn() }));
vi.mock('../../context/AppContext', () => ({ useApp: () => ({ api }) }));
vi.mock('../charts/LightweightCandleChart', () => ({
  LightweightCandleChart: (p: { markers?: unknown[]; strikePrice?: number; breakevenPrice?: number; candles: unknown[] }) => (
    <div data-testid="chart" data-markers={p.markers?.length ?? 0} data-strike={p.strikePrice ?? ''} data-breakeven={p.breakevenPrice ?? ''} data-candles={p.candles.length} />
  ),
}));
import { HistoricalSimulationPanel } from '../backtest/HistoricalSimulationPanel';

const candle = (date: string, close: number) => ({ timestamp: `${date}T00:00:00.000Z`, time: Date.parse(`${date}T00:00:00Z`) / 1000, open: close, high: close + 1, low: close - 1, close, volume: 1000 });
const dates = ['2026-07-01', '2026-07-02', '2026-07-06', '2026-08-21'];
const contractsOk = {
  status: 'OK', symbol: 'AAPL', strategy: 'COVERED_CALL', entrySession: '2026-07-01', asOf: '2026-07-01T20:00:00.000Z', spot: 210, hasOptionHistory: true, provider: 'ALPACA', limitations: [],
  expirations: [{ expiration: '2026-08-21', dte: 51, suggestedStrike: 230, strikes: [
    { strike: 220, contractSymbol: 'A', syntheticContract: false, hasRealPrice: true, premiumPerShare: 6, premiumSource: 'REAL', delta: 0.42 },
    { strike: 230, contractSymbol: 'B', syntheticContract: false, hasRealPrice: true, premiumPerShare: 3.5, premiumSource: 'REAL', delta: 0.29 },
  ] }],
};
function singleResult(premiumSource: 'REAL' | 'ESTIMATED') {
  return {
    status: 'OK', symbol: 'AAPL', strategy: 'COVERED_CALL', appliedParameters: {}, candlesSource: 'ALPACA', provider: 'ALPACA', stockFeed: 'iex',
    candles: dates.map((d, i) => candle(d, 210 + i * 8)),
    markers: [
      { date: '2026-07-01', time: 1, type: 'POSITION_OPENED', tradeId: 't', text: 'Venta CALL 230' },
      { date: '2026-08-21', time: 2, type: 'POSITION_ASSIGNED', tradeId: 't', text: 'ASSIGNED' },
    ],
    limitations: ['Las opciones listadas son americanas.'],
    diagnostics: { ivFailures: 0, daysWithoutData: 0, daysWithoutOptionHistory: 0, firstDateWithOptionHistory: null, daysBlockedByIncompleteCore: 0, staleValuations: 0 },
    contract: { contractSymbol: 'B', optionType: 'CALL', expiration: '2026-08-21', strike: 230, syntheticContract: false },
    levels: { strike: 230, breakEven: 206.5 },
    summary: {
      entrySession: '2026-07-01', exitSession: '2026-08-21', exitReason: 'ASSIGNED', outcome: 'WIN', premiumPerShare: 3.5, premiumSource, grossPremium: 350, netPremium: 350,
      buybackCost: null, fees: 0, optionPnl: -250, stockPnl: 2600, totalPnl: 2350, holdOnlyPnl: 2600, breakEven: 206.5, effectiveCostPerShare: 210, collateral: 21000,
      calendarDays: 51, returnOnCollateralPct: 11.19, annualizedReturnPct: 80.1, worstPnl: -120, bestPnl: 2350, entryDelta: 0.29, entryDeltaReason: null,
    },
    daily: dates.map((d, i) => ({ date: d, asOf: `${d}T20:00:00.000Z`, underlyingClose: 210 + i * 8, optionValue: 3.5, optionValueSource: premiumSource === 'ESTIMATED' || i === 1 ? 'ESTIMATED' : 'REAL', stale: false, optionPnl: 0, stockPnl: i * 800, totalPnl: [0, -120, 900, 2350][i] })),
  };
}

beforeEach(() => {
  api.getBacktestContracts.mockReset().mockResolvedValue(contractsOk);
  api.runBacktest.mockReset().mockResolvedValue(singleResult('REAL'));
  api.runAutoBacktest.mockReset();
});

async function searchAndSimulate() {
  render(<HistoricalSimulationPanel />);
  fireEvent.change(screen.getByLabelText('Fecha de entrada'), { target: { value: '2026-07-01' } });
  fireEvent.click(screen.getByRole('button', { name: 'Buscar contratos de ese día' }));
  await screen.findByTestId('backtest-contracts');
  fireEvent.click(screen.getByRole('button', { name: 'Simular' }));
  return screen.findByTestId('backtest-result');
}

describe('Panel de simulación histórica', () => {
  it('MINOR-3 cambiar el símbolo tras cargar la lista la invalida y no simula con el strike anterior', async () => {
    render(<HistoricalSimulationPanel />);
    fireEvent.change(screen.getByLabelText('Fecha de entrada'), { target: { value: '2026-07-01' } });
    fireEvent.click(screen.getByRole('button', { name: 'Buscar contratos de ese día' }));
    await screen.findByTestId('backtest-contracts');
    fireEvent.change(screen.getByLabelText('Símbolo'), { target: { value: 'msft' } });
    expect(screen.queryByTestId('backtest-contracts')).toBeNull();
    expect(screen.queryByRole('button', { name: 'Simular' })).toBeNull();
    expect(api.runBacktest).not.toHaveBeenCalled();
  });

  it('MINOR-3 descarta la respuesta de una lista pedida antes de cambiar los campos', async () => {
    let resolveList: (v: unknown) => void = () => {};
    api.getBacktestContracts.mockReset().mockImplementationOnce(() => new Promise((r) => { resolveList = r; }));
    render(<HistoricalSimulationPanel />);
    fireEvent.change(screen.getByLabelText('Fecha de entrada'), { target: { value: '2026-07-01' } });
    fireEvent.click(screen.getByRole('button', { name: 'Buscar contratos de ese día' }));
    fireEvent.change(screen.getByLabelText('Estrategia'), { target: { value: 'CASH_SECURED_PUT' } });
    resolveList(contractsOk);
    await new Promise((r) => setTimeout(r, 0));
    expect(screen.queryByTestId('backtest-contracts')).toBeNull();
    expect((screen.getByRole('button', { name: 'Buscar contratos de ese día' }) as HTMLButtonElement).disabled).toBe(false);
  });

  it('MINOR-3 la simulación usa los parámetros con los que se cargó la lista', async () => {
    await searchAndSimulate();
    expect(api.runBacktest).toHaveBeenCalledWith(expect.objectContaining({ symbol: 'AAPL', strategy: 'COVERED_CALL', entryDate: '2026-07-01', premiumPolicy: 'REAL_OR_ESTIMATED', expiration: '2026-08-21', strike: 230 }));
  });

  it('5.1 carga la lista del día de entrada, preselecciona el strike sugerido y arma la solicitud', async () => {
    await searchAndSimulate();
    expect(api.getBacktestContracts).toHaveBeenCalledWith({ symbol: 'AAPL', strategy: 'COVERED_CALL', entryDate: '2026-07-01', premiumPolicy: 'REAL_OR_ESTIMATED' });
    expect((screen.getByLabelText('Strike') as HTMLSelectElement).value).toBe('230');
    expect(screen.getByRole('option', { name: /230 \(sugerido\)/ })).toBeTruthy();
    // [BKT-32-B] los costos viajan siempre de forma explícita, en 0 si no se cambian.
    expect(api.runBacktest).toHaveBeenCalledWith({ symbol: 'AAPL', strategy: 'COVERED_CALL', entryDate: '2026-07-01', expiration: '2026-08-21', strike: 230, contracts: 1, premiumPolicy: 'REAL_OR_ESTIMATED',
      feePerContract: 0, assignmentFee: 0, slippagePerShare: 0 });
  });

  it('BKT-18-A muestra resultado, ganancia, gráfica con marcadores, strike, punto de equilibrio y curva diaria', async () => {
    await searchAndSimulate();
    expect(screen.getByText('Ganó')).toBeTruthy();
    expect(screen.getByTestId('backtest-total').textContent).toContain('2,350.00');
    const chart = screen.getByTestId('chart');
    expect(chart.dataset.markers).toBe('2');
    expect(chart.dataset.strike).toBe('230');
    expect(chart.dataset.breakeven).toBe('206.5');
    expect(screen.getByTestId('pnl-curve')).toBeTruthy();
  });

  it('BKT-18-B distingue la prima y las valoraciones estimadas', async () => {
    api.runBacktest.mockResolvedValue(singleResult('ESTIMATED'));
    await searchAndSimulate();
    expect(screen.getByText('Prima estimada')).toBeTruthy();
    expect(screen.getByTestId('backtest-estimated-note').textContent).toContain('4 de 4');
  });

  it('muestra UNAVAILABLE con su causa y sin cifras', async () => {
    api.runBacktest.mockResolvedValue({ status: 'UNAVAILABLE', reasonCode: 'NO_OPTION_HISTORY', message: 'Sin historia de opciones.', details: {}, provider: null });
    render(<HistoricalSimulationPanel />);
    fireEvent.change(screen.getByLabelText('Fecha de entrada'), { target: { value: '2026-07-01' } });
    fireEvent.click(screen.getByRole('button', { name: 'Buscar contratos de ese día' }));
    await screen.findByTestId('backtest-contracts');
    fireEvent.click(screen.getByRole('button', { name: 'Simular' }));
    expect((await screen.findByTestId('backtest-unavailable')).textContent).toContain('NO_OPTION_HISTORY');
    expect(screen.queryByTestId('backtest-total')).toBeNull();
  });

  it('muestra el error de la lista sin pedir la simulación', async () => {
    api.getBacktestContracts.mockResolvedValue({ status: 'UNAVAILABLE', reasonCode: 'PROVIDER_NOT_CONFIGURED', message: 'Sin proveedor de BARS.', details: {}, provider: null });
    render(<HistoricalSimulationPanel />);
    fireEvent.change(screen.getByLabelText('Fecha de entrada'), { target: { value: '2026-07-01' } });
    fireEvent.click(screen.getByRole('button', { name: 'Buscar contratos de ese día' }));
    expect((await screen.findByTestId('backtest-unavailable')).textContent).toContain('PROVIDER_NOT_CONFIGURED');
    expect(screen.queryByRole('button', { name: 'Simular' })).toBeNull();
  });

  it('BKT-26-A la pestaña automática muestra tabla, ganadoras, perdedoras, total y marcadores', async () => {
    api.runAutoBacktest.mockResolvedValue({
      status: 'OK', symbol: 'AAPL', strategy: 'CASH_SECURED_PUT', appliedParameters: {}, candlesSource: 'ALPACA', provider: 'ALPACA', stockFeed: 'iex', limitations: [],
      candles: dates.map((d) => candle(d, 230)),
      markers: [{ date: '2026-07-01', time: 1, type: 'POSITION_OPENED', tradeId: 'a', text: 'x' }, { date: '2026-08-21', time: 2, type: 'POSITION_EXPIRED', tradeId: 'a', text: 'y' }],
      diagnostics: { ivFailures: 0, daysWithoutData: 0, daysWithoutOptionHistory: 0, firstDateWithOptionHistory: '2026-07-01', daysBlockedByIncompleteCore: 0, staleValuations: 0 },
      trades: [
        { tradeId: 'a', entryDate: '2026-07-01', expiration: '2026-08-21', exitSession: '2026-08-21', strike: 220, contractSymbol: 'P1', syntheticContract: false, premiumPerShare: 3.5, premiumSource: 'REAL', entryDelta: -0.28, confluencePct: 100, exitReason: 'EXPIRED', outcome: 'WIN', totalPnl: 350, collateral: 22000, returnOnCollateralPct: 1.59 },
        { tradeId: 'b', entryDate: '2026-08-24', expiration: '2026-10-16', exitSession: '2026-10-16', strike: 220, contractSymbol: null, syntheticContract: true, premiumPerShare: 3.5, premiumSource: 'ESTIMATED', entryDelta: -0.3, confluencePct: 100, exitReason: 'ASSIGNED', outcome: 'LOSS', totalPnl: -650, collateral: 22000, returnOnCollateralPct: -2.95 },
      ],
      summary: { trades: 2, wins: 1, losses: 1, neutral: 0, winRatePct: 50, totalPnl: -300, maxCollateral: 22000, totalReturnPct: -1.3636, estimatedPremiumTrades: 1, sessionsEvaluated: 80 },
    });
    render(<HistoricalSimulationPanel />);
    fireEvent.click(screen.getByRole('tab', { name: 'Automático' }));
    fireEvent.change(screen.getByLabelText('Desde'), { target: { value: '2026-01-02' } });
    fireEvent.change(screen.getByLabelText('Hasta'), { target: { value: '2026-10-30' } });
    fireEvent.click(screen.getByRole('button', { name: 'Ejecutar backtest automático' }));
    await screen.findByTestId('backtest-auto-result');
    expect(api.runAutoBacktest).toHaveBeenCalledWith(expect.objectContaining({ symbol: 'AAPL', strategy: 'CASH_SECURED_PUT', start: '2026-01-02', end: '2026-10-30', confluence: expect.objectContaining({ enabled: true, thresholdPct: 60 }) }));
    expect(screen.getByTestId('auto-trades').textContent).toBe('2');
    expect(screen.getByText('1 / 1')).toBeTruthy();
    expect(screen.getByTestId('auto-total').textContent).toContain('-1.36 %');
    expect(screen.getByTestId('auto-trades-table').querySelectorAll('tbody tr')).toHaveLength(2);
    expect(screen.getByText('estimada')).toBeTruthy();
    expect(screen.getByTestId('chart').dataset.markers).toBe('2');
  });
});

describe('v2-integridad-simulacion-historica · costos, procedencia y reglas (BKT-32…BKT-35)', () => {
  const autoResult = (appliedParameters: Record<string, unknown>) => ({
    status: 'OK', symbol: 'AAPL', strategy: 'CASH_SECURED_PUT', appliedParameters, candlesSource: 'ALPACA', provider: 'ALPACA', stockFeed: 'iex', limitations: [],
    candles: dates.map((d) => candle(d, 230)), markers: [],
    diagnostics: { ivFailures: 0, daysWithoutData: 0, daysWithoutOptionHistory: 0, firstDateWithOptionHistory: '2026-07-01', daysBlockedByIncompleteCore: 0, staleValuations: 0 },
    trades: [], summary: { trades: 0, wins: 0, losses: 0, neutral: 0, winRatePct: null, totalPnl: 0, maxCollateral: null, totalReturnPct: null, estimatedPremiumTrades: 0, sessionsEvaluated: 80 },
  });
  const runAuto = async () => {
    render(<HistoricalSimulationPanel />);
    fireEvent.click(screen.getByRole('tab', { name: 'Automático' }));
    fireEvent.change(screen.getByLabelText('Desde'), { target: { value: '2026-01-02' } });
    fireEvent.change(screen.getByLabelText('Hasta'), { target: { value: '2026-10-30' } });
  };

  it('BKT-32-A comisión 0,65 y deslizamiento 0,02: se envían y el resumen los muestra como aplicados', async () => {
    api.runBacktest.mockResolvedValue({ ...singleResult('REAL'), appliedParameters: { feePerContract: 0.65, assignmentFee: 0, slippagePerShare: 0.02 } });
    render(<HistoricalSimulationPanel />);
    fireEvent.change(screen.getByLabelText('Fecha de entrada'), { target: { value: '2026-07-01' } });
    fireEvent.click(screen.getByRole('button', { name: 'Buscar contratos de ese día' }));
    await screen.findByTestId('backtest-contracts');
    fireEvent.change(screen.getByLabelText('Comisión por contrato (USD, supuesto)'), { target: { value: '0.65' } });
    fireEvent.change(screen.getByLabelText('Deslizamiento por acción (USD, supuesto)'), { target: { value: '0.02' } });
    fireEvent.click(screen.getByRole('button', { name: 'Simular' }));
    await screen.findByTestId('backtest-result');
    expect(api.runBacktest).toHaveBeenCalledWith(expect.objectContaining({ feePerContract: 0.65, assignmentFee: 0, slippagePerShare: 0.02 }));
    const applied = screen.getByTestId('backtest-applied-costs').textContent!;
    expect(applied).toContain('no confirmados por el broker');
    expect(applied).toMatch(/0[.,]65/);
    expect(applied).not.toContain('no incluye comisiones');
  });

  it('BKT-32-B costos en 0: los campos muestran 0 y el resumen dice que no se incluyen y que no son del broker', async () => {
    api.runBacktest.mockResolvedValue({ ...singleResult('REAL'), appliedParameters: { feePerContract: 0, assignmentFee: 0, slippagePerShare: 0 } });
    await searchAndSimulate();
    for (const label of ['Comisión por contrato (USD, supuesto)', 'Comisión de asignación (USD, supuesto)', 'Deslizamiento por acción (USD, supuesto)']) {
      expect((screen.getByLabelText(label) as HTMLInputElement).value).toBe('0');
    }
    const applied = screen.getByTestId('backtest-applied-costs').textContent!;
    expect(applied).toContain('Comisión y deslizamiento simulados en $0.00');
    expect(applied).toContain('no es una rentabilidad neta real');
    expect(applied).toContain('no confirmados por el broker');
  });

  it('BKT-32-D rev. 3: costos en una sección avanzada cerrada por defecto, con $0.00 simulado PAPER en el resumen', async () => {
    render(<HistoricalSimulationPanel />);
    fireEvent.change(screen.getByLabelText('Fecha de entrada'), { target: { value: '2026-07-01' } });
    fireEvent.click(screen.getByRole('button', { name: 'Buscar contratos de ese día' }));
    await screen.findByTestId('backtest-contracts');
    const advanced = screen.getByTestId('backtest-costs-advanced') as HTMLDetailsElement;
    expect(advanced.open).toBe(false); // el usuario común no necesita abrirla
    expect(screen.getByTestId('backtest-costs-summary').textContent).toContain('Comisión y deslizamiento simulados PAPER: $0.00 (supuesto)');
    // Los supuestos siguen siendo editables para reproducir escenarios y viajan explícitos (ver BKT-32-A).
    expect((screen.getByLabelText('Comisión por contrato (USD, supuesto)') as HTMLInputElement).value).toBe('0');
    fireEvent.change(screen.getByLabelText('Comisión por contrato (USD, supuesto)'), { target: { value: '0.65' } });
    expect(screen.getByTestId('backtest-costs-summary').textContent).toContain('Costos simulados personalizados');
  });

  it('BKT-32-C valor negativo: no se envía la solicitud y se señala el campo', async () => {
    render(<HistoricalSimulationPanel />);
    fireEvent.change(screen.getByLabelText('Fecha de entrada'), { target: { value: '2026-07-01' } });
    fireEvent.click(screen.getByRole('button', { name: 'Buscar contratos de ese día' }));
    await screen.findByTestId('backtest-contracts');
    fireEvent.change(screen.getByLabelText('Comisión por contrato (USD, supuesto)'), { target: { value: '-1' } });
    expect(screen.getByTestId('backtest-costs-invalid').textContent).toContain('Comisión por contrato (USD, supuesto)');
    expect((screen.getByTestId('backtest-costs-advanced') as HTMLDetailsElement).open).toBe(true); // el error no queda oculto
    expect((screen.getByRole('button', { name: 'Simular' }) as HTMLButtonElement).disabled).toBe(true);
    fireEvent.click(screen.getByRole('button', { name: 'Simular' }));
    expect(api.runBacktest).not.toHaveBeenCalled();
  });

  it('BKT-33-A prima de cierre observado: rótulo y ayuda, sin términos de ejecución', async () => {
    await searchAndSimulate();
    expect(screen.getByTestId('backtest-premium').textContent).toContain('cierre diario observado');
    expect(screen.getByTestId('backtest-premium-help').textContent).toContain('no es un precio de ejecución garantizado');
    const result = screen.getByTestId('backtest-result').textContent!;
    expect(result).not.toMatch(/ejecutada|real cobrada|\(real\)/i);
    expect(screen.getByRole('option', { name: 'Cierre observado o estimada' })).toBeTruthy();
  });

  it('BKT-33 prima estimada: rótulo Black-Scholes', async () => {
    api.runBacktest.mockResolvedValue(singleResult('ESTIMATED'));
    await searchAndSimulate();
    expect(screen.getByTestId('backtest-premium').textContent).toContain('estimada (Black-Scholes)');
  });

  it('BKT-34-A el automático muestra reglas aplicadas y no aplicadas, sin presentarse como evaluación completa', async () => {
    api.runAutoBacktest.mockResolvedValue(autoResult({ feePerContract: 0, assignmentFee: 0, slippagePerShare: 0,
      strategyRules: { applied: ['EP-04 · DTE', 'EP-05 · delta'], notApplied: ['EP-09 · rendimiento anualizado mínimo'] } }));
    await runAuto();
    fireEvent.click(screen.getByRole('button', { name: 'Ejecutar backtest automático' }));
    await screen.findByTestId('backtest-auto-result');
    expect(api.runAutoBacktest).toHaveBeenCalledWith(expect.objectContaining({ feePerContract: 0, assignmentFee: 0, slippagePerShare: 0 }));
    const rules = screen.getByTestId('auto-strategy-rules').textContent!;
    expect(rules).toContain('no es una evaluación completa de Estrategia propia');
    expect(rules).toContain('Aplica: EP-04 · DTE · EP-05 · delta');
    expect(rules).toContain('No aplica: EP-09 · rendimiento anualizado mínimo');
  });

  it('BKT-35-A sin acciones de orden: ni botones ni llamadas que lleven a Mesa de Órdenes o vista previa', async () => {
    await searchAndSimulate();
    const labels = screen.getAllByRole('button').map((b) => b.textContent ?? '');
    expect(labels.join(' | ')).not.toMatch(/orden|operar|preparar|mesa|transmit|vista previa/i);
    expect(Object.keys(api)).toEqual(['getBacktestContracts', 'runBacktest', 'runAutoBacktest']);
  });
});
