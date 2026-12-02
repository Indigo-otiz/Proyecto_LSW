// v2-bui-modo2-resultados-claros (M2UX-01…03). Proveedor de cores y mercado SINTÉTICOS (dobles): nada se presenta como dato real.
import React from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';

vi.mock('lightweight-charts', async () => (await import('./mockLightweightCharts')).lightweightChartsMock);

import type { CoreId } from '@sixseven/contracts';
import { AppProvider } from '../../context/AppContext';
import { AssetDetailMode2 } from '../screener/AssetDetailMode2';
import { OpportunityScreenerMode1 } from '../screener/OpportunityScreenerMode1';
import { CORE_IDS, CORE_LABELS } from '../confluence/confluenceTypes';
import type { ICoreEvaluationProvider } from '../confluence/coreProvider';
import { bundleFixture, dto } from './helpers';

const STATUS: Partial<Record<CoreId, 'PASS' | 'FAIL' | 'DEGRADED' | 'UNAVAILABLE'>> = {
  TECNICO: 'PASS', INDICADORES: 'FAIL', MONTE_CARLO: 'DEGRADED',
};
const provider = (gate?: Promise<void>): ICoreEvaluationProvider => ({
  id: 'FAKE',
  evaluate: async (req) => {
    if (gate) await gate;
    return (req.only ?? CORE_IDS).map((id) => dto(id, STATUS[id] ?? 'UNAVAILABLE', STATUS[id] === 'PASS' ? 0.9 : 0.2, { symbol: req.symbol, strategy: req.strategy, asOf: req.asOf, evaluatedAt: req.evaluatedAt }));
  },
});
const loadMarket = async (s: string) => {
  const b = bundleFixture(s);
  return { ...b, chain: b.chain.map((row) => ({ ...row, quoteObservedAt: '2026-11-10T20:59:00.000Z' })) };
};
const NOW = () => '2026-11-10T21:00:00.000Z';
const wrap = (ui: React.ReactElement) => render(<AppProvider>{ui}</AppProvider>);

beforeEach(() => {
  vi.useFakeTimers({ toFake: ['Date'] }); vi.setSystemTime(new Date('2026-11-10T21:00:00.000Z'));
  localStorage.clear();
  vi.stubGlobal('fetch', vi.fn(async () => new Response('{}', { status: 503 })));
});
afterEach(() => { cleanup(); vi.useRealTimers(); vi.unstubAllGlobals(); vi.restoreAllMocks(); });

