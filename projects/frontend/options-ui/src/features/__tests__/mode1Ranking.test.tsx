import React from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { fireEvent, render, screen, waitFor, within } from '@testing-library/react';

vi.mock('lightweight-charts', async () => (await import('./mockLightweightCharts')).lightweightChartsMock);

import type { CoreId } from '@sixseven/contracts';
import { AppProvider } from '../../context/AppContext';
import { OpportunityScreenerMode1 } from '../screener/OpportunityScreenerMode1';
import { AssetDetailMode2 } from '../screener/AssetDetailMode2';
import { StrategyRecommenderMode3 } from '../screener/StrategyRecommenderMode3';
import { evaluateRecommendation, buildEducationalSnapshot } from '../screener/portfolioLogic';
import type { Opportunity } from '../screener/screenerTypes';
import { CoreDiagnosisGrid } from '../screener/CoreDiagnosisCard';
import { ConfluenceToggles } from '../confluence/ConfluenceToggles';
import { CORE_IDS } from '../confluence/confluenceTypes';
import type { CoreEvaluationRequest, ICoreEvaluationProvider } from '../confluence/coreProvider';
import { bundleFixture, dto } from './helpers';

// UI del Modo 1 con selección de cores. Proveedor de cores SINTÉTICO (doble): nada se presenta como dato real.
const wrap = (ui: React.ReactElement) => render(<AppProvider>{ui}</AppProvider>);

// AAA fuerte en técnico, débil en indicadores; BBB al revés; CCC sin datos en todo.
const SCORES: Record<string, Partial<Record<CoreId, ['PASS' | 'FAIL' | 'UNAVAILABLE', number]>>> = {
  AAA: { TECNICO: ['PASS', 0.9], INDICADORES: ['FAIL', 0.2], MONTE_CARLO: ['PASS', 0.8] },
  BBB: { TECNICO: ['FAIL', 0.2], INDICADORES: ['PASS', 0.9], MONTE_CARLO: ['PASS', 0.6] },
  CCC: {},
};
const provider = (calls: CoreEvaluationRequest[] = []): ICoreEvaluationProvider => ({
  id: 'FAKE',
  evaluate: async (req) => {
    calls.push(req);
    return (req.only ?? CORE_IDS).map((id) => {
      const [status, score] = SCORES[req.symbol]?.[id] ?? ['UNAVAILABLE', 0];
      return dto(id, status, score, { symbol: req.symbol, strategy: req.strategy, asOf: req.asOf, evaluatedAt: req.evaluatedAt });
    });
  },
});
const loadMarket = async (s: string) => bundleFixture(s);

beforeEach(() => {
  // Los fixtures de este archivo están fechados el 2026-11-10: sin reloj fijo caducan por la política de frescura de 4 días.
  vi.useFakeTimers({ toFake: ['Date'] }); vi.setSystemTime(new Date('2026-11-10T21:00:00.000Z'));
  localStorage.clear();
  vi.stubGlobal('fetch', vi.fn(async () => new Response('{}', { status: 503 })));
});
afterEach(() => { vi.useRealTimers(); vi.unstubAllGlobals(); vi.restoreAllMocks(); });

async function scan(onSelect = vi.fn(), calls: CoreEvaluationRequest[] = []) {
  wrap(<OpportunityScreenerMode1 loadMarket={loadMarket} provider={provider(calls)} onSelectOpportunity={onSelect} />);
  fireEvent.change(screen.getByLabelText('Nombre de watchlist'), { target: { value: 'W' } });
  fireEvent.change(screen.getByLabelText('Símbolos de watchlist'), { target: { value: 'AAA, BBB, CCC' } });
  fireEvent.click(screen.getByText('Guardar watchlist'));
  fireEvent.change(screen.getByLabelText('Confluencia mínima'), { target: { value: '0' } });
  return { start: async () => { fireEvent.click(screen.getByText('Iniciar escaneo')); await waitFor(() => expect(screen.getByTestId('scan-status').textContent).toContain('COMPLETE'), { timeout: 15000 }); }, onSelect, calls };
}
const rankOf = (sym: string) => screen.queryByTestId(`rank-${sym}`)?.textContent ?? null;
const toggle = (core: string) => fireEvent.click(screen.getByLabelText(`Incluir ${core}`));

