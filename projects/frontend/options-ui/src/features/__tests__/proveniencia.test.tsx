// PROCEDENCIA VISIBLE: proveedor, fecha de observación, antigüedad y motivo de UNAVAILABLE llegan a la pantalla tal como los entrega el
// backend/contrato (nada se reemplaza por valores de ejemplo). Datos de prueba con cadenas distintivas para detectar sustituciones.
import React from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';

vi.mock('lightweight-charts', async () => (await import('./mockLightweightCharts')).lightweightChartsMock);

import type { CoreResultDTO } from '@sixseven/contracts';
import { defaultApiClient } from '../../services/api';
import { AssetDetailMode2 } from '../screener/AssetDetailMode2';
import { LightweightCandleChart } from '../charts/LightweightCandleChart';
import { CoreDiagnosisCard, CoreDiagnosisGrid, formatFreshness } from '../screener/CoreDiagnosisCard';
import { OpportunityScreenerMode1 } from '../screener/OpportunityScreenerMode1';
import { StrategyRecommenderMode3 } from '../screener/StrategyRecommenderMode3';
import type { MarketBundle } from '../screener/screenerTypes';
import { accountFor, bundle, feedsFor, mount, now, spyProvider } from './matrizFixtures';
import { syntheticCandles } from './helpers';

const result = (over: Partial<CoreResultDTO> = {}): CoreResultDTO => ({
  coreId: 'TECNICO', version: '2.1', symbol: 'AAPL', strategy: 'CASH_SECURED_PUT', timeframe: '1D',
  evaluatedAt: '2026-11-10T21:00:00.000Z', asOf: '2026-11-10T20:59:00.000Z', source: 'PROVEEDOR_NUCLEO_Z', freshnessSeconds: 300,
  status: 'PASS', signal: 'BUY', score: 0.8, confidence: 0.7, explanation: 'Explicación del núcleo.', limitations: [], evidence: [], ...over,
});

// Mercado de prueba con proveedores y fechas DISTINTIVOS: si la UI los sustituye u omite, las aserciones fallan.
const marked = (symbol: string): MarketBundle => {
  const b = bundle(symbol);
  return {
    ...b, chainSource: 'PROVEEDOR_CADENA_Y', spot: { ...b.spot!, source: 'PROVEEDOR_SPOT_X', observedAt: '2026-11-10T20:58:30.000Z' },
    chain: b.chain.map((r) => ({ ...r, quoteObservedAt: '2026-11-10T20:57:10.000Z' })), // fecha de la opción ≠ fecha del spot
    candles: { ...b.candles!, bars: b.candles!.bars.slice(-17), asOf: '2026-11-10T20:30:00.000Z' }, // 17 velas, corte ≠ fetchedAt
  };
};

beforeEach(() => {
  localStorage.clear();
  vi.stubGlobal('fetch', vi.fn(async () => new Response('{}', { status: 503 })));
  vi.spyOn(defaultApiClient, 'getCoreFeeds').mockImplementation(async (symbol: string, _e?: string, _s?: number, contract?: string) => feedsFor(symbol, contract));
});
afterEach(() => { cleanup(); vi.restoreAllMocks(); vi.unstubAllGlobals(); });