describe('M2UX-01 · contexto, gráfica y resultados', () => {
  it('orden contexto → contrato → gráfica → resultados; «Ir a resultados» enfoca la sección sin desmontar la gráfica', async () => {
    wrap(<AssetDetailMode2 initialSymbol="AAPL" loadMarket={loadMarket} provider={provider()} now={NOW} />);
    await waitFor(() => expect(screen.getByTestId('core-grid')).toBeDefined(), { timeout: 15000 });
    expect(screen.getByRole('heading', { level: 2 }).textContent).toBe('Analizar un activo');
    expect(screen.getByTestId('mode-intro').textContent).toContain('Consulta los análisis disponibles de un activo');
    expect(screen.getByRole('list', { name: 'Cómo funciona' }).querySelectorAll('li')).toHaveLength(3);
    const order = ['mode2-context', 'chain-selector', 'mode2-chart-block', 'mode2-results'].map((id) => screen.getByTestId(id));
    for (let i = 1; i < order.length; i++) expect(order[i - 1]!.compareDocumentPosition(order[i]!) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    const chart = screen.getByTestId('lw-chart');
    (screen.getByTestId('mode2-results') as HTMLElement).scrollIntoView = vi.fn();
    fireEvent.click(screen.getByTestId('mode2-skip-results'));
    expect(document.activeElement).toBe(screen.getByTestId('mode2-results'));
    expect(screen.getByTestId('lw-chart')).toBe(chart); // mismo nodo: la gráfica no se desmontó
    expect(screen.getByLabelText('Ticker')).toBeDefined();
    expect(screen.getByTestId('confluence-panel')).toBeDefined();
  }, 30000);
});

describe('M2UX-02 · panel de diagnósticos: resumen, lista y un único detalle', () => {
  it('resumen por estado real (sin agrupar DEGRADED con UNAVAILABLE) y filas con estado en español y motivo breve', async () => {
    wrap(<AssetDetailMode2 initialSymbol="AAPL" loadMarket={loadMarket} provider={provider()} now={NOW} />);
    await waitFor(() => expect(screen.getByTestId('core-grid')).toBeDefined(), { timeout: 15000 });
    fireEvent.click(screen.getByLabelText(`Activar ${CORE_LABELS.INSTITUCIONAL}`));
    fireEvent.click(screen.getByLabelText('Activar Estrategia propia')); // rev. 9: parte seleccionada; aquí la persona la desactiva
    await waitFor(() => expect(screen.getByTestId('mode2-summary-selected').textContent).toBe(`${CORE_IDS.length - 2} de ${CORE_IDS.length} cores seleccionados`), { timeout: 15000 });
    await waitFor(() => expect(screen.getByTestId('mode2-summary-PASS')).toBeDefined(), { timeout: 15000 });
    expect(screen.getByTestId('mode2-summary-PASS').textContent).toBe('1 cumplen');
    expect(screen.getByTestId('mode2-summary-FAIL').textContent).toBe('1 no cumplen');
    expect(screen.getByTestId('mode2-summary-DEGRADED').textContent).toBe('1 con datos degradados');
    expect(screen.getByTestId('mode2-summary-UNAVAILABLE').textContent).toBe(`${CORE_IDS.length - 5} no se pudieron evaluar`);
    expect(screen.getByTestId('diag-state-TECNICO').textContent).toBe('Cumple reglas evaluadas');
    expect(screen.getByTestId('diag-state-INDICADORES').textContent).toBe('No cumple reglas evaluadas');
    expect(screen.getByTestId('diag-state-MONTE_CARLO').textContent).toBe('Evaluado con datos degradados');
    expect(screen.getByTestId('diag-state-FUNDAMENTAL').textContent).toBe('No se pudo evaluar');
    expect(screen.getByTestId('diag-state-INSTITUCIONAL').textContent).toBe('Desactivado');
    expect(screen.getByTestId('diag-state-ESTRATEGIA_PROPIA').textContent).toBe('Desactivado');
    expect(screen.getByTestId('diag-reason-INSTITUCIONAL').textContent).toBe('No participa en la confluencia.');
    expect(screen.getByTestId('diag-reason-FUNDAMENTAL').textContent!.length).toBeGreaterThan(0); // motivo breve visible
    // Sin lenguaje de recomendación ni de compra; «comprar 100 acciones» es la obligación que la persona acepta al activar CSP.
    expect(document.body.textContent).not.toMatch(/recomendad|compra|compre/i);
  }, 30000);

  it('sin evaluación y durante la carga no muestra resultados provisionales', async () => {
    let release!: () => void;
    const gate = new Promise<void>((r) => { release = r; });
    wrap(<AssetDetailMode2 initialSymbol="AAPL" loadMarket={loadMarket} provider={provider(gate)} now={NOW} autoLoad={false} />);
    expect(screen.getByTestId('mode2-summary').textContent).toContain('Sin evaluación');
    fireEvent.click(screen.getByRole('button', { name: 'Evaluar' }));
    await waitFor(() => expect(screen.getByTestId('mode2-summary').textContent).toContain('Calculando'));
    expect(screen.getByTestId('mode2-summary').textContent).not.toMatch(/cumplen|PASS|FAIL/);
    await act(async () => { release(); });
    await waitFor(() => expect(screen.getByTestId('mode2-summary-PASS')).toBeDefined(), { timeout: 15000 });
  }, 30000);

  it('un solo detalle visible con la ficha original completa; selección con clic y con flechas, Inicio y Fin', async () => {
    wrap(<AssetDetailMode2 initialSymbol="AAPL" loadMarket={loadMarket} provider={provider()} now={NOW} />);
    await waitFor(() => expect(screen.getByTestId('core-grid')).toBeDefined(), { timeout: 15000 });
    const visible = () => CORE_IDS.filter((id) => !(screen.getByTestId(`diag-detail-${id}`) as HTMLElement).hidden);
    expect(visible()).toEqual(['ESTRATEGIA_PROPIA']); // primer core habilitado (rev. 9: Estrategia propia parte seleccionada)
    const tabs = screen.getAllByRole('tab', { name: /Cumple|No cumple|No se pudo|degradados|Desactivado|Sin evaluación/ });
    expect(tabs).toHaveLength(CORE_IDS.length);
    expect(screen.getByRole('tablist', { name: 'Diagnósticos de los siete cores' })).toBeDefined();
    fireEvent.click(screen.getByTestId('diag-row-FUNDAMENTAL'));
    expect(visible()).toEqual(['FUNDAMENTAL']);
    expect(screen.getByTestId('diag-row-FUNDAMENTAL').getAttribute('aria-selected')).toBe('true');
    // la ficha original conserva motivo, procedencia y limitaciones
    const detail = screen.getByTestId('diag-detail-FUNDAMENTAL');
    expect(within(detail).getByTestId('unavailable-FUNDAMENTAL').textContent).toBe('Motivo de UNAVAILABLE');
    expect(within(detail).getByTestId('provenance-FUNDAMENTAL').textContent).toMatch(/Fuente: .* · corte .* · antigüedad/);
    expect(within(detail).getByTestId('score-FUNDAMENTAL').textContent).toBe('N/A');
    expect(within(screen.getByTestId('diag-detail-TECNICO')).getByText('PASS')).toBeDefined();
    fireEvent.keyDown(screen.getByTestId('diag-row-FUNDAMENTAL'), { key: 'ArrowDown' });
    expect(visible()).toEqual(['INSTITUCIONAL']);
    expect(document.activeElement).toBe(screen.getByTestId('diag-row-INSTITUCIONAL'));
    fireEvent.keyDown(document.activeElement!, { key: 'End' });
    expect(visible()).toEqual([CORE_IDS[CORE_IDS.length - 1]]);
    fireEvent.keyDown(document.activeElement!, { key: 'Home' });
    expect(visible()).toEqual(['ESTRATEGIA_PROPIA']);
    fireEvent.keyDown(document.activeElement!, { key: 'ArrowUp' });
    expect(visible()).toEqual([CORE_IDS[CORE_IDS.length - 1]]);
    expect(screen.getByTestId(`diag-row-${CORE_IDS[CORE_IDS.length - 1]}`).tabIndex).toBe(0); // tabulación itinerante
    expect(screen.getByTestId('diag-row-TECNICO').tabIndex).toBe(-1);
  }, 30000);

  it('nueva evaluación de otro activo: el detalle muestra solo el resultado vigente', async () => {
    wrap(<AssetDetailMode2 initialSymbol="AAPL" loadMarket={loadMarket} provider={provider()} now={NOW} />);
    await waitFor(() => expect(screen.getByTestId('core-grid')).toBeDefined(), { timeout: 15000 });
    fireEvent.change(screen.getByLabelText('Ticker'), { target: { value: 'MSFT' } });
    fireEvent.click(screen.getByRole('button', { name: 'Evaluar' }));
    await waitFor(() => expect(screen.getByTestId('provenance-TECNICO').textContent).toBeDefined(), { timeout: 15000 });
    await waitFor(() => expect(screen.queryByTestId('mode2-loading')).toBeNull(), { timeout: 15000 });
    expect(screen.getByTestId('diag-detail-TECNICO').textContent).not.toContain('AAPL261');
  }, 30000);
});

describe('RSC-DECL-01 · tendencia CC en Modo 2 (rev. 7: automática, sin selector; [M2UX-03] retirado)', () => {
  it('Modo 2 y Modo 1: no hay selector de tendencia; se indica que es automática con las velas diarias', async () => {
    const view = wrap(<AssetDetailMode2 initialSymbol="AAPL" initialStrategy="COVERED_CALL" loadMarket={loadMarket} provider={provider()} now={NOW} autoLoad={false} />);
    expect(screen.queryByLabelText('Símbolo de la declaración manual')).toBeNull(); // sin escribir símbolos
    expect(screen.queryByLabelText('Tendencia CC manual')).toBeNull();
    expect(screen.queryByTestId('trend-choice')).toBeNull();
    expect(screen.getByTestId('own-cc-trend-auto').textContent).toContain('velas diarias verificadas');
    expect(screen.queryByRole('button', { name: /Activar Estrategia propia/ })).toBeNull();
    view.unmount();
    wrap(<OpportunityScreenerMode1 loadMarket={loadMarket} provider={provider()} />);
    fireEvent.change(screen.getByLabelText('Estrategia', { exact: true }), { target: { value: 'COVERED_CALL' } });
    expect(screen.queryByLabelText('Tendencia CC manual')).toBeNull();
    expect(screen.getByTestId('own-cc-trend-auto').textContent).toContain('Tendencia CC automática');
  }, 30000);
});

describe('Configuración del análisis y Estrategia propia · Opcional en Modo 2', () => {
  it('configuración: encabezado, resumen corto con supuestos, «Editar» visible y detalles plegados; la evaluación recibe los mismos supuestos', async () => {
    const calls: Array<{ assumptions?: Record<string, unknown> }> = [];
    const base = provider();
    const spyProvider = { id: 'FAKE', evaluate: async (req: Parameters<typeof base.evaluate>[0]) => { calls.push(req as never); return base.evaluate(req); } };
    wrap(<AssetDetailMode2 initialSymbol="AAPL" loadMarket={loadMarket} provider={spyProvider} now={NOW} autoLoad={false} />);
    const bar = screen.getByLabelText('Supuestos del análisis');
    expect(within(bar).getByRole('heading', { name: 'Supuestos del análisis' })).toBeDefined();
    expect(screen.getByTestId('assumptions-summary').textContent).toMatch(/1 contrato.*Comisión simulada PAPER: \$0\.00 \(supuesto\)/);
    expect(within(bar).getByRole('button', { name: 'Editar' })).toBeDefined();
    expect((screen.getByTestId('assumptions-details') as HTMLDetailsElement).open).toBe(false);
    // la activación no aparece en la barra: vive en su panel
    expect(within(bar).queryByTestId('own-activation')).toBeNull();
    fireEvent.click(within(bar).getByRole('button', { name: 'Editar' }));
    expect(screen.queryByLabelText('Comisiones estimadas de análisis')).toBeNull(); // rev. 7: comisión simulada fija
    fireEvent.change(screen.getByLabelText('Contratos de análisis'), { target: { value: '3' } });
    fireEvent.click(screen.getByRole('button', { name: 'Evaluar' }));
    await waitFor(() => expect(calls.length).toBeGreaterThan(0), { timeout: 15000 });
    expect(calls.at(-1)!.assumptions).toMatchObject({ totalFees: 0, contractQuantity: 3 }); // comisión simulada PAPER $0
  }, 30000);

  it('panel plegado al inicio; el resumen distingue incluida/no incluida; muestra el activo evaluado y EP-10 pendiente', async () => {
    wrap(<AssetDetailMode2 initialSymbol="AAPL" loadMarket={loadMarket} provider={provider()} now={NOW} autoLoad={false} />);
    const panel = () => screen.getByTestId('mode2-own-strategy') as HTMLDetailsElement;
    const state = () => screen.getByTestId('mode2-own-strategy-state').textContent;
    expect(panel().open).toBe(false);
    expect(state()).toContain('Incluida'); // rev. 9: Estrategia propia parte seleccionada en Modo 2
    expect(state()).not.toContain('No incluida');
    fireEvent.click(within(panel()).getByText('Estrategia propia · Opcional'));
    expect(screen.getByTestId('own-auto-scope').textContent).toContain('Evalúa AAPL con el contrato seleccionado');
    expect(screen.getByTestId('own-ep10-pending').textContent).toContain('es una condición de la orden');
    expect(panel().textContent).toContain('Incluirla no es una evaluación aprobada');
    fireEvent.click(screen.getByLabelText('Activar Estrategia propia')); // la persona la desmarca
    await waitFor(() => expect(state()).toContain('No incluida'));
    fireEvent.click(screen.getByLabelText('Activar Estrategia propia'));
    await waitFor(() => expect(state()).toContain('Incluida'));
    fireEvent.change(screen.getByLabelText('Ticker'), { target: { value: 'MSFT' } });
    expect(state()).toContain('Incluida'); // sin alcance: sigue incluida para el nuevo activo
    expect(screen.getByTestId('own-auto-scope').textContent).toContain('Evalúa MSFT con el contrato seleccionado');
  }, 30000);
});

describe('Estrategia propia opcional en Modo 2 (rev. 5: se incluye como cualquier core)', () => {
  const box = () => screen.getByLabelText('Activar Estrategia propia') as HTMLInputElement;

  it('entrada directa: seleccionada por defecto (rev. 9), sin acción adicional ni texto de aceptación; la persona puede desmarcarla', async () => {
    wrap(<AssetDetailMode2 initialSymbol="AAPL" loadMarket={loadMarket} provider={provider()} now={NOW} autoLoad={false} />);
    expect(box().checked).toBe(true);
    expect(screen.queryByTestId('own-acceptance-text')).toBeNull();
    expect(screen.queryByLabelText('Símbolo de la declaración manual')).toBeNull();
    fireEvent.click(box());
    await waitFor(() => expect(box().checked).toBe(false));
    expect((screen.getByLabelText(`Activar ${CORE_LABELS.TECNICO}`) as HTMLInputElement).checked).toBe(true); // el resto sigue
  });

  it('desde Modo 1 con Estrategia propia en la selección: llega incluida para el activo analizado', async () => {
    wrap(<AssetDetailMode2 initialSymbol="AAPL" initialEnabled={CORE_IDS} loadMarket={loadMarket} provider={provider()} now={NOW} autoLoad={false} />);
    expect(box().checked).toBe(true);
    expect(screen.getByTestId('mode2-own-strategy-from-mode1').textContent).toBe('Incluida desde Modo 1 para AAPL.');
    for (const id of CORE_IDS) expect((screen.getByLabelText(`Activar ${CORE_LABELS[id]}`) as HTMLInputElement).checked).toBe(true);
  });

  it('cambiar de ticker o de estrategia no la deshabilita: no hay activación que cubrir', async () => {
    wrap(<AssetDetailMode2 initialSymbol="AAPL" initialEnabled={CORE_IDS} loadMarket={loadMarket} provider={provider()} now={NOW} autoLoad={false} />);
    fireEvent.change(screen.getByLabelText('Ticker'), { target: { value: 'NVDA' } });
    fireEvent.change(screen.getByLabelText('Estrategia'), { target: { value: 'COVERED_CALL' } });
    expect(box().checked).toBe(true);
    expect(screen.queryByTestId('mode2-own-strategy-notice')).toBeNull();
    expect(screen.getByTestId('own-cc-trend-auto')).toBeDefined(); // [D1-05] tendencia automática para NVDA
  });

  it('sin cuenta con datos: el core participa y queda «No se pudo evaluar»; la cuenta no se presenta como verificada', async () => {
    wrap(<AssetDetailMode2 initialSymbol="AAPL" initialEnabled={CORE_IDS} loadMarket={loadMarket} provider={provider()} now={NOW} />);
    await waitFor(() => expect(screen.getByTestId('core-grid')).toBeDefined(), { timeout: 15000 });
    expect(box().checked).toBe(true);
    expect(screen.getByTestId('diag-state-ESTRATEGIA_PROPIA').textContent).toBe('No se pudo evaluar');
    expect(screen.getByTestId('mode2-own-strategy-reader').textContent).toContain('efectivo y acciones no disponibles');
    expect(screen.getByTestId('mode2-own-strategy-reader').textContent).not.toContain('Datos de cartera:');
  }, 30000);
});

describe('Continuidad Modo 1 → Modo 2 (rev. 5)', () => {
  const box = () => screen.getByLabelText('Activar Estrategia propia') as HTMLInputElement;

  it('rev. 7: Modo 2 no recibe declaraciones; en CC la tendencia es automática y la CSP no trae aceptación', () => {
    const view = wrap(<AssetDetailMode2 initialSymbol="AAPL" initialStrategy="COVERED_CALL" initialEnabled={CORE_IDS} loadMarket={loadMarket} provider={provider()} now={NOW} autoLoad={false} />);
    expect(box().checked).toBe(true);
    expect(screen.queryByLabelText('Tendencia CC manual')).toBeNull();
    view.unmount();
    wrap(<AssetDetailMode2 initialSymbol="AAPL" initialEnabled={CORE_IDS} loadMarket={loadMarket} provider={provider()} now={NOW} autoLoad={false} />);
    expect(screen.getByTestId('own-ep10-pending').textContent).toContain('es una condición de la orden');
    expect(screen.queryByTestId('own-activation-status')).toBeNull();
  });

  it('pesos recibidos de Modo 1 se conservan', () => {
    wrap(<AssetDetailMode2 initialSymbol="AAPL" initialEnabled={CORE_IDS} initialWeights={{ TECNICO: 3 }} loadMarket={loadMarket} provider={provider()} now={NOW} autoLoad={false} />);
    expect((screen.getByLabelText(`Peso ${CORE_LABELS.TECNICO}`) as HTMLInputElement).value).toBe('3');
  });
});

describe('Detalle de un core: cuatro zonas y toda la evidencia', () => {
  const rich = (): ICoreEvaluationProvider => ({
    id: 'FAKE',
    evaluate: async (req) => (req.only ?? CORE_IDS).map((id) => dto(id, id === 'MONTE_CARLO' ? 'PASS' : id === 'FUNDAMENTAL' ? 'UNAVAILABLE' : id === 'INDICADORES' ? 'DEGRADED' : 'FAIL', 0.4, {
      symbol: req.symbol, strategy: req.strategy, asOf: req.asOf, evaluatedAt: req.evaluatedAt,
      explanation: 'Primera frase del motivo. SELL identifica una opción candidata, no una orden.',
      limitations: ['Limitación uno del modelo.', 'Limitación dos: no es PoP.'],
      evidence: Array.from({ length: 6 }, (_, i) => ({ metric: `M.${id}.${i}`, observedValue: i === 5 ? 'x'.repeat(300) : i, thresholdValue: '>= 1', interpretation: `regla ${i}` })),
    })),
  });

  it('encabezado, métricas, resultado en párrafos y dos desplegables plegados con toda la evidencia y limitaciones', async () => {
    wrap(<AssetDetailMode2 initialSymbol="AAPL" loadMarket={loadMarket} provider={rich()} now={NOW} />);
    await waitFor(() => expect(screen.getByTestId('core-grid')).toBeDefined(), { timeout: 15000 });
    for (const id of ['MONTE_CARLO', 'FUNDAMENTAL', 'INDICADORES', 'TECNICO']) {
      const card = screen.getByTestId(`card-${id}`);
      expect(within(card).getByRole('heading', { level: 4, hidden: true }).textContent).toContain(CORE_LABELS[id as 'TECNICO']);
      expect(within(card).getByText('Señal')).toBeDefined();
      expect(within(card).getByText('cumplimiento de reglas')).toBeDefined();
      expect(within(card).getByText('completitud de evidencia')).toBeDefined();
      // resultado: texto real en párrafos, advertencia SELL conservada
      const paragraphs = within(within(card).getByRole('region', { name: 'Resultado del análisis', hidden: true })).getAllByText(/./, { selector: 'p' });
      expect(paragraphs.map((p) => p.textContent)).toEqual(['Primera frase del motivo.', 'SELL identifica una opción candidata, no una orden.']);
      // desplegables plegados, con toda la evidencia (6, no solo 4) y todas las limitaciones
      const evidence = screen.getByTestId(`evidence-${id}`) as HTMLDetailsElement;
      const limits = screen.getByTestId(`limitations-${id}`) as HTMLDetailsElement;
      expect(evidence.open).toBe(false);
      expect(limits.open).toBe(false);
      expect(within(evidence).getByText(/^Datos y evidencia \(6\)$/)).toBeDefined();
      for (let i = 0; i < 6; i++) expect(evidence.textContent).toContain(`M.${id}.${i}`);
      expect(evidence.textContent).toContain('regla 4');
      expect(within(limits).getByText('Limitaciones del modelo (2)')).toBeDefined();
      expect(limits.textContent).toContain('Limitación uno del modelo.');
      expect(limits.textContent).toContain('Limitación dos: no es PoP.');
      expect(within(evidence).getByTestId(`provenance-${id}`).textContent).toMatch(/Fuente: TEST_FIXTURE · corte .* · antigüedad 1 s · 1Day · v1\.0\.0/);
    }
    expect(screen.getByTestId('unavailable-FUNDAMENTAL').textContent).toBe('Motivo de UNAVAILABLE');
    expect(screen.getByTestId('score-FUNDAMENTAL').textContent).toBe('N/A');
    expect(within(screen.getByTestId('card-INDICADORES')).getByText('Datos degradados')).toBeDefined();
    expect(within(screen.getByTestId('card-MONTE_CARLO')).getByText('PASS')).toBeDefined();
  }, 30000);
});