describe('Modo 1: ranking con cores seleccionables', () => {
  it('todos los cores por defecto, incluida Estrategia propia (rev. 9); el selector permite activar/desactivar y ajustar pesos', async () => {
    await scan();
    expect(CORE_IDS.every((id) => (within(screen.getByTestId(`core-${id}`)).getByRole('checkbox') as HTMLInputElement).checked)).toBe(true);
    toggle('Fundamental');
    expect((within(screen.getByTestId('core-FUNDAMENTAL')).getByRole('checkbox') as HTMLInputElement).checked).toBe(false);
    expect((screen.getByLabelText('Peso Fundamental') as HTMLInputElement).disabled).toBe(true);
    fireEvent.change(screen.getByLabelText('Peso Soportes y resistencias'), { target: { value: '3' } });
    expect((screen.getByLabelText('Peso Soportes y resistencias') as HTMLInputElement).value).toBe('3');
  });

  it('la tabla se reordena al cambiar la selección o los pesos, y declara que se recalculó sin nuevo escaneo', async () => {
    const t = await scan();
    // Solo técnico + indicadores (sin Monte Carlo) para comparar sobre la misma base.
    for (const label of ['Estrategia propia', 'Fundamental', 'Flujo institucional', 'Noticias y earnings', 'Monte Carlo (PoP)', 'Inteligencia Artificial (Gemini)']) toggle(label);
    await t.start();
    expect(screen.queryByTestId('selection-changed')).toBeNull(); // selección idéntica a la del escaneo
    expect(screen.getByTestId('ranking-notes').textContent).toContain('2 empresas evaluables'); // CCC es no evaluable
    expect(screen.getByTestId('not-evaluable').textContent).toContain('CCC');
    expect(screen.queryByTestId('row-CCC')).toBeNull();

    fireEvent.change(screen.getByLabelText('Peso Soportes y resistencias'), { target: { value: '4' } });
    expect(rankOf('AAA')).toBe('1');
    expect(rankOf('BBB')).toBe('2');
    expect(screen.getByTestId('selection-changed')).toBeDefined();
    fireEvent.change(screen.getByLabelText('Peso Soportes y resistencias'), { target: { value: '1' } });
    fireEvent.change(screen.getByLabelText('Peso Indicadores técnicos'), { target: { value: '4' } });
    expect(rankOf('BBB')).toBe('1');
    expect(rankOf('AAA')).toBe('2');
    // Quitar indicadores: el orden depende solo del técnico y el core quitado ya no cuenta.
    toggle('Indicadores técnicos');
    expect(rankOf('AAA')).toBe('1');
    expect(screen.getByTestId('cores-AAA').textContent).toContain('1 fav. / 1 evaluables · 0 sin datos');
  }, 30000);

  it('un core activado después del escaneo se declara pendiente (no se presenta como evaluación nueva)', async () => {
    const t = await scan();
    for (const label of ['Fundamental', 'Flujo institucional', 'Noticias y earnings', 'Monte Carlo (PoP)', 'Indicadores técnicos', 'Inteligencia Artificial (Gemini)']) toggle(label);
    await t.start();
    toggle('Noticias y earnings'); // no se evaluó en este escaneo
    expect(screen.getByTestId('selection-changed').textContent).toContain('Sin evaluar todavía: Noticias y earnings');
    expect(screen.getByTestId('stage-AAA').textContent).toContain('preliminar');
  }, 30000);

  it('Top 5 / Top 10: el selector recorta la tabla; finalistas de Monte Carlo ≠ Top N', async () => {
    const syms = ['A01', 'A02', 'A03', 'A04', 'A05', 'A06', 'A07', 'A08', 'A09', 'A10', 'A11', 'A12'];
    wrap(<OpportunityScreenerMode1 loadMarket={loadMarket} provider={{ id: 'F', evaluate: async (req) => (req.only ?? CORE_IDS).map((id) => dto(id, 'PASS', 0.6, { symbol: req.symbol, strategy: req.strategy, asOf: req.asOf, evaluatedAt: req.evaluatedAt })) }} />);
    fireEvent.change(screen.getByLabelText('Nombre de watchlist'), { target: { value: 'W12' } });
    fireEvent.change(screen.getByLabelText('Símbolos de watchlist'), { target: { value: syms.join(',') } });
    fireEvent.click(screen.getByText('Guardar watchlist'));
    fireEvent.change(screen.getByLabelText('Confluencia mínima'), { target: { value: '0' } });
    fireEvent.click(screen.getByText('Iniciar escaneo'));
    await waitFor(() => expect(screen.getByTestId('scan-status').textContent).toContain('COMPLETE'), { timeout: 20000 });
    const rows = () => screen.getAllByTestId(/^row-A/).length;
    expect(rows()).toBe(5);
    expect(screen.getByTestId('ranking-notes').textContent).toContain('Mejores 5 de 12');
    fireEvent.change(screen.getByLabelText('Mostrar'), { target: { value: '10' } });
    expect(rows()).toBe(10);
    expect(screen.getByTestId('ranking-notes').textContent).toContain('finalistas = Top pedido al iniciar el escaneo: 5');
  }, 40000);

  it('Top 5 → Top 10 tras el escaneo: los 5 adicionales quedan pendientes hasta completarlos; Top 10 al iniciar simula 10', async () => {
    const calls: CoreEvaluationRequest[] = [];
    const syms = ['A01', 'A02', 'A03', 'A04', 'A05', 'A06', 'A07', 'A08', 'A09', 'A10', 'A11', 'A12'];
    const prov: ICoreEvaluationProvider = { id: 'F', evaluate: async (req) => { calls.push(req); return (req.only ?? CORE_IDS).map((id) => dto(id, 'PASS', 0.6, { symbol: req.symbol, strategy: req.strategy, asOf: req.asOf, evaluatedAt: req.evaluatedAt })); } };
    const mcCalls = () => calls.filter((c) => c.only?.join() === 'MONTE_CARLO').length;
    wrap(<OpportunityScreenerMode1 loadMarket={loadMarket} provider={prov} />);
    fireEvent.change(screen.getByLabelText('Nombre de watchlist'), { target: { value: 'W12' } });
    fireEvent.change(screen.getByLabelText('Símbolos de watchlist'), { target: { value: syms.join(',') } });
    fireEvent.click(screen.getByText('Guardar watchlist'));
    fireEvent.change(screen.getByLabelText('Confluencia mínima'), { target: { value: '0' } });
    fireEvent.click(screen.getByText('Iniciar escaneo'));
    await waitFor(() => expect(screen.getByTestId('scan-status').textContent).toContain('COMPLETE'), { timeout: 20000 });
    expect(mcCalls()).toBe(5);
    expect(screen.queryByTestId('mc-pending')).toBeNull();
    expect(screen.getByTestId('mc-coverage').textContent).toContain('5 de 5');
    fireEvent.change(screen.getByLabelText('Mostrar'), { target: { value: '10' } });
    expect(screen.getByTestId('mc-pending').textContent).toContain('no son equivalentes');
    expect(screen.getByTestId('mc-coverage').textContent).toContain('5 de 10 empresas mostradas simuladas · 5 pendientes');
    fireEvent.click(screen.getByText('Completar Monte Carlo pendiente'));
    await waitFor(() => expect(screen.queryByTestId('mc-pending')).toBeNull(), { timeout: 20000 });
    expect(mcCalls()).toBe(10);
    expect(screen.getByTestId('mc-coverage').textContent).toContain('10 de 10');
    // Top 10 elegido ANTES de escanear: se simulan 10 finalistas
    calls.length = 0;
    fireEvent.click(screen.getByText('Iniciar escaneo'));
    await waitFor(() => expect(screen.getByTestId('scan-counters').textContent).toContain('finalistas Monte Carlo 10/10'), { timeout: 20000 });
    expect(mcCalls()).toBe(10);
  }, 60000);

  it('el criterio de orden es seleccionable (prima, rendimiento, favorables, IV, DTE, PoP)', async () => {
    await scan();
    const options = Array.from((screen.getByLabelText('Ordenar por') as HTMLSelectElement).options).map((o) => o.value);
    expect(options).toEqual(expect.arrayContaining(['confluence', 'premium', 'roc', 'pop', 'favorable', 'iv', 'dte']));
  });

  it('nota de universo: 12 símbolos predeterminados; no declara escaneo del S&P 500', async () => {
    await scan();
    const note = screen.getByTestId('universe-note').textContent!;
    expect(note).toContain('12 símbolos');
    expect(note).toContain('no está implementado');
  });

  it('abrir el análisis detallado entrega la oportunidad y la MISMA selección de cores y pesos', async () => {
    const t = await scan();
    toggle('Fundamental');
    fireEvent.change(screen.getByLabelText('Peso Indicadores técnicos'), { target: { value: '2.5' } });
    await t.start();
    fireEvent.click(screen.getByTestId('row-AAA'));
    expect(t.onSelect).toHaveBeenCalledTimes(1);
    const [o, selection] = t.onSelect.mock.calls[0]!;
    expect(o.symbol).toBe('AAA');
    expect(selection.enabled).toEqual(CORE_IDS.filter((id) => id !== 'FUNDAMENTAL'));
    expect(selection.weights.INDICADORES).toBe(2.5);
  }, 30000);

  it('el escaneo solo evalúa los cores seleccionados; Monte Carlo solo corre si está seleccionado', async () => {
    const calls: CoreEvaluationRequest[] = [];
    const t = await scan(vi.fn(), calls);
    for (const label of ['Estrategia propia', 'Fundamental', 'Flujo institucional', 'Noticias y earnings', 'Indicadores técnicos', 'Monte Carlo (PoP)', 'Inteligencia Artificial (Gemini)']) toggle(label);
    await t.start();
    expect(calls.length).toBeGreaterThan(0);
    expect(calls.every((c) => c.only?.join() === 'TECNICO')).toBe(true);
    expect(screen.getByTestId('scan-counters').textContent).not.toContain('Monte Carlo');
  }, 30000);

  it('sin ningún core seleccionado nada es evaluable: NO EVALUABLE, sin puntuaciones', async () => {
    const t = await scan();
    for (const id of ['Soportes y resistencias', 'Indicadores técnicos', 'Fundamental', 'Flujo institucional', 'Noticias y earnings', 'Monte Carlo (PoP)', 'Inteligencia Artificial (Gemini)']) toggle(id);
    await t.start();
    expect(screen.queryByTestId('row-AAA')).toBeNull();
    expect(screen.getByTestId('not-evaluable').textContent).toContain('AAA');
  }, 30000);
});

