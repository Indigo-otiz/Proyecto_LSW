// MODO 3 — cartera y recomendación CC/CSP. Componentes REALES + proveedor de cores REAL + datos SINTÉTICOS (cartera educativa
// declarada por el usuario; ninguna cuenta ni saldo de broker real).
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, screen, waitFor } from '@testing-library/react';

vi.mock('lightweight-charts', async () => (await import('./mockLightweightCharts')).lightweightChartsMock);

import type { CoreId } from '@sixseven/contracts';
import { defaultApiClient } from '../../services/api';
import { CORE_LABELS } from '../confluence/confluenceTypes';
import { StrategyRecommenderMode3 } from '../screener/StrategyRecommenderMode3';
import { ALL, SELECTIONS, accountFor, bundle, feedsFor, log, mount, now, observationsFor, resetLog, spyProvider, type Strategy } from './matrizFixtures';

beforeAll(resetLog);
beforeEach(() => {
  localStorage.clear();
  vi.stubGlobal('fetch', vi.fn(async () => new Response('{}', { status: 503 })));
  vi.spyOn(defaultApiClient, 'getCoreFeeds').mockImplementation(async (symbol: string, _e?: string, _s?: number, contract?: string) => feedsFor(symbol, contract));
});
afterEach(() => { cleanup(); vi.restoreAllMocks(); vi.unstubAllGlobals(); });

const input = (label: string, value: string) => fireEvent.change(screen.getByLabelText(label), { target: { value } });

/** Cartera educativa que hace factible CC (300 acciones) o CSP (sin acciones y 50 000 USD libres). */
function mode3(strategy: Strategy, enabled: CoreId[]) {
  const provider = spyProvider();
  mount(<StrategyRecommenderMode3 provider={provider} now={now} loadMarket={async (s) => bundle(s)} initialEnabled={enabled}
    accountEvidence={accountFor('AAPL', strategy)} strategyObservations={strategy === 'COVERED_CALL' ? observationsFor('AAPL') : {}} />);
  fireEvent.click(screen.getByRole('tab', { name: 'Simulación educativa' }));
  // El strike escrito es el de un contrato REAL de la cadena sintética (el Modo 3 no sustituye contratos en silencio).
  const chain = bundle('AAPL').chain;
  const callStrike = String(chain.find((r) => r.optionType === 'CALL')!.strike);
  const putStrike = String(chain.find((r) => r.optionType === 'PUT')!.strike);
  if (strategy === 'COVERED_CALL') { input('Acciones', '300'); input('Costo promedio', '100'); input('Strike CC', callStrike); input('Efectivo libre', '0'); }
  else { input('Acciones', '0'); input('Efectivo libre', '50000'); input('Strike CSP', putStrike); }
  input('Vencimiento', '2026-12-18'); input('Prima', '1.5');
  return provider;
}
const evaluatePortfolio = async () => { fireEvent.click(screen.getByText('Evaluar cartera')); await waitFor(() => expect(screen.getByTestId('recommendation')).toBeDefined(), { timeout: 20000 }); };
const evaluateCores = async () => {
  fireEvent.click(screen.getByText(/Evaluar cores analíticos/));
  await waitFor(() => expect(screen.getByTestId('analysis-context')).toBeDefined(), { timeout: 40000 });
};

describe('MODO 3 · recomendación de cartera CC / CSP', () => {
  it('cartera con 300 acciones: recomienda Covered Call y habilita la previsualización', async () => {
    mode3('COVERED_CALL', ALL);
    await evaluatePortfolio();
    expect(screen.getByTestId('cc-card').textContent).toContain('Covered Call');
    expect(screen.getByTestId('headline').textContent).toMatch(/Covered Call|CC/i);
    expect((screen.getByText('Ver parámetros (solo lectura)') as HTMLButtonElement).disabled).toBe(false);
    log(`M3|CARTERA|CC factible|${screen.getByTestId('headline').textContent}`);
  }, 60000);

  it('cartera sin acciones y con efectivo: recomienda Cash-Secured Put y habilita la previsualización', async () => {
    mode3('CASH_SECURED_PUT', ALL);
    await evaluatePortfolio();
    expect(screen.getByTestId('csp-card').textContent).toContain('Cash-Secured Put');
    expect((screen.getByText('Ver parámetros (solo lectura)') as HTMLButtonElement).disabled).toBe(false);
    log(`M3|CARTERA|CSP factible|${screen.getByTestId('headline').textContent}`);
  }, 60000);

  it('sin cartera no se simula una recomendación favorable', async () => {
    mode3('CASH_SECURED_PUT', ALL);
    input('Efectivo libre', '0'); input('Acciones', '0');
    await evaluatePortfolio();
    expect(screen.getByTestId('recommendation').textContent).toMatch(/SIN RECOMENDACIÓN|no hay|insuficiente|No hay/i);
    expect((screen.getByText('Ver parámetros (solo lectura)') as HTMLButtonElement).disabled).toBe(true);
    log('M3|CARTERA|sin acciones ni efectivo|SIN RECOMENDACIÓN, previsualización deshabilitada');
  }, 60000);
});