describe('CoreDiagnosisCard · procedencia y motivo', () => {
  it('muestra proveedor, corte, antigüedad, timeframe y versión que trae el resultado', () => {
    render(<CoreDiagnosisCard coreId="TECNICO" result={result()} />);
    const text = screen.getByTestId('provenance-TECNICO').textContent ?? '';
    expect(text).toContain('Fuente: PROVEEDOR_NUCLEO_Z');
    expect(text).toContain('corte 2026-11-10T20:59:00.000Z');
    expect(text).not.toContain('2026-11-10T21:00:00.000Z'); // el corte mostrado es el asOf del DTO, no su evaluatedAt
    expect(text).toContain('antigüedad 5 min');
    expect(text).toContain('1D');
    expect(text).toContain('v2.1');
    expect(screen.queryByTestId('unavailable-TECNICO')).toBeNull(); // con datos no se anuncia ningún motivo de ausencia
  });

  it('UNAVAILABLE: indica «Motivo de UNAVAILABLE» y la explicación del contrato; conserva la fuente informada', () => {
    render(<CoreDiagnosisCard coreId="NOTICIAS" result={result({ coreId: 'NOTICIAS', status: 'UNAVAILABLE', signal: 'NONE', score: 0, confidence: 0, source: 'FINNHUB', freshnessSeconds: 90_000,
      explanation: 'No se puede certificar la ausencia de earnings.', limitations: ['Cobertura hasta 2026-12-18'] })} />);
    expect(screen.getByTestId('unavailable-NOTICIAS').textContent).toContain('Motivo de UNAVAILABLE');
    const card = screen.getByTestId('card-NOTICIAS').textContent ?? '';
    expect(card).toContain('No se puede certificar la ausencia de earnings.');
    expect(card).toContain('Fuente: FINNHUB');
    expect(card).toContain('antigüedad 25 h');
    expect(screen.getByTestId('score-NOTICIAS').textContent).toBe('N/A'); // no se muestra un score favorable simulado
  });

  it('la cuadrícula conserva la fuente de cada core y no pinta procedencia en los desactivados ni sin evaluación', () => {
    const results = [result(), result({ coreId: 'INDICADORES', source: 'OTRA_FUENTE' })];
    render(<CoreDiagnosisGrid results={results} disabled={new Set(['MONTE_CARLO'] as const)} />);
    expect(screen.getByTestId('provenance-TECNICO').textContent).toContain('PROVEEDOR_NUCLEO_Z');
    expect(screen.getByTestId('provenance-INDICADORES').textContent).toContain('OTRA_FUENTE');
    expect(screen.queryByTestId('provenance-MONTE_CARLO')).toBeNull();
    expect(screen.queryByTestId('provenance-FUNDAMENTAL')).toBeNull();
  });

  it('formatFreshness no inventa valores', () => {
    expect([formatFreshness(5), formatFreshness(300), formatFreshness(4000), formatFreshness(90_000), formatFreshness(400_000)]).toEqual(['5 s', '5 min', '67 min', '25 h', '5 d']);
    expect(formatFreshness(-1)).toBe('desconocida');
    expect(formatFreshness(Number.NaN)).toBe('desconocida');
  });
});

