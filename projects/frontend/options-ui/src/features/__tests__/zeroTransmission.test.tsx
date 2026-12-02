import React from 'react';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { render, screen, fireEvent, waitFor, within } from '@testing-library/react';

vi.mock('lightweight-charts', async () => (await import('./mockLightweightCharts')).lightweightChartsMock);

import { AppProvider } from '../../context/AppContext';
import { defaultApiClient } from '../../services/api';
import { AssetDetailMode2 } from '../screener/AssetDetailMode2';
import { StrategyRecommenderMode3 } from '../screener/StrategyRecommenderMode3';
import { OpportunityScreenerMode1 } from '../screener/OpportunityScreenerMode1';
import { bundleFixture } from './helpers';

const featuresDir = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

function sourceFiles(dir: string): string[] {
  return fs.readdirSync(dir, { withFileTypes: true }).flatMap((e) => {
    const full = path.join(dir, e.name);
    if (e.isDirectory()) return e.name === '__tests__' ? [] : sourceFiles(full);
    return /\.tsx?$/.test(e.name) ? [full] : [];
  });
}

describe('C08 no transmite órdenes (task 5.5)', () => {
  it('análisis estático: ningún módulo de features referencia el flujo de transmisión', () => {
    const files = sourceFiles(featuresDir);
    expect(files.length).toBeGreaterThan(10);
    const forbidden = [/submitOrder/, /autoSubmit/, /PreflightModal/, /\/orders/, /method:\s*['"](POST|PUT|PATCH|DELETE)['"]/, /\bfetch\s*\(/];
    for (const file of files) {
      const text = fs.readFileSync(file, 'utf8');
      for (const re of forbidden) {
        expect(re.test(text), `${path.relative(featuresDir, file)} coincide con ${re}`).toBe(false);
      }
    }
  });

  it('OrderPreviewModal no importa API, contexto de aplicación ni PreflightModal', () => {
    const text = fs.readFileSync(path.join(featuresDir, 'screener', 'OrderPreviewModal.tsx'), 'utf8');
    const imports = [...text.matchAll(/from\s+'([^']+)'/g)].map((m) => m[1]);
    expect(imports.sort()).toEqual(['../../components/Badge', '../../components/Button', 'react']);
  });

  describe('flujo de interacción real', () => {
    let calls: { url: string; method: string }[];
    beforeEach(() => {
      calls = [];
      vi.stubGlobal('fetch', vi.fn(async (url: string, init?: RequestInit) => {
        calls.push({ url: String(url), method: init?.method ?? 'GET' });
        return new Response(JSON.stringify({ status: 'error' }), { status: 503 });
      }));
    });
    afterEach(() => {
      vi.unstubAllGlobals();
      vi.restoreAllMocks();
    });

    it('Modo 3 + previsualización + cierre: cero submitOrder, cero autoSubmit y solo peticiones GET', async () => {
      const submit = vi.spyOn(defaultApiClient, 'submitOrder');
      render(<AppProvider><StrategyRecommenderMode3 /></AppProvider>);
      fireEvent.click(screen.getByRole('tab', { name: 'Simulación educativa' }));
      fireEvent.change(screen.getByLabelText('Acciones'), { target: { value: '100' } });
      fireEvent.change(screen.getByLabelText('Costo promedio'), { target: { value: '90' } });
      fireEvent.change(screen.getByLabelText('Strike CC'), { target: { value: '100' } });
      fireEvent.change(screen.getByLabelText('Vencimiento'), { target: { value: '2026-12-18' } });
      fireEvent.change(screen.getByLabelText('Prima'), { target: { value: '2' } });
      fireEvent.click(screen.getByText('Evaluar cartera'));
      await waitFor(() => expect(screen.getByTestId('cc-card')).toBeDefined());
      fireEvent.click(screen.getByText('Ver parámetros (solo lectura)'));
      const modal = screen.getByTestId('order-preview-modal');
      expect(within(modal).getAllByRole('button')).toHaveLength(2);
      fireEvent.click(within(modal).getByText('Cerrar'));
      expect(screen.queryByTestId('order-preview-modal')).toBeNull();

      expect(submit).not.toHaveBeenCalled();
      expect(calls.filter((c) => c.method !== 'GET')).toEqual([]);
    });

    it('Modo 2 + previsualización: sin transmisión ni peticiones de escritura', async () => {
      const submit = vi.spyOn(defaultApiClient, 'submitOrder');
      render(<AppProvider><AssetDetailMode2 initialSymbol="AAPL" loadMarket={async (s) => bundleFixture(s)} /></AppProvider>);
      await waitFor(() => expect(screen.getByTestId('core-grid')).toBeDefined(), { timeout: 15000 });
      fireEvent.click(screen.getByText('Previsualizar orden (solo lectura)'));
      expect(screen.getByTestId('order-preview-modal')).toBeDefined();
      fireEvent.click(screen.getByText('Volver al análisis'));
      expect(submit).not.toHaveBeenCalled();
      expect(calls.filter((c) => c.method !== 'GET' && !c.url.includes('/ia'))).toEqual([]);
      expect(calls.some((c) => /\/orders/.test(c.url) && c.method !== 'GET')).toBe(false);
    }, 30000);

    it('Modo 1 con carga real simulada (fetch fallido): no escribe y no usa submitOrder', async () => {
      const submit = vi.spyOn(defaultApiClient, 'submitOrder');
      render(<AppProvider><OpportunityScreenerMode1 /></AppProvider>);
      fireEvent.click(screen.getByText('Iniciar escaneo'));
      await waitFor(() => expect(screen.getByTestId('scan-status').textContent).toContain('COMPLETE'), { timeout: 20000 });
      expect(submit).not.toHaveBeenCalled();
      expect(calls.length).toBeGreaterThan(0); // sí consulta mercado, solo lectura
      expect(calls.filter((c) => c.method !== 'GET')).toEqual([]);
      expect(screen.getByTestId('skipped').textContent).toContain('SPY');
    }, 40000);
  });
});