describe('MODO 3 · cores seleccionados: individuales, combinación y completo', () => {
  for (const strategy of ['CASH_SECURED_PUT', 'COVERED_CALL'] as Strategy[]) {
    for (const sel of SELECTIONS) {
      it(`${strategy} · ${sel.name}`, async () => {
        const provider = mode3(strategy, sel.enabled);
        await evaluatePortfolio();
        const recommended = screen.getByTestId('headline').textContent;
        await evaluateCores();
        // sin filtros ocultos: el proveedor recibe EXACTAMENTE la selección y la estrategia recomendada
        const request = provider.requests.at(-1)!;
        expect([...(request.only ?? ALL)].sort()).toEqual([...sel.enabled].sort());
        expect(request.strategy).toBe(strategy);
        // el resultado por core se ve en el selector de cores; los no seleccionados no tienen resultado
        fireEvent.click(screen.getByText('Configurar cores participantes…'));
        const row: Record<string, string> = {};
        for (const id of ALL) {
          const text = screen.getByTestId(`row-${id}`).textContent ?? '';
          row[id] = /desactivado/.test(text) ? 'DESACTIVADO' : (text.match(/(UNAVAILABLE|DEGRADED|PASS|FAIL)/)?.[1] ?? 'SIN_ESTADO');
          if (!sel.enabled.includes(id)) expect(row[id]).toBe('DESACTIVADO');
          else expect(['PASS', 'FAIL', 'UNAVAILABLE', 'DEGRADED']).toContain(row[id]);
        }
        expect(screen.getByTestId('analysis-confluence').textContent).toMatch(/Confluencia|NO EVALUABLE/);
        // la viabilidad de la cartera no depende de los cores
        expect(screen.getByTestId('headline').textContent).toBe(recommended);
        log(`M3|${strategy}|${sel.name}|${JSON.stringify(row)}|${screen.getByTestId('analysis-confluence').textContent!.split('·')[0]!.trim()}`);
      }, 90000);
    }
  }

  it('cero cores: no evalúa, avisa y la confluencia queda NO EVALUABLE', async () => {
    const provider = mode3('CASH_SECURED_PUT', []);
    await evaluatePortfolio();
    await evaluateCores();
    for (const request of provider.requests) expect(request.only).toEqual([]);
    expect(screen.getByTestId('analysis-confluence').textContent).toContain('NO EVALUABLE');
    log('M3|CERO_CORES|NO EVALUABLE, ningún core evaluado');
  }, 60000);

  it('los nombres de los siete cores aparecen en el selector con su peso configurable', async () => {
    mode3('CASH_SECURED_PUT', ALL);
    fireEvent.click(screen.getByText('Configurar cores participantes…'));
    for (const id of ALL) expect(screen.getByLabelText(`Peso ${CORE_LABELS[id]}`)).toBeDefined();
  }, 60000);
});

describe('MODO 3 · explicación por core y transición a la orden', () => {
  it('tras evaluar, cada core seleccionado muestra su ficha con estado, explicación y limitaciones; los demás, «Desactivado»', async () => {
    mode3('CASH_SECURED_PUT', ['TECNICO', 'FUNDAMENTAL', 'MONTE_CARLO']);
    await evaluatePortfolio();
    await evaluateCores();
    await waitFor(() => expect(screen.getByTestId('core-grid')).toBeDefined());
    for (const id of ['TECNICO', 'FUNDAMENTAL', 'MONTE_CARLO'] as CoreId[]) {
      const text = screen.getByTestId(`card-${id}`).textContent ?? '';
      expect(text).toMatch(/PASS|FAIL|UNAVAILABLE|DEGRADED/);
      expect(text.length).toBeGreaterThan(60);
    }
    for (const id of ['ESTRATEGIA_PROPIA', 'INDICADORES', 'INSTITUCIONAL', 'NOTICIAS'] as CoreId[]) expect(screen.getByTestId(`card-${id}`).textContent).toMatch(/Desactivado/);
    log('M3|FICHAS_POR_CORE|estado + explicación + limitaciones por core seleccionado; el resto «Desactivado»');
  }, 90000);

  it('previsualizar y continuar entrega los parámetros exactos de la orden (CSP) al flujo de confirmación', async () => {
    const onContinue = vi.fn();
    const provider = spyProvider();
    mount(<StrategyRecommenderMode3 provider={provider} now={now} loadMarket={async (s) => bundle(s)} initialEnabled={ALL}
      accountEvidence={accountFor('AAPL', 'CASH_SECURED_PUT')} onContinueToOrder={onContinue} />);
    fireEvent.click(screen.getByRole('tab', { name: 'Simulación educativa' }));
    input('Acciones', '0'); input('Efectivo libre', '50000'); input('Strike CSP', '95'); input('Vencimiento', '2026-12-18'); input('Prima', '1.5');
    await evaluatePortfolio();
    fireEvent.click(screen.getByText('Ver parámetros (solo lectura)'));
    fireEvent.click(screen.getByText('Continuar a preflight y confirmación'));
    expect(onContinue).toHaveBeenCalledTimes(1);
    expect(onContinue.mock.calls[0]![0]).toMatchObject({ strategyType: 'CASH_SECURED_PUT', underlyingSymbol: 'AAPL', optionSymbol: 'AAPL261218P00095000', strikePriceUSD: 95, limitPriceUSD: 1.5, expirationDate: '2026-12-18' });
    expect(screen.queryByTestId('order-preview-modal')).toBeNull(); // la previsualización se cierra al continuar
    log('M3|TRANSICION_A_ORDEN|previsualización → onContinueToOrder con contrato OCC, strike, prima y vencimiento');
  }, 60000);
});