describe('Modo 1 · columna «Datos» con la procedencia real del mercado', () => {
  it('cada fila muestra proveedor y fecha del spot y de la cotización del contrato tal como llegaron', async () => {
    const provider = spyProvider();
    mount(<OpportunityScreenerMode1 provider={provider} now={now} loadMarket={async (s) => marked(s)} accountBySymbol={(s: string) => accountFor(s, 'CASH_SECURED_PUT')} strategyObservationsBySymbol={() => ({})} />);
    fireEvent.change(screen.getByLabelText('Nombre de watchlist'), { target: { value: 'W' } });
    fireEvent.change(screen.getByLabelText('Símbolos de watchlist'), { target: { value: 'AAA' } });
    fireEvent.click(screen.getByText('Guardar watchlist'));
    fireEvent.change(screen.getByLabelText('Confluencia mínima'), { target: { value: '0' } });
    fireEvent.click(screen.getByText('Iniciar escaneo'));
    await waitFor(() => expect(screen.getByTestId('scan-status').textContent).toContain('COMPLETE'), { timeout: 60000 });
    expect(screen.getByRole('columnheader', { name: 'Datos' })).toBeDefined();
    const cell = screen.getByTestId('data-AAA');
    expect(cell.textContent).toContain('PROVEEDOR_SPOT_X · spot 2026-11-10T20:58:30.000Z');
    expect(cell.textContent).toContain('opción PROVEEDOR_CADENA_Y · 2026-11-10T20:57:10.000Z');
    expect(cell.getAttribute('title')).toContain('Corte de evaluación');
    expect(within(cell).queryByText(/TEST_FIXTURE/)).toBeNull(); // ningún proveedor de ejemplo sustituye al informado
  }, 90000);

  it('sin contrato operable la celda lo dice y no atribuye cotización a ningún proveedor', async () => {
    const provider = spyProvider();
    mount(<OpportunityScreenerMode1 provider={provider} now={now} loadMarket={async (s) => ({ ...marked(s), chain: [] })} accountBySymbol={(s: string) => accountFor(s, 'CASH_SECURED_PUT')} strategyObservationsBySymbol={() => ({})} />);
    fireEvent.change(screen.getByLabelText('Nombre de watchlist'), { target: { value: 'W' } });
    fireEvent.change(screen.getByLabelText('Símbolos de watchlist'), { target: { value: 'AAA' } });
    fireEvent.click(screen.getByText('Guardar watchlist'));
    fireEvent.change(screen.getByLabelText('Confluencia mínima'), { target: { value: '0' } });
    fireEvent.click(screen.getByText('Iniciar escaneo'));
    await waitFor(() => expect(screen.getByTestId('scan-status').textContent).toContain('COMPLETE'), { timeout: 60000 });
    // Sin cadena no hay contrato: el activo no aparece como fila con proveedor de opción atribuido (la ausencia se comprueba, no se omite).
    expect(screen.getByTestId('contract-AAA').textContent).toBe('sin contrato operable');
    expect(screen.getByTestId('data-AAA').textContent).toContain('opción: sin contrato');
    expect(document.body.textContent).not.toContain('opción PROVEEDOR_CADENA_Y');

  }, 90000);
});

describe('Modo 3 · procedencia del análisis', () => {
  it('muestra el corte y la fuente/fecha de la cotización del contrato evaluado, y las fichas traen su fuente', async () => {
    const provider = spyProvider();
    const chain = marked('AAPL').chain;
    const putStrike = String(chain.find((r) => r.optionType === 'PUT')!.strike);
    mount(<StrategyRecommenderMode3 provider={provider} now={now} loadMarket={async (s) => marked(s)} initialEnabled={['TECNICO', 'MONTE_CARLO']} accountEvidence={accountFor('AAPL', 'CASH_SECURED_PUT')} strategyObservations={{}} />);
    fireEvent.click(screen.getByRole('tab', { name: 'Simulación educativa' }));
    const input = (label: string, value: string) => fireEvent.change(screen.getByLabelText(label), { target: { value } });
    input('Acciones', '0'); input('Efectivo libre', '50000'); input('Strike CSP', putStrike); input('Vencimiento', '2026-12-18'); input('Prima', '1.5');
    fireEvent.click(screen.getByText(/Evaluar cores analíticos/));
    await waitFor(() => expect(screen.getByTestId('analysis-context')).toBeDefined(), { timeout: 40000 });
    const prov = screen.getByTestId('analysis-provenance').textContent ?? '';
    expect(prov).toContain('Corte de evaluación: 2026-11-10T21:00:00.000Z');
    expect(prov).toContain('cotización del contrato: PROVEEDOR_CADENA_Y, observada 2026-11-10T20:57:10.000Z');
    expect(screen.getByTestId('provenance-TECNICO').textContent).toMatch(/Fuente: \S+ · corte 2026-11-10T21:00:00\.000Z/);
  }, 90000);
});

