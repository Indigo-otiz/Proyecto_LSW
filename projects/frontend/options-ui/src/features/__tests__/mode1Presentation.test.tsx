// v2-bui-modo1-simplificacion (M1UX-01…03): presentación de Modo 1. Proveedor de cores y mercado SINTÉTICOS (dobles):
// nada se presenta como dato real. Comprueba que tabla (escritorio) y tarjetas (móvil) consumen la misma colección.
import React from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { fireEvent, render, screen, waitFor, within } from '@testing-library/react';

vi.mock('lightweight-charts', async () => (await import('./mockLightweightCharts')).lightweightChartsMock);

import type { CoreId } from '@sixseven/contracts';
import { AppProvider } from '../../context/AppContext';
import { OpportunityScreenerMode1 } from '../screener/OpportunityScreenerMode1';
import { CORE_IDS } from '../confluence/confluenceTypes';
import type { ICoreEvaluationProvider } from '../confluence/coreProvider';
import { bundleFixture, dto } from './helpers';

const SCORES: Record<string, Partial<Record<CoreId, ['PASS' | 'FAIL' | 'UNAVAILABLE', number]>>> = {
  AAA: { TECNICO: ['PASS', 0.9], INDICADORES: ['FAIL', 0.2], MONTE_CARLO: ['PASS', 0.8] },
  BBB: { TECNICO: ['FAIL', 0.2], INDICADORES: ['PASS', 0.9], MONTE_CARLO: ['PASS', 0.6] },
};
const provider: ICoreEvaluationProvider = {
  id: 'FAKE',
  evaluate: async (req) => (req.only ?? CORE_IDS).map((id) => {
    const [status, score] = SCORES[req.symbol]?.[id] ?? ['UNAVAILABLE', 0];
    return dto(id, status, score, { symbol: req.symbol, strategy: req.strategy, asOf: req.asOf, evaluatedAt: req.evaluatedAt });
  }),
};

const setViewport = (desktop: boolean) => {
  vi.stubGlobal('matchMedia', (query: string) => ({
    matches: query.includes('min-width: 1024px') ? desktop : false, media: query, onchange: null,
    addEventListener: () => {}, removeEventListener: () => {}, addListener: () => {}, removeListener: () => {}, dispatchEvent: () => false,
  }));
};

async function scanWith(loadMarket: (s: string) => Promise<ReturnType<typeof bundleFixture>>, onSelect = vi.fn()) {
  render(<AppProvider><OpportunityScreenerMode1 loadMarket={loadMarket} provider={provider} onSelectOpportunity={onSelect} /></AppProvider>);
  fireEvent.change(screen.getByLabelText('Nombre de watchlist'), { target: { value: 'W' } });
  fireEvent.change(screen.getByLabelText('Símbolos de watchlist'), { target: { value: 'AAA, BBB' } });
  fireEvent.click(screen.getByText('Guardar watchlist'));
  fireEvent.change(screen.getByLabelText('Confluencia mínima'), { target: { value: '0' } });
  fireEvent.click(screen.getByText('Iniciar escaneo'));
  await waitFor(() => expect(screen.getByTestId('scan-status').textContent).toContain('COMPLETE'), { timeout: 15000 });
  return onSelect;
}

beforeEach(() => {
  vi.useFakeTimers({ toFake: ['Date'] }); vi.setSystemTime(new Date('2026-11-10T21:00:00.000Z'));
  localStorage.clear();
  vi.stubGlobal('fetch', vi.fn(async () => new Response('{}', { status: 503 })));
});
afterEach(() => { vi.useRealTimers(); vi.unstubAllGlobals(); vi.restoreAllMocks(); });

