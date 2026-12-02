// v2-bui-modo3-comparacion (M3UX-01…03). Respuestas de `fetch` SINTÉTICAS (fixtures): ningún backend, broker ni orden real.
import React from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';

vi.mock('lightweight-charts', async () => (await import('./mockLightweightCharts')).lightweightChartsMock);

import { AppProvider } from '../../context/AppContext';
import { defaultApiClient } from '../../services/api';
import { StrategyRecommenderMode3 } from '../screener/StrategyRecommenderMode3';

type Cash = { cents: number; src?: string } | 'FAIL';
let cash: Record<string, Cash> = {};
let positionsFail = false;
let calls: { url: string; method: string }[] = [];

beforeEach(() => {
  localStorage.clear();
  cash = {}; positionsFail = false; calls = [];
  vi.stubGlobal('fetch', vi.fn((url: string, init?: RequestInit) => {
    const u = String(url);
    calls.push({ url: u, method: init?.method ?? 'GET' });
    const m = u.match(/\/accounts\/([^/]+)\/cash/);
    if (m) {
      const r = cash[decodeURIComponent(m[1]!)];
      if (!r || r === 'FAIL') return Promise.resolve(new Response(JSON.stringify({ success: false, error: { message: 'Saldo no disponible (doble)' } }), { status: 503 }));
      return Promise.resolve(new Response(JSON.stringify({ success: true, data: { accountId: m[1], broker: 'ALPACA', accountNumber: 'X', totalCashCents: r.cents, reservedCollateralCents: 0, availableFreeCashCents: r.cents, ...(r.src ? { cashSource: r.src } : {}) } }), { status: 200 }));
    }
    if (u.includes('/portfolio/positions/')) {
      return Promise.resolve(positionsFail
        ? new Response(JSON.stringify({ status: 'error', error: { message: 'Posiciones caídas (doble)' } }), { status: 503 })
        : new Response(JSON.stringify({ status: 'success', data: [] }), { status: 200 }));
    }
    return Promise.resolve(new Response('{}', { status: 503 }));
  }));
});
afterEach(() => { vi.unstubAllGlobals(); vi.restoreAllMocks(); cleanup(); });

const mount = (ids: string[] = [], onContinue?: (p: unknown) => void) => render(
  <AppProvider><StrategyRecommenderMode3 accountsOverride={ids.map((id) => ({ id, alias: id, broker: 'ALPACA_PAPER' }))} {...(onContinue ? { onContinueToOrder: onContinue } : {})} /></AppProvider>,
);
const setField = (label: RegExp | string, v: string) => fireEvent.change(screen.getByLabelText(label), { target: { value: v } });
const evaluate = async () => { fireEvent.click(screen.getByText('Evaluar cartera')); await waitFor(() => expect(screen.getByTestId('recommendation')).toBeDefined()); };
const cc = () => screen.getByTestId('compare-cc');
const csp = () => screen.getByTestId('compare-csp');