describe('LightweightCandleChart · cobertura de las velas', () => {
  it('declara cuántas velas hay y el primer y último instante de la serie recibida', () => {
    const bars = syntheticCandles(17, '2026-11-10T05:00:00.000Z', 100);
    render(<LightweightCandleChart source="ALPACA" candles={bars} timeframe="1Day" />);
    const text = screen.getByTestId('chart-coverage').textContent ?? '';
    expect(text).toContain('17 velas');
    expect(text).toContain(`primera ${bars[0]!.timestamp}`);
    expect(text).toContain(`última ${bars[16]!.timestamp}`);
  });

  it('sin velas no inventa cobertura ni serie de ejemplo', () => {
    render(<LightweightCandleChart source="ALPACA" candles={[]} timeframe="1Day" />);
    expect(screen.queryByTestId('chart-coverage')).toBeNull();
    expect(screen.getByTestId('chart-empty').textContent).toContain('Sin velas disponibles');
  });
});

describe('LightweightCandleChart · procedencia de la serie', () => {
  const bars = syntheticCandles(10, '2026-11-10T05:00:00.000Z', 100);
  it('muestra el proveedor y el corte que informó el backend; CACHE se declara como copia, no lectura en vivo', () => {
    render(<LightweightCandleChart candles={bars} timeframe="1Day" source="CACHE" asOf="2026-11-10T21:00:00.000Z" />);
    const text = screen.getByTestId('chart-source').textContent ?? '';
    expect(text).toContain('Fuente de velas: CACHE');
    expect(text).toContain('corte de la serie 2026-11-10T21:00:00.000Z');
    expect(text).toContain('copia en caché');
    expect(screen.queryByTestId('chart-fallback')).toBeNull();
  });
  it('FALLBACK no es dato real: se avisa y no se dibuja ni se declara cobertura de velas', () => {
    render(<LightweightCandleChart candles={bars} timeframe="1Day" source="FALLBACK" asOf="2026-11-10T21:00:00.000Z" />);
    expect(screen.getByTestId('chart-fallback').textContent).toContain('no son datos de mercado reales');
    expect(screen.queryByTestId('chart-coverage')).toBeNull();
    expect(screen.queryByTestId('chart-empty')).toBeNull();
  });
});

describe('Modo 2 · procedencia del spot y de las velas', () => {
  it('con un mercado de prueba de proveedores distintivos, muestra el spot (fuente, base, observación) y la serie de velas', async () => {
    const provider = spyProvider();
    mount(<AssetDetailMode2 initialSymbol="AAPL" provider={provider} now={now} loadMarket={async (s) => marked(s)} />);
    await waitFor(() => expect(screen.getByTestId('core-grid')).toBeDefined(), { timeout: 30000 });
    const text = document.body.textContent ?? '';
    expect(text).toContain('fuente PROVEEDOR_SPOT_X');
    expect(text).toContain('observado 2026-11-10T20:58:30.000Z');
    expect(text).toContain('última operación');
    expect(screen.getByTestId('chart-source').textContent).toContain('Fuente de velas: ALPACA'); // valor que trae el mercado de prueba
    expect(screen.getByTestId('chart-source').textContent).toContain('corte de la serie 2026-11-10T20:30:00.000Z'); // asOf de las velas ≠ fetchedAt
    expect(screen.getByTestId('chart-coverage').textContent).toContain('17 velas');
    expect(text).not.toContain('Sin fecha de earnings disponible en options_api');
  }, 60000);

  it('velas FALLBACK: la gráfica no las dibuja y el aviso del cargador sigue visible', async () => {
    const provider = spyProvider();
    const fb = (s: string): MarketBundle => { const b = marked(s); return { ...b, candles: { ...b.candles!, source: 'FALLBACK' }, errors: ['Las velas provienen de un respaldo (FALLBACK) y no se tratan como datos reales'] }; };
    mount(<AssetDetailMode2 initialSymbol="AAPL" provider={provider} now={now} loadMarket={async (s) => fb(s)} />);
    await waitFor(() => expect(screen.getByTestId('core-grid')).toBeDefined(), { timeout: 30000 });
    expect(screen.getByTestId('chart-fallback')).toBeDefined();
    expect(screen.getByTestId('data-warnings').textContent).toContain('FALLBACK');
    expect(screen.queryByTestId('chart-coverage')).toBeNull();
  }, 60000);
});
