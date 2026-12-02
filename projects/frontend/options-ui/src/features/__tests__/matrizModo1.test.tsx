// MODO 1 — screener Top 5/10. Componentes REALES + motor de escaneo REAL + proveedor de cores REAL + datos SINTÉTICOS.
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, screen, waitFor } from '@testing-library/react';

vi.mock('lightweight-charts', async () => (await import('./mockLightweightCharts')).lightweightChartsMock);

import type { CoreId } from '@sixseven/contracts';
import { defaultApiClient } from '../../services/api';
import { CORE_LABELS } from '../confluence/confluenceTypes';
import { OpportunityScreenerMode1 } from '../screener/OpportunityScreenerMode1';
import type { ChainRowInput, MarketBundle } from '../screener/screenerTypes';
import { ALL, SELECTIONS, accountFor, bundle, feedsFor, log, mount, now, observationsFor, resetLog, spyProvider, type Strategy } from './matrizFixtures';

beforeAll(resetLog);
beforeEach(() => {
  localStorage.clear();
  vi.stubGlobal('fetch', vi.fn(async () => new Response('{}', { status: 503 })));
  vi.spyOn(defaultApiClient, 'getCoreFeeds').mockImplementation(async (symbol: string, _e?: string, _s?: number, contract?: string) => feedsFor(symbol, contract));
});
afterEach(() => { cleanup(); vi.restoreAllMocks(); vi.unstubAllGlobals(); });

const SYMBOLS = ['AAA', 'BBB', 'CCC', 'DDD', 'EEE'];
const BASES: Record<string, number> = { AAA: 90, BBB: 100, CCC: 110, DDD: 120, EEE: 130, FFF: 95, GGG: 105, HHH: 115, III: 125, JJJ: 135, KKK: 85, LLL: 140 };

function setup(opts: { strategy: Strategy; enabled: CoreId[]; symbols?: string[]; topN?: number; loadMarket?: (s: string) => Promise<MarketBundle>; onSelect?: (...a: unknown[]) => void }) {
  const provider = spyProvider();
  const symbols = opts.symbols ?? SYMBOLS;
  mount(<OpportunityScreenerMode1 provider={provider} now={now}
    loadMarket={opts.loadMarket ?? (async (s) => bundle(s, BASES[s] ?? 100))}
    accountBySymbol={(s: string) => accountFor(s, opts.strategy)}
    strategyObservationsBySymbol={(s: string) => (opts.strategy === 'COVERED_CALL' ? observationsFor(s) : {})}
    {...(opts.onSelect ? { onSelectOpportunity: opts.onSelect as never } : {})} />);
  fireEvent.change(screen.getByLabelText('Estrategia'), { target: { value: opts.strategy } });
  fireEvent.change(screen.getByLabelText('Nombre de watchlist'), { target: { value: 'W' } });
  fireEvent.change(screen.getByLabelText('Símbolos de watchlist'), { target: { value: symbols.join(' ') } });
  fireEvent.click(screen.getByText('Guardar watchlist'));
  fireEvent.change(screen.getByLabelText('Confluencia mínima'), { target: { value: '0' } });
  // Ajusta cada casilla al estado pedido (Estrategia propia parte desactivada en Modo 1).
  for (const id of ALL) { const box = screen.getByLabelText(`Incluir ${CORE_LABELS[id]}`) as HTMLInputElement; if (box.checked !== opts.enabled.includes(id)) fireEvent.click(box); }
  if (opts.topN) fireEvent.change(screen.getByLabelText('Mostrar'), { target: { value: String(opts.topN) } });
  return { provider, symbols };
}
const scan = async () => {
  fireEvent.click(screen.getByText('Iniciar escaneo'));
  await waitFor(() => expect(screen.getByTestId('scan-status').textContent).toContain('COMPLETE'), { timeout: 60000 });
};
const rows = () => [...document.querySelectorAll('[data-testid^="row-"]')].map((el) => (el.getAttribute('data-testid') ?? '').replace('row-', ''));
const confluenceOf = (s: string) => screen.getByTestId(`confluence-${s}`).textContent ?? '';

describe('MODO 1 · cores individuales, combinación y completo (CSP y CC)', () => {
  for (const strategy of ['CASH_SECURED_PUT', 'COVERED_CALL'] as Strategy[]) {
    for (const sel of SELECTIONS) {
      it(`${strategy} · ${sel.name}`, async () => {
        const { provider, symbols } = setup({ strategy, enabled: sel.enabled });
        await scan();
        if (sel.enabled.length === 1 && sel.enabled[0] === 'IA') {
          // IA es un core de síntesis dependiente de cores analíticos (D05 / W-11):
          // Sin cores analíticos activos, IA retorna UNAVAILABLE, por lo que las oportunidades quedan en notEvaluable.
          expect(rows()).toEqual([]);
          const notEval = screen.getByTestId('not-evaluable').textContent ?? '';
          for (const s of symbols) expect(notEval).toContain(s);
          return;
        }
        expect(rows().sort()).toEqual([...symbols].sort());                            // oportunidades CC/CSP generadas
        // sin filtros ocultos: ningún core NO seleccionado se pide al proveedor y todos los seleccionados se evalúan
        const asked = new Set(provider.requests.flatMap((r) => [...(r.only ?? ALL)]));
        for (const id of asked) expect(sel.enabled, `se pidió ${id} sin estar seleccionado`).toContain(id);
        for (const id of sel.enabled) expect(asked.has(id), `${id} seleccionado y nunca evaluado`).toBe(true);
        const first = symbols[0]!;
        const evaluables = Number((screen.getByTestId(`cores-${first}`).textContent ?? '').match(/(\d+) evaluables/)?.[1] ?? NaN);
        expect(evaluables).toBeLessThanOrEqual(sel.enabled.length);
        expect(screen.getByTestId(`contract-${first}`).textContent).not.toContain('sin contrato');
        log(`M1|${strategy}|${sel.name}|filas=${rows().length}|${first}: confluencia=${confluenceOf(first)} cores="${(screen.getByTestId(`cores-${first}`).textContent ?? '').trim()}" contrato=${screen.getByTestId(`contract-${first}`).textContent}`);
      }, 90000);
    }
  }
});