describe('Modo 2: mismo significado de selección', () => {
  it('la ficha de un core desactivado muestra «Desactivado» y no participa', () => {
    render(<CoreDiagnosisGrid results={[dto('TECNICO', 'PASS', 0.9)]} disabled={new Set<CoreId>(['TECNICO'])} />);
    expect(within(screen.getByTestId('card-TECNICO')).getByText('Desactivado')).toBeDefined();
    expect(screen.getByTestId('card-TECNICO').textContent).toContain('señales y marcadores están ocultos');
  });

  it('ConfluenceToggles parte de la selección del ranking y notifica los cores activados', () => {
    const onEnabledChange = vi.fn();
    const results = [dto('TECNICO', 'PASS', 0.9), dto('INDICADORES', 'FAIL', 0.2)];
    render(<ConfluenceToggles results={results} initialEnabled={['TECNICO']} initialWeights={{ TECNICO: 2 }} onEnabledChange={onEnabledChange} />);
    expect((screen.getByLabelText('Activar Soportes y resistencias') as HTMLInputElement).checked).toBe(true);
    expect((screen.getByLabelText('Activar Indicadores técnicos') as HTMLInputElement).checked).toBe(false);
    expect((screen.getByLabelText('Peso Soportes y resistencias') as HTMLInputElement).value).toBe('2');
    expect(screen.getByTestId('disabled-INDICADORES').textContent).toContain('desactivado');
    expect(screen.getByTestId('confluence-pct').textContent).toBe('90.0%'); // solo el técnico participa
    expect(Array.from(onEnabledChange.mock.calls.at(-1)![0] as Set<CoreId>)).toEqual(['TECNICO']);
    fireEvent.click(screen.getByLabelText('Activar Indicadores técnicos'));
    expect(screen.getByTestId('confluence-pct').textContent).not.toBe('90.0%');
  });

  it('Modo 2 abierto desde el ranking respeta la selección: core desactivado atenuado y confluencia coherente con la fila', async () => {
    const calls: CoreEvaluationRequest[] = [];
    wrap(<AssetDetailMode2 initialSymbol="AAA" provider={provider(calls)} loadMarket={loadMarket} initialEnabled={['TECNICO', 'INDICADORES']} initialWeights={{ TECNICO: 3 }} />);
    await waitFor(() => expect(screen.getByTestId('confluence-pct')).toBeDefined(), { timeout: 15000 });
    expect(within(screen.getByTestId('card-FUNDAMENTAL')).getByText('Desactivado')).toBeDefined();
    expect(within(screen.getByTestId('card-MONTE_CARLO')).getByText('Desactivado')).toBeDefined();
    // 0.9 (peso 3) y 0.2 (peso 1) → media ponderada 0.725 → misma cuenta que el ranking con esa selección.
    expect(screen.getByTestId('confluence-pct').textContent).toBe('72.5%');
  }, 30000);
});

