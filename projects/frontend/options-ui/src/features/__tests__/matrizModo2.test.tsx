// MODO 2 — ticker, análisis y contratos. Componentes REALES + proveedor de cores REAL + datos SINTÉTICOS (ver matrizFixtures.tsx).
// Con VITE_MATRIX_OUT=<ruta> vuelca una línea por caso para reproducir la matriz (docs/verificacion-modos-cores.md).
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, screen, waitFor } from '@testing-library/react';

vi.mock('lightweight-charts', async () => (await import('./mockLightweightCharts')).lightweightChartsMock);

import type { CoreId } from '@sixseven/contracts';
import { defaultApiClient } from '../../services/api';
import { CORE_LABELS } from '../confluence/confluenceTypes';
import { computeConfluence } from '../confluence/confluenceAdapter';
import { AssetDetailMode2 } from '../screener/AssetDetailMode2';
import { LocalCoreEvaluationProvider } from '../confluence/coreProvider';
import { d1bCcRequest, d1bCspRequest } from './helpers';
import { ALL, SELECTIONS, accountFor, bundle, feedsFor, log, mount, now, observationsFor, resetLog, spyProvider, statusOf, type Strategy } from './matrizFixtures';

beforeAll(resetLog);
beforeEach(() => {
  localStorage.clear();
  vi.stubGlobal('fetch', vi.fn(async () => new Response('{}', { status: 503 })));
  vi.spyOn(defaultApiClient, 'getCoreFeeds').mockImplementation(async (symbol: string, _e?: string, _s?: number, contract?: string) => feedsFor(symbol, contract));
});
afterEach(() => { cleanup(); vi.restoreAllMocks(); vi.unstubAllGlobals(); });

const renderMode2 = (strategy: Strategy, enabled: CoreId[], provider = spyProvider(), extra: Record<string, unknown> = {}) => {
  mount(<AssetDetailMode2 initialSymbol="AAPL" initialStrategy={strategy} initialEnabled={enabled} provider={provider}
    loadMarket={async (s) => bundle(s)} now={now} account={null} accountEvidence={accountFor('AAPL', strategy)}
    strategyObservations={strategy === 'COVERED_CALL' ? observationsFor('AAPL') : {}} {...extra} />);
  return provider;
};
const ready = async (enabled: CoreId[]) => {
  await waitFor(() => expect(screen.getByTestId('core-grid')).toBeDefined(), { timeout: 20000 });
  for (const id of enabled) await waitFor(() => expect(statusOf(id)).not.toBe('SIN_ESTADO'), { timeout: 30000 });
  await waitFor(() => expect(screen.queryByTestId('mode2-loading')).toBeNull(), { timeout: 20000 });
};

describe('MODO 2 · siete cores: individuales, combinación y completo (CSP y CC)', () => {
  for (const strategy of ['CASH_SECURED_PUT', 'COVERED_CALL'] as Strategy[]) {
    for (const sel of SELECTIONS) {
      it(`${strategy} · ${sel.name}`, async () => {
        const provider = renderMode2(strategy, sel.enabled);
        await ready(sel.enabled);
        // sin filtros ocultos: el proveedor recibe EXACTAMENTE la selección
        expect([...(provider.requests.at(-1)!.only ?? ALL)].sort()).toEqual([...sel.enabled].sort());
        const row: Record<string, string> = {};
        for (const id of ALL) {
          row[id] = statusOf(id);
          if (!sel.enabled.includes(id)) expect(row[id]).toBe('DESACTIVADO'); // no seleccionado: no se evalúa ni se muestra con resultado
          else {
            expect(['PASS', 'FAIL', 'UNAVAILABLE', 'DEGRADED']).toContain(row[id]);
            expect((screen.getByTestId(`card-${id}`).textContent ?? '').length).toBeGreaterThan(40); // explicación y evidencia visibles
          }
        }
        expect(screen.getByTestId('lw-chart')).toBeDefined();
        expect(screen.getByTestId('confluence-panel')).toBeDefined();
        log(`M2|${strategy}|${sel.name}|${JSON.stringify(row)}|confluencia=${screen.queryByTestId('confluence-pct')?.textContent ?? 'N/A'}|${screen.queryByTestId('confluence-label')?.textContent ?? ''}`);
      }, 60000);
    }
  }
});