describe('M1UX-01 · pasos y conservación de ajustes', () => {
  it('configuración → buscar → resultados, con supuestos arriba y controles existentes', () => {
    setViewport(true);
    render(<AppProvider><OpportunityScreenerMode1 loadMarket={async (s) => bundleFixture(s)} provider={provider} /></AppProvider>);
    const headings = screen.getAllByRole('heading', { level: 3 }).map((h) => h.textContent);
    expect(screen.getByRole('heading', { level: 2 }).textContent).toBe('Buscar oportunidades');
    expect(screen.getByTestId('mode-intro').textContent).toContain('Encuentra oportunidades de Covered Call o Cash-Secured Put');
    expect(Array.from(screen.getByRole('list', { name: 'Cómo funciona' }).querySelectorAll('li')).map((l) => l.textContent?.replace('→', ''))).toEqual(['Configura', 'Busca', 'Analiza candidatos']);
    expect(headings.slice(0, 3)).toEqual(['1Configura la búsqueda', '2Busca', '3Analiza candidatos· 0 de 0 evaluables']);
    expect(screen.queryByLabelText('Rendimiento mínimo')).toBeNull(); // filtro opcional retirado
    for (const label of ['Estrategia', 'Universo', 'Confluencia mínima', 'Mostrar', 'Ordenar por']) expect(screen.getByLabelText(label)).toBeTruthy();
    expect(screen.queryByLabelText('Supuestos del análisis')).toBeNull();
    expect(screen.getByTestId('cores-enabled-count').textContent).toBe(`${CORE_IDS.length} de ${CORE_IDS.length} habilitados · editar pesos`);
    // #171: selector con universos líquidos, defensivos y tech
    expect(Array.from((screen.getByLabelText('Universo') as HTMLSelectElement).options).map((o) => o.value)).toEqual(['__LIQUID__', '__DIVIDEND__', '__TECH__']);
    expect(screen.getByTestId('universe-note').textContent).toContain('Universo predeterminado: 12 símbolos líquidos');
  });
});

describe('M1UX-02 · misma selección en escritorio y móvil', () => {
  it('tabla y tarjetas: mismo orden y valores; Analizar por teclado abre Modo 2 con la oportunidad y la selección', async () => {
    setViewport(true);
    const onDesk = await scanWith(async (s) => bundleFixture(s));
    const deskOrder = screen.getAllByTestId(/^row-/).map((r) => r.dataset.testid!.slice(4));
    const deskConf = deskOrder.map((s) => screen.getByTestId(`confluence-${s}`).textContent);
    const deskContract = deskOrder.map((s) => screen.getByTestId(`contract-${s}`).textContent);
    const btn = screen.getByRole('button', { name: `Analizar ${deskOrder[0]} en Modo 2` });
    btn.focus();
    expect(document.activeElement).toBe(btn);
    fireEvent.click(btn); // activación nativa de un <button> con Enter/Espacio
    expect(onDesk).toHaveBeenCalledTimes(1);
    expect(onDesk.mock.calls[0]![0].symbol).toBe(deskOrder[0]);
    expect(onDesk.mock.calls[0]![1].enabled).toEqual([...CORE_IDS]);
    document.body.innerHTML = '';

    setViewport(false);
    const onMobile = await scanWith(async (s) => bundleFixture(s));
    expect(screen.queryByTestId('opportunity-table')).toBeNull();
    const cards = screen.getAllByTestId(/^card-/);
    expect(cards.map((c) => c.dataset.testid!.slice(5))).toEqual(deskOrder);
    cards.forEach((c, i) => {
      expect(c.textContent).toContain(deskConf[i]!);
      expect(c.textContent).toContain(deskContract[i]!);
      expect(within(c).getByText('Más métricas y procedencia')).toBeTruthy();
      expect(c.textContent).toMatch(/Spot: .*observado/);
      expect(c.textContent).toMatch(/Corte: /);
    });
    fireEvent.click(within(cards[1]!).getByRole('button', { name: `Analizar ${deskOrder[1]} en Modo 2` }));
    expect(onMobile.mock.calls[0]![0].symbol).toBe(deskOrder[1]);
  });

  it('un contrato OCC largo se ajusta dentro de la tarjeta (sin ancho fijo) y la tabla queda en una región desplazable propia', async () => {
    setViewport(false);
    const long = 'BRKB271217P00480000EXTRALARGO';
    await scanWith(async (s) => { const b = bundleFixture(s); return { ...b, chain: b.chain.map((r) => ({ ...r, symbol: `${long}${r.symbol}` })) }; });
    const card = screen.getAllByTestId(/^card-/)[0]!;
    const code = within(card).getByText((t) => t.startsWith(long));
    expect(code.className).toContain('[overflow-wrap:anywhere]');
    document.body.innerHTML = '';
    setViewport(true);
    await scanWith(async (s) => bundleFixture(s));
    const region = screen.getByRole('region', { name: 'Tabla de oportunidades' });
    expect(region.className).toContain('overflow-x-auto');
    expect(region.getAttribute('tabindex')).toBe('0');
  });
});