describe('Modo 3: evaluación analítica informativa, viabilidad de cartera independiente', () => {
  const analysisOpp = (): Opportunity => ({
    id: 'AAA-o', symbol: 'AAA', strategy: 'CASH_SECURED_PUT', optionSymbol: 'AAAO', optionType: 'PUT', strike: 100, expirationDate: '2026-12-18', dte: 38,
    spot: 105, spotSource: 's', spotObservedAt: '2026-11-10T15:00:00.000Z', asOf: '2026-11-10T15:00:00.000Z', premium: 1, premiumNetUSD: 100, rocAnnualizedPct: 20,
    delta: -0.25, iv: 0.3, confluencePct: null, confluenceState: 'NO_EVALUABLE', confluenceLabel: '', popPct: null, monteCarloStatus: 'NOT_RUN', finalist: false, contract: {} as never,
    results: [dto('TECNICO', 'PASS', 0.9, { symbol: 'AAA' }), dto('INDICADORES', 'FAIL', 0.2, { symbol: 'AAA' })],
  });

  it('muestra la confluencia con la selección del ranking solo para el mismo símbolo, sin segundo ranking', () => {
    const selection = { enabled: ['TECNICO' as CoreId], weights: {} };
    wrap(<StrategyRecommenderMode3 analysisContext={{ opportunity: analysisOpp(), selection }} />);
    expect(screen.getByTestId('analysis-confluence').textContent).toContain('Confluencia 90.0%');
    expect(screen.getByTestId('analysis-context').textContent).toContain('no cambia la viabilidad');
    expect(screen.queryByTestId('opportunity-table')).toBeNull();
    fireEvent.change(screen.getByLabelText('Ticker'), { target: { value: 'MSFT' } });
    expect(screen.queryByTestId('analysis-context')).toBeNull(); // otro símbolo: no se reutiliza una evaluación ajena
  });

  it('la viabilidad CC/CSP no depende de la evaluación analítica (solo cartera, acciones y colateral)', () => {
    const snap = buildEducationalSnapshot({ sharesOwned: 200, committedShares: 0, averageCostBasis: 90, freeCash: 5000 });
    const a = evaluateRecommendation(snap, { ccStrike: 100, cspStrike: 50 });
    const b = evaluateRecommendation(snap, { ccStrike: 100, cspStrike: 50 });
    expect(a).toEqual(b);
    expect(a.cc.state).toBe('FEASIBLE');
    expect(evaluateRecommendation(buildEducationalSnapshot({ sharesOwned: 0, committedShares: 0, averageCostBasis: Number.NaN, freeCash: 0 }), { cspStrike: 50 }).csp.state).not.toBe('FEASIBLE');
  });
});