describe('MODO 2 · ponderaciones reales', () => {
  it('cambiar el peso de un core recalcula la confluencia igual que el cálculo independiente (sin recargar mercado)', async () => {
    const provider = renderMode2('CASH_SECURED_PUT', ALL);
    await ready(ALL);
    const results = provider.outputs.at(-1)!;
    const pct = () => Number(screen.getByTestId('confluence-pct').textContent!.replace('%', ''));
    const equal = computeConfluence(results, new Set(ALL), {}).confluencePct!;
    expect(pct()).toBeCloseTo(equal, 1);
    fireEvent.change(screen.getByLabelText(`Peso ${CORE_LABELS.MONTE_CARLO}`), { target: { value: '5' } });
    fireEvent.change(screen.getByLabelText(`Peso ${CORE_LABELS.TECNICO}`), { target: { value: '0' } });
    const expected = computeConfluence(results, new Set(ALL), { MONTE_CARLO: 5, TECNICO: 0 }).confluencePct!;
    await waitFor(() => expect(pct()).toBeCloseTo(expected, 1));
    expect(expected).not.toBeCloseTo(equal, 1); // el peso sí cambió el resultado
    expect(provider.evaluate).toHaveBeenCalledTimes(1);
    log(`M2|PESOS|MONTE_CARLO=5,TECNICO=0|igual=${equal.toFixed(1)}|ponderada=${expected.toFixed(1)}`);
  }, 60000);

  it('un core con peso 0 o desactivado no altera la confluencia: desactivarlo equivale a calcularla sin él', async () => {
    const provider = renderMode2('COVERED_CALL', ALL);
    await ready(ALL);
    fireEvent.click(screen.getByLabelText(`Activar ${CORE_LABELS.INDICADORES}`));
    const expected = computeConfluence(provider.outputs.at(-1)!, new Set(ALL.filter((id) => id !== 'INDICADORES')), {}).confluencePct!;
    await waitFor(() => expect(Number(screen.getByTestId('confluence-pct').textContent!.replace('%', ''))).toBeCloseTo(expected, 1));
    expect(screen.getByTestId('disabled-INDICADORES')).toBeDefined();
  }, 60000);
});