describe('MODO 1 · ranking Top 5 / Top 10', () => {
  const twelve = Object.keys(BASES);
  for (const topN of [5, 10]) {
    it(`Mostrar «Mejores ${topN}»: ${topN} filas ordenadas por confluencia descendente, rango consecutivo`, async () => {
      setup({ strategy: 'CASH_SECURED_PUT', enabled: ALL, symbols: twelve, topN });
      await scan();
      const shown = rows();
      expect(shown).toHaveLength(topN);
      shown.forEach((s, i) => expect(screen.getByTestId(`rank-${s}`).textContent).toBe(String(i + 1)));
      const pcts = shown.map((s) => parseFloat(confluenceOf(s)));
      for (let i = 1; i < pcts.length; i++) expect(pcts[i - 1]!).toBeGreaterThanOrEqual(pcts[i]!);
      log(`M1|TOP_N|${topN}|filas=${shown.length}|orden por confluencia: ${pcts.map((p) => p.toFixed(1)).join(', ')}`);
    }, 120000);
  }
});

describe('MODO 1 · sin filtros ocultos de cores desactivados', () => {
  // Candidato fuera de la banda de ESTRATEGIA_PROPIA (30–45 DTE / delta 0.20–0.35): solo ese core puede excluirlo.
  const offBand = async (s: string): Promise<MarketBundle> => {
    const b = bundle(s);
    const near: ChainRowInput[] = b.chain.map((r) => ({ ...r, expiration: '2026-11-24' })); // 14 DTE
    return { ...b, chain: near.map((r) => ({ ...r, symbol: r.symbol.replace('261218', '261124') })) };
  };
  it('con ESTRATEGIA_PROPIA desactivada, el contrato fuera de banda sí se evalúa y se lista', async () => {
    setup({ strategy: 'CASH_SECURED_PUT', enabled: ['MONTE_CARLO'], symbols: ['AAA'], loadMarket: offBand });
    await scan();
    expect(rows()).toEqual(['AAA']);
    expect(screen.getByTestId('contract-AAA').textContent).toContain('261124');
    log('M1|SIN_FILTRO_OCULTO|ESTRATEGIA_PROPIA desactivada|contrato fuera de banda 30–45 DTE sí se lista y evalúa');
  }, 90000);
});

describe('MODO 1 · selección vacía y transición al análisis', () => {
  it('cero cores: aviso explícito y confluencia NO EVALUABLE, sin simular resultados', async () => {
    const { provider } = setup({ strategy: 'CASH_SECURED_PUT', enabled: [], symbols: ['AAA'] });
    expect(screen.getByTestId('zero-cores-notice').textContent).toContain('Elige al menos un análisis');
    await scan();
    expect(provider.evaluate).not.toHaveBeenCalled();                       // ningún core evaluado
    expect(rows()).toEqual([]);                                             // ninguna oportunidad favorable simulada
    expect(screen.getByTestId('not-evaluable').textContent).toContain('AAA'); // el activo se explica como no evaluable
    log('M1|CERO_CORES|aviso + activo listado como no evaluable, 0 evaluaciones, 0 filas favorables');
  }, 90000);

  it('seleccionar una fila entrega la misma selección y ponderaciones al Modo 2', async () => {
    const onSelect = vi.fn();
    setup({ strategy: 'CASH_SECURED_PUT', enabled: ['TECNICO', 'MONTE_CARLO'], symbols: ['AAA'], onSelect });
    fireEvent.change(screen.getByLabelText(`Peso ${CORE_LABELS.TECNICO}`), { target: { value: '3' } });
    await scan();
    fireEvent.click(screen.getByTestId('row-AAA'));
    expect(onSelect).toHaveBeenCalledTimes(1);
    const [opportunity, selection] = onSelect.mock.calls[0]! as [{ symbol: string; optionSymbol: string }, { enabled: CoreId[]; weights: Record<string, number> }];
    expect(opportunity.symbol).toBe('AAA');
    expect([...selection.enabled].sort()).toEqual(['MONTE_CARLO', 'TECNICO']);
    expect(selection.weights.TECNICO).toBe(3);
    log('M1|TRANSICION_A_MODO2|fila → onSelectOpportunity con contrato, cores y pesos elegidos');
  }, 90000);
});