describe('M1UX-03 · estados diferenciados', () => {
  it('sin búsqueda ≠ terminada sin oportunidades', async () => {
    setViewport(true);
    render(<AppProvider><OpportunityScreenerMode1 loadMarket={async (s) => bundleFixture(s)} provider={provider} /></AppProvider>);
    expect(screen.getByTestId('scan-state').textContent).toContain('Sin búsqueda');
    expect(screen.getByTestId('empty-table').textContent).toBe('Inicia un escaneo para ver oportunidades reales.');
    document.body.innerHTML = '';
    render(<AppProvider><OpportunityScreenerMode1 loadMarket={async (s) => bundleFixture(s)} provider={provider} /></AppProvider>);
    fireEvent.change(screen.getByLabelText('Confluencia mínima'), { target: { value: '100' } });
    fireEvent.click(screen.getByText('Iniciar escaneo'));
    await waitFor(() => expect(screen.getByTestId('scan-status').textContent).toContain('COMPLETE'), { timeout: 15000 });
    expect(screen.getByTestId('scan-state').textContent).toContain('Búsqueda terminada sin oportunidades');
    expect(screen.getByTestId('empty-table').textContent).toBe('Ninguna oportunidad cumple los filtros.');
  });

  it('cadena incompleta: resultado provisional, aviso conservado y sin afirmar exhaustividad', async () => {
    setViewport(true);
    await scanWith(async (s) => ({ ...bundleFixture(s), chainCoverage: { status: 'INCOMPLETE', reason: 'PAGE_LIMIT_REACHED', pagesFetched: 5, maxPages: 5, pageSize: 100, contractsReceived: 500, withoutQuote: 0, withoutGreeks: 0, unpaired: 0 } } as never));
    expect(screen.getByTestId('scan-state').textContent).toContain('Resultados provisionales');
    expect(screen.getByTestId('provisional-summary').textContent).toContain('no es una búsqueda exhaustiva');
  });

  it('error del escaneo: estado de error con la causa recibida', async () => {
    setViewport(true);
    render(<AppProvider><OpportunityScreenerMode1 loadMarket={async (s) => bundleFixture(s)} provider={{ id: 'FAIL', evaluate: async () => { throw new Error('Proveedor de cores caído (doble)'); } }} /></AppProvider>);
    fireEvent.click(screen.getByText('Iniciar escaneo'));
    await waitFor(() => expect(screen.getByTestId('scan-status').textContent).toContain('ERROR'), { timeout: 15000 });
    expect(screen.getByTestId('scan-state').textContent).toContain('La búsqueda falló');
    expect(screen.getByRole('alert').textContent).toContain('Proveedor de cores caído (doble)');
    expect(screen.queryAllByTestId(/^row-/)).toHaveLength(0);
  });
});

describe('Universo: se muestra con alternativas reales (#171)', () => {
  it('con múltiples universos (#171): bloque visible; al guardar una watchlist se añade a las opciones', () => {
    setViewport(true);
    render(<AppProvider><OpportunityScreenerMode1 loadMarket={async (s) => bundleFixture(s)} provider={provider} /></AppProvider>);
    const q = screen.getByTestId('universe-question');
    expect(q.hidden).toBe(false);
    const sel = within(q).getByLabelText('Universo') as HTMLSelectElement;
    expect(sel.value).toBe('__LIQUID__'); // el universo sigue vigente internamente
    expect(screen.getByTestId('universe-note').textContent).toContain('Universo predeterminado'); // procedencia en los detalles
    fireEvent.change(screen.getByLabelText('Nombre de watchlist'), { target: { value: 'Mis tech' } });
    fireEvent.change(screen.getByLabelText('Símbolos de watchlist'), { target: { value: 'AAPL, MSFT' } });
    fireEvent.click(screen.getByText('Guardar watchlist'));
    expect(screen.getByTestId('universe-question').hidden).toBe(false);
    expect(screen.getByTestId('universe-question').textContent).toContain('¿En qué empresas quieres buscar?');
    expect(Array.from((screen.getByLabelText('Universo') as HTMLSelectElement).options).map((o) => o.value)).toEqual(['__LIQUID__', '__DIVIDEND__', '__TECH__', 'Mis tech']);
  });
});

describe('Sin filtro de rendimiento anual mínimo', () => {
  it('las oportunidades con RoC anualizado bajo no se ocultan y el RoC se sigue mostrando', async () => {
    setViewport(true);
    await scanWith(async (s) => bundleFixture(s));
    const rows = screen.getAllByTestId(/^row-/);
    expect(rows.length).toBeGreaterThan(0);
    const rocs = rows.map((r) => Number((r.querySelectorAll('td')[6]?.textContent ?? '').replace('%', '')));
    expect(rocs.every((v) => Number.isFinite(v))).toBe(true);
    expect(rocs.some((v) => v < 15)).toBe(true); // con el 15 % anterior estas filas no aparecían
  });
});