describe('MODO 2 · análisis sin datos: explica la ausencia y no simula resultados favorables', () => {
  it('sin feeds externos FUNDAMENTAL, INSTITUCIONAL y NOTICIAS quedan UNAVAILABLE con motivo y sin peso en la confluencia', async () => {
    vi.spyOn(defaultApiClient, 'getCoreFeeds').mockResolvedValue(null);
    const provider = renderMode2('CASH_SECURED_PUT', ALL);
    await ready(ALL);
    const row: Record<string, string> = {};
    for (const id of ALL) row[id] = statusOf(id);
    for (const id of ['FUNDAMENTAL', 'INSTITUCIONAL', 'NOTICIAS'] as CoreId[]) {
      expect(row[id]).toBe('UNAVAILABLE');
      expect((screen.getByTestId(`card-${id}`).textContent ?? '').length).toBeGreaterThan(60); // explica por qué
      expect(screen.getByTestId(`neutralized-${id}`)).toBeDefined();                            // peso efectivo 0, no un voto favorable
    }
    const expected = computeConfluence(provider.outputs.at(-1)!, new Set(ALL), {}).confluencePct!;
    expect(Number(screen.getByTestId('confluence-pct').textContent!.replace('%', ''))).toBeCloseTo(expected, 1);
    log(`M2|SIN_FEEDS|CSP siete|${JSON.stringify(row)}|confluencia=${screen.getByTestId('confluence-pct').textContent}`);
  }, 60000);

  it('con un feed de noticias con earnings desconocido, NOTICIAS explica que no puede certificar la ausencia (no PASS)', async () => {
    vi.spyOn(defaultApiClient, 'getCoreFeeds').mockImplementation(async (s: string, _e?: string, _p?: number, c?: string) => feedsFor(s, c, 'UNKNOWN'));
    renderMode2('CASH_SECURED_PUT', ['NOTICIAS']);
    await ready(['NOTICIAS']);
    expect(statusOf('NOTICIAS')).toBe('UNAVAILABLE');
    expect(screen.getByTestId('card-NOTICIAS').textContent).toMatch(/certificar la ausencia de earnings/);
    log('M2|NOTICIAS earnings=UNKNOWN (lo que el backend real entrega con calendario vacío)|UNAVAILABLE: no se puede certificar la ausencia de earnings');
  }, 60000);

  it('con earnings programados dentro de la vida del contrato NOTICIAS advierte (FAIL)', async () => {
    vi.spyOn(defaultApiClient, 'getCoreFeeds').mockImplementation(async (s: string, _e?: string, _p?: number, c?: string) => feedsFor(s, c, 'SCHEDULED'));
    renderMode2('CASH_SECURED_PUT', ['NOTICIAS']);
    await ready(['NOTICIAS']);
    expect(statusOf('NOTICIAS')).toBe('FAIL');
    expect(screen.getByTestId('card-NOTICIAS').textContent).toMatch(/Earnings el 2026-12-01/);
  }, 60000);

  it('sin cotización spot informa el error y no inventa contrato ni resultados', async () => {
    const provider = spyProvider();
    mount(<AssetDetailMode2 initialSymbol="AAPL" initialEnabled={ALL} provider={provider} now={now}
      loadMarket={async (s) => ({ ...bundle(s), spot: null, chain: [], errors: ['Cotización spot no disponible: HTTP 503'] })} />);
    await waitFor(() => expect(screen.getByTestId('mode2-error')).toBeDefined(), { timeout: 20000 });
    expect(screen.getByTestId('mode2-error').textContent).toContain('spot');
    expect(statusOf('MONTE_CARLO')).toBe('UNAVAILABLE');
    log('M2|SIN_SPOT|HTTP 503|error visible, contrato no inventado, MONTE_CARLO UNAVAILABLE');
  }, 60000);
});

describe('MODO 2 · selección vacía', () => {
  it('con cero cores no evalúa nada, no consulta feeds y lo avisa', async () => {
    const provider = renderMode2('CASH_SECURED_PUT', []);
    await waitFor(() => expect(screen.getByTestId('zero-cores-notice')).toBeDefined(), { timeout: 20000 });
    // si se invoca al proveedor es con `only: []` (no-op que devuelve vacío); nunca se evalúa un core ni se consultan feeds
    for (const request of provider.requests) expect(request.only).toEqual([]);
    for (const output of provider.outputs) expect(output).toEqual([]);
    expect(defaultApiClient.getCoreFeeds).not.toHaveBeenCalled();
    log('M2|CERO_CORES|aviso explícito, ningún core evaluado, sin consulta de feeds');
  }, 60000);
});