describe('M3UX-01 · tarjetas persistentes y estados', () => {
  it('antes de consultar: ambas tarjetas con su requisito y estado pendiente, sin cifras', () => {
    mount();
    expect(screen.getByRole('heading', { level: 2 }).textContent).toBe('Comparar estrategias');
    expect(screen.getByTestId('mode-intro').textContent).toContain('Compara Covered Call y Cash-Secured Put para un activo');
    expect(screen.getByRole('list', { name: 'Cómo funciona' }).querySelectorAll('li')).toHaveLength(3);
    expect(cc().textContent).toContain('Requiere 100 acciones libres por contrato');
    expect(csp().textContent).toContain('100 × strike por contrato');
    expect(screen.getByTestId('compare-cc-pending').textContent).toContain('Pendiente');
    expect(screen.getByTestId('compare-csp-pending').textContent).toContain('Pendiente');
    expect(cc().textContent).not.toMatch(/\$\d|contratos posibles: 0/);
    // contexto delante de la comparación y de los cores
    const [ctx, cmp, cores] = ['mode3-context', 'mode3-compare', 'mode3-cores'].map((id) => screen.getByTestId(id));
    expect(ctx!.compareDocumentPosition(cmp!) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    expect(cmp!.compareDocumentPosition(cores!) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
  });

  it('cartera indisponible: «No calculable» con la causa, nunca capacidad cero', async () => {
    mount();
    await evaluate();
    for (const card of [cc(), csp()]) {
      expect(card.textContent).toContain('No calculable');
      expect(card.textContent).toContain('No hay una cuenta de broker conectada.');
      expect(card.textContent).not.toMatch(/Contratos posibles\s*0/);
    }
  });

  it('cero comprobable ≠ desconocido: 0 acciones manuales da 0 contratos; costo vacío queda «Desconocido»', async () => {
    mount();
    fireEvent.click(screen.getByText('Simulación educativa'));
    setField(/Acciones$/, '0'); setField(/Strike CSP/, '100'); setField(/Efectivo libre/, '10000');
    await evaluate();
    const ccCard = within(cc()).getByTestId('cc-card');
    expect(ccCard.textContent).toMatch(/Acciones libres0/);
    expect(ccCard.textContent).toContain('Costo promedioDesconocido');
    expect(within(csp()).getByTestId('csp-card').textContent).toMatch(/Contratos posibles1/);
  });
});

describe('M3UX-02 · procedencia visible', () => {
  it('simulación educativa: las cifras se identifican como entradas manuales', async () => {
    mount();
    fireEvent.click(screen.getByText('Simulación educativa'));
    setField(/Acciones$/, '200'); setField(/Costo promedio/, '90'); setField(/Strike CC/, '100'); setField(/Efectivo libre/, '5000');
    await evaluate();
    expect(cc().textContent).toContain('Entrada manual (simulación educativa)');
    expect(csp().textContent).toContain('Entrada manual (simulación educativa)');
  });

  it('libro interno y tenencia desconocida: CSP educativo, CC sin respaldo acreditado y sin verificación de broker', async () => {
    cash = { a1: { cents: 5_000_000, src: 'PLATFORM_LEDGER' } };
    mount(['a1']);
    setField(/Strike CSP/, '100');
    await evaluate();
    expect(csp().textContent).toContain('Libro interno de la plataforma (estimación educativa, no verificada)');
    expect(cc().textContent).toContain('Desconocidas');
    expect(cc().textContent).toContain('No informado: el backend no expone tenencias ni costo promedio');
    expect(document.body.textContent).not.toContain('Consultado al broker (solo lectura)');
    expect(screen.getByTestId('unknown-shares-note')).toBeDefined();
  });

  it('[EPC-UI-04] M3-04: saldo BROKER con posiciones fallidas → PORTFOLIO_UNAVAILABLE con datos parciales, sin recomendación ni vista previa', async () => {
    cash = { a1: { cents: 5_000_000, src: 'BROKER' } };
    positionsFail = true;
    mount(['a1']);
    setField(/Strike CSP/, '100');
    await evaluate();
    for (const card of [cc(), csp()]) {
      expect(card.textContent).toContain('No calculable');
      expect(card.textContent).toContain('Posiciones no disponibles: Posiciones caídas (doble).');
      expect(card.textContent).toMatch(/Datos parciales: se leyó un efectivo libre de \$50000\.00 \(consultado al broker en una verificación de solo lectura\)/);
      expect(card.textContent).not.toMatch(/Contratos posibles\s*\d/);
    }
    expect(screen.getByTestId('recommendation').textContent).toContain('PORTFOLIO_UNAVAILABLE');
    expect((screen.getByText('Ver parámetros (solo lectura)') as HTMLButtonElement).disabled).toBe(true);
    expect(document.body.textContent).not.toMatch(/cartera verificada(?! )/i);
  });
});

describe('M3UX-03 · acciones diferenciadas', () => {
  it('«Ver parámetros» abre los parámetros sin escribir ni transmitir; continuar conserva los parámetros', async () => {
    const submit = vi.spyOn(defaultApiClient, 'submitOrder');
    const onContinue = vi.fn();
    mount([], onContinue);
    fireEvent.click(screen.getByText('Simulación educativa'));
    setField(/Acciones$/, '100'); setField(/Costo promedio/, '90'); setField(/Strike CC/, '100'); setField(/Prima/, '2'); setField(/Vencimiento/, '2026-12-18');
    await evaluate();
    expect(screen.getByTestId('mode3-actions').textContent).toContain('lleva a la Mesa de Órdenes como paso separado');
    expect(screen.getByTestId('mode3-actions').textContent).toContain('no queda ligada al destino');
    fireEvent.click(screen.getByText('Ver parámetros (solo lectura)'));
    const modal = screen.getByTestId('order-preview-modal');
    expect(submit).not.toHaveBeenCalled();
    expect(calls.filter((c) => c.method !== 'GET')).toEqual([]);
    const cont = within(modal).queryByRole('button', { name: /Continuar/i });
    expect(cont).not.toBeNull();
    fireEvent.click(cont!);
    expect(onContinue).toHaveBeenCalledWith(expect.objectContaining({ strategyType: 'COVERED_CALL', underlyingSymbol: 'AAPL', strikePriceUSD: 100, expirationDate: '2026-12-18', limitPriceUSD: 2 }));
    expect(submit).not.toHaveBeenCalled();
  });

  it('cores como análisis complementario con sus controles', () => {
    mount();
    const cores = screen.getByTestId('mode3-cores');
    expect(cores.textContent).toContain('Informativo: no cambia la comparación de respaldo ni elige la estrategia.');
    expect(within(cores).getByText(/Evaluar cores analíticos \(AAPL\)/)).toBeDefined();
    fireEvent.click(within(cores).getByText('Configurar cores participantes…'));
    expect(within(cores).getByTestId('confluence-panel')).toBeDefined();
  });
});