describe('MODO 2 · selección de contrato y transición a la orden', () => {
  it('con el contrato elegido, previsualizar y continuar entrega los parámetros exactos del contrato evaluado', async () => {
    const onContinue = vi.fn();
    const provider = renderMode2('CASH_SECURED_PUT', ALL, spyProvider(), { onContinueToOrder: onContinue });
    await ready(ALL);
    const strike = screen.getByLabelText('Strike') as HTMLSelectElement;
    expect(strike.value).toMatch(/^AAPL261218P/); // contrato operable elegido de la cadena, no inventado
    // VID-07: la banda se indica con texto dentro de la opción nativa; el valor contractual (OCC) no cambia.
    const strikeOptions = Array.from(strike.options).filter((o) => o.value !== ''); // sin el marcador «Elegir…»
    expect(strikeOptions.every((o) => /^AAPL\d{6}[CP]\d{8}$/.test(o.value) && !o.textContent!.includes('✓'))).toBe(true);
    expect(strikeOptions.some((o) => o.textContent!.endsWith(' · en banda'))).toBe(true);
    await waitFor(() => expect((screen.getByText('Previsualizar orden (solo lectura)') as HTMLButtonElement).disabled).toBe(false));
    fireEvent.click(screen.getByText('Previsualizar orden (solo lectura)'));
    fireEvent.click(screen.getByText('Continuar a preflight y confirmación'));
    expect(onContinue).toHaveBeenCalledTimes(1);
    expect(onContinue.mock.calls[0]![0]).toMatchObject({ strategyType: 'CASH_SECURED_PUT', underlyingSymbol: 'AAPL', optionSymbol: strike.value, expirationDate: '2026-12-18' });
    log(`M2|TRANSICION_A_ORDEN|contrato ${strike.value} → previsualización → onContinueToOrder`);
  }, 60000);

  it('sin onContinueToOrder la previsualización permanece de solo lectura (2 botones)', async () => {
    renderMode2('CASH_SECURED_PUT', ALL);
    await ready(ALL);
    await waitFor(() => expect((screen.getByText('Previsualizar orden (solo lectura)') as HTMLButtonElement).disabled).toBe(false));
    fireEvent.click(screen.getByText('Previsualizar orden (solo lectura)'));
    expect(screen.queryByText('Continuar a preflight y confirmación')).toBeNull();
  }, 60000);

  it('los controles de gráfica (temporalidad, presets, fechas y capas) están disponibles y acoplados a los cores', async () => {
    // Solo TECNICO activo; INDICADORES y MONTE_CARLO desmarcados
    renderMode2('CASH_SECURED_PUT', ['TECNICO']);
    await ready(['TECNICO']);

    // 1. Selector de temporalidad (desplegable: 1S, 1D, 1H, 15M)
    const tfDropdown = screen.getByTestId('timeframe-dropdown');
    expect(tfDropdown).toBeDefined();
    expect(tfDropdown.getAttribute('aria-expanded')).toBe('false'); // VID-07: el control expone su estado; el chevron es decorativo
    fireEvent.click(tfDropdown);
    expect(tfDropdown.getAttribute('aria-expanded')).toBe('true');
    expect(tfDropdown.querySelector('svg')!.getAttribute('aria-hidden')).toBe('true');
    const opt1H = screen.getByTestId('timeframe-option-1Hour');
    expect(opt1H).toBeDefined();
    fireEvent.click(opt1H);

    fireEvent.click(tfDropdown);
    const opt1D = screen.getByTestId('timeframe-option-1Day');
    expect(opt1D).toBeDefined();
    fireEvent.click(opt1D);

    fireEvent.click(tfDropdown);
    const opt1S = screen.getByTestId('timeframe-option-1Week');
    expect(opt1S).toBeDefined();
    fireEvent.click(opt1S);

    fireEvent.click(tfDropdown);
    const opt15M = screen.getByTestId('timeframe-option-15Min');
    expect(opt15M).toBeDefined();
    fireEvent.click(opt15M);

    // 2. Presets de rango de fechas
    const btn3M = screen.getByRole('button', { name: '3M' });
    const btnAll = screen.getByRole('button', { name: 'Todo' });
    expect(btn3M).toBeDefined();
    expect(btnAll).toBeDefined();
    fireEvent.click(btn3M);
    fireEvent.click(btnAll);

    // 3. Inputs de fechas
    const inputDesde = screen.getByLabelText('Fecha Desde') as HTMLInputElement;
    const inputHasta = screen.getByLabelText('Fecha Hasta') as HTMLInputElement;
    expect(inputDesde).toBeDefined();
    expect(inputHasta).toBeDefined();
    fireEvent.change(inputDesde, { target: { value: '2026-01-01' } });
    fireEvent.change(inputHasta, { target: { value: '2026-12-31' } });
    expect(inputDesde.value).toBe('2026-01-01');
    expect(inputHasta.value).toBe('2026-12-31');

    // 4. Capas acopladas a cores:
    // S/R habilitado porque TECNICO está en enabledCores
    const btnSR = screen.getByRole('button', { name: 'S/R' }) as HTMLButtonElement;
    expect(btnSR.disabled).toBe(false);
    fireEvent.click(btnSR); // toggle off
    fireEvent.click(btnSR); // toggle on

    // EMAs y BB deshabilitados porque INDICADORES NO está en enabledCores
    const btnEmas = screen.getByRole('button', { name: 'EMAs' }) as HTMLButtonElement;
    const btnBB = screen.getByRole('button', { name: 'BB' }) as HTMLButtonElement;
    expect(btnEmas.disabled).toBe(true);
    expect(btnBB.disabled).toBe(true);

    // MC Futuro deshabilitado porque MONTE_CARLO NO está en enabledCores
    const btnMC = screen.getByRole('button', { name: 'MC Futuro' }) as HTMLButtonElement;
    expect(btnMC.disabled).toBe(true);

    // Strike/BE siempre interactivo
    const btnStrikeBE = screen.getByRole('button', { name: 'Strike/BE' }) as HTMLButtonElement;
    expect(btnStrikeBE.disabled).toBe(false);
  }, 60000);

  it('el menú de proyección futura se despliega cuando MONTE_CARLO está activo y permite alternar modos', async () => {
    renderMode2('CASH_SECURED_PUT', ['MONTE_CARLO', 'NOTICIAS']);
    await ready(['MONTE_CARLO', 'NOTICIAS']);

    const btnMC = screen.getByRole('button', { name: 'MC Futuro' }) as HTMLButtonElement;
    expect(btnMC.disabled).toBe(false);

    // Popover inicialmente cerrado
    expect(screen.queryByTestId('projection-dropdown-menu')).toBeNull();

    // Abrir popover
    fireEvent.click(btnMC);
    expect(screen.getByTestId('projection-dropdown-menu')).toBeDefined();
    expect(screen.getByText(/Cono de Probabilidad/i)).toBeDefined();
    expect(screen.getByText(/Percentiles/i)).toBeDefined();
    expect(screen.getByText(/Spaghetti/i)).toBeDefined();
    expect(screen.getByText(/Zonas de Ganancia/i)).toBeDefined();

    // Alternar opción Trayectorias (Spaghetti) manteniendo las demás activas
    const checkSpaghetti = screen.getByTestId('mc-option-spaghetti') as HTMLInputElement;
    expect(checkSpaghetti.checked).toBe(false);
    fireEvent.click(checkSpaghetti);
    expect(checkSpaghetti.checked).toBe(true);

    // Verificar opción Campana de Gauss y Cono simultáneamente activas
    const checkBell = screen.getByTestId('mc-option-bellCurve') as HTMLInputElement;
    expect(checkBell.checked).toBe(true);
    const checkCone = screen.getByTestId('mc-option-cone') as HTMLInputElement;
    expect(checkCone.checked).toBe(true);

    // Cerrar popover volviendo a hacer click en el botón
    fireEvent.click(btnMC);
    expect(screen.queryByTestId('projection-dropdown-menu')).toBeNull();
  }, 60000);

  it('el menú de EMAs se despliega cuando INDICADORES está activo y permite alternar EMA 20, 50 y 200', async () => {
    renderMode2('CASH_SECURED_PUT', ['INDICADORES']);
    await ready(['INDICADORES']);

    const btnEmas = screen.getByTestId('ema-dropdown');
    expect((btnEmas as HTMLButtonElement).disabled).toBe(false);
    expect(screen.queryByTestId('ema-dropdown-menu')).toBeNull();

    // Abrir menú de EMAs
    fireEvent.click(btnEmas);
    expect(screen.getByTestId('ema-dropdown-menu')).toBeDefined();

    const check20 = screen.getByTestId('ema-20-checkbox') as HTMLInputElement;
    const check50 = screen.getByTestId('ema-50-checkbox') as HTMLInputElement;
    const check200 = screen.getByTestId('ema-200-checkbox') as HTMLInputElement;

    expect(check20.checked).toBe(true);
    expect(check50.checked).toBe(true);
    expect(check200.checked).toBe(true);

    // Desmarcar EMA 20
    fireEvent.click(check20);
    expect(check20.checked).toBe(false);
    expect(check50.checked).toBe(true);
    expect(check200.checked).toBe(true);

    // Botón "Ninguna"
    fireEvent.click(screen.getByText('Ninguna'));
    expect(check20.checked).toBe(false);
    expect(check50.checked).toBe(false);
    expect(check200.checked).toBe(false);

    // Botón "Todas"
    fireEvent.click(screen.getByText('Todas'));
    expect(check20.checked).toBe(true);
    expect(check50.checked).toBe(true);
    expect(check200.checked).toBe(true);

    // Cerrar menú
    fireEvent.click(btnEmas);
    expect(screen.queryByTestId('ema-dropdown-menu')).toBeNull();
  }, 60000);
});

describe('Reglas reales: ESTRATEGIA_PROPIA y TECNICO pueden dar PASS (no solo FAIL) con datos de dominio completos', () => {
  it('fixture de dominio CSP: ambos PASS; CC: ESTRATEGIA_PROPIA PASS y TECNICO evalúa (FAIL)', async () => {
    const provider = new LocalCoreEvaluationProvider();
    const csp = await provider.evaluate(d1bCspRequest({ only: ['ESTRATEGIA_PROPIA', 'TECNICO'] }));
    expect(csp.map((r) => [r.coreId, r.status])).toEqual([['ESTRATEGIA_PROPIA', 'PASS'], ['TECNICO', 'PASS']]);
    const cc = await provider.evaluate(d1bCcRequest({ only: ['ESTRATEGIA_PROPIA', 'TECNICO'] }));
    expect(cc.find((r) => r.coreId === 'ESTRATEGIA_PROPIA')!.status).toBe('PASS');
    expect(['PASS', 'FAIL']).toContain(cc.find((r) => r.coreId === 'TECNICO')!.status);
    log('CORES|ESTRATEGIA_PROPIA y TECNICO|PASS con fixture de dominio (CSP); en la matriz sintética FAIL por datos, no por fallo del core');
  }, 60000);
});

describe('MODO 2 · barra de supuestos (RSC-UI-01)', () => {
  it('abrir, cerrar y consultar la ayuda no vuelve a evaluar cores ni pide feeds; la evaluación sigue visible', async () => {
    const provider = renderMode2('CASH_SECURED_PUT', ALL);
    await ready(ALL);
    const evaluations = provider.evaluate.mock.calls.length;
    const feeds = vi.mocked(defaultApiClient.getCoreFeeds).mock.calls.length;
    const edit = screen.getByRole('button', { name: 'Editar' });
    fireEvent.click(edit);
    fireEvent.keyDown(screen.getByLabelText('Contratos de análisis'), { key: 'Escape' });
    fireEvent.click(edit);
    fireEvent.click(screen.getByRole('button', { name: 'Cerrar edición' }));
    fireEvent.click(screen.getByText('De dónde salen estos datos'));
    await new Promise((r) => setTimeout(r, 50));
    expect(provider.evaluate.mock.calls.length).toBe(evaluations);
    expect(vi.mocked(defaultApiClient.getCoreFeeds).mock.calls.length).toBe(feeds);
    for (const id of ALL) expect(statusOf(id)).not.toBe('SIN_ESTADO');
  }, 60000);
  it('rev. 7: en CC no hay selector de tendencia (automática) ni casilla de aceptación', async () => {
    renderMode2('COVERED_CALL', ALL);
    await ready(ALL);
    expect(screen.queryByLabelText('Tendencia CC manual')).toBeNull();
    expect(screen.getByTestId('own-cc-trend-auto')).toBeDefined();
    expect(screen.queryByLabelText('Aceptar asignación del símbolo declarado')).toBeNull();
  }, 60000);
});
