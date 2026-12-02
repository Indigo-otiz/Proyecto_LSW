// Presentación legible de la evidencia de los cores en Modo 2. Evidencia SINTÉTICA con la forma real de cada core.
import React from 'react';
import { afterEach, describe, expect, it } from 'vitest';
import { cleanup, fireEvent, render, screen, within } from '@testing-library/react';
import type { CoreEvidence } from '@sixseven/contracts';
import { EvidenceView, formatValue } from '../screener/evidenceView';

afterEach(cleanup);
const ev = (metric: string, observedValue: number | string, thresholdValue: number | string, interpretation = ''): CoreEvidence => ({ metric, observedValue, thresholdValue, interpretation });

describe('Valores en lenguaje claro, sin claves técnicas como etiqueta', () => {
  it('W4 · la tendencia CC de Estrategia propia se rotula como calculada automáticamente, nunca como declarada', () => {
    render(<EvidenceView coreId="ESTRATEGIA_PROPIA" evidence={[ev('EP-10.trend', 'NEUTRAL', 'NEUTRAL or SLIGHTLY_BULLISH', 'PASS')]} />);
    const el = screen.getByTestId('ev-ESTRATEGIA_PROPIA-EP-10.trend');
    expect(el.querySelector('[data-ev="label"]')!.textContent).toBe('Tendencia calculada automáticamente');
    expect(el.textContent).not.toMatch(/declarada/i);
  });
  it('Estrategia propia: días, delta, dinero, porcentaje y faltantes como «No proporcionado» (nunca cero)', () => {
    render(<EvidenceView coreId="ESTRATEGIA_PROPIA" evidence={[
      ev('EP-04.dte', 36, '[30,45] calendar UTC days', 'PASS'), ev('EP-05.deltaUnitLong', -0.26271, '[-0.35,-0.20]', 'PASS'),
      ev('EP-08.netPremium', 964, '> 0 USD total', 'PASS'), ev('EP-07.availableCash', 'NOT_PROVIDED', 'strike * quantity * multiplier required', ''),
      ev('EP-09.annualizedReturn', 0.24456, 0.1, 'PASS'), ev('EP-10.willingToOwn', 'NOT_PROVIDED', 'ORDER_CONFIRMATION', 'Condición de confirmación de la orden'),
    ]} />);
    const row = (m: string) => { const el = screen.getByTestId(`ev-ESTRATEGIA_PROPIA-${m}`); return `${el.querySelector('[data-ev="label"]')!.textContent}${el.querySelector('[data-ev="value"]')!.textContent}`; };
    expect(row('EP-04.dte')).toBe('Días al vencimiento36 días');
    expect(row('EP-05.deltaUnitLong')).toBe('Delta-0.2627');
    expect(row('EP-08.netPremium')).toBe('Prima neta$964.00');
    expect(row('EP-07.availableCash')).toBe('Efectivo disponibleNo proporcionado');
    expect(row('EP-09.annualizedReturn')).toBe('Rendimiento anualizado24.46 %');
    // [EP-10] rev. 6: la aceptación de asignación es informativa (se confirma en la orden), no una regla evaluada.
    expect(row('EP-10.willingToOwn')).toBe('Aceptación de asignación (se confirma en la orden)No proporcionado');
    // las claves técnicas solo están en «Ver datos originales»
    const raw = screen.getByTestId('ev-ESTRATEGIA_PROPIA-raw') as HTMLDetailsElement;
    expect(raw.open).toBe(false);
    expect(raw.textContent).toContain('EP-04.dte');
    for (const m of ['EP-04.dte', 'EP-08.netPremium']) expect(screen.getByTestId(`ev-ESTRATEGIA_PROPIA-${m}`).textContent).not.toContain(m);
  });

  it('formatValue no inventa: texto desconocido intacto, ausente ≠ 0, UNAVAILABLE en claro', () => {
    expect(formatValue(null, 'usd')).toBe('No proporcionado');
    expect(formatValue('MISSING_DATA', 'num2')).toBe('Faltan datos');
    expect(formatValue('UNAVAILABLE', 'text')).toBe('No disponible');
    expect(formatValue('ALGO_DESCONOCIDO', 'text')).toBe('ALGO_DESCONOCIDO');
    expect(formatValue(0, 'usd')).toBe('$0.00'); // un cero real sigue siendo cero
    expect(formatValue(57600, 'age')).toBe('16 h');
    expect(formatValue(0.5, 'vote')).toBe('Neutral');
    // códigos de estado reales de INSTITUCIONAL / NOTICIAS / MC, en claro
    expect(formatValue('NO_DISPONIBLE', 'days')).toBe('No disponible');
    expect(formatValue('INSUFFICIENT_OPTION_VOLUME', 'num4')).toBe('Volumen de opciones insuficiente');
    expect(formatValue('NO_CONTRACT_BASELINE', 'num2')).toBe('Sin historial de 20 sesiones del contrato');
    expect(formatValue('STALE_DATA', 'text')).toBe('Dato desactualizado');
  });

  it('Fundamental: margen operativo y crecimiento de ingresos como porcentaje', () => {
    render(<EvidenceView coreId="FUNDAMENTAL" evidence={[ev('FND-02.operatingMargin', 0.3300997840587761, '> 0', 'Margen operativo positivo'), ev('FND-02.revenueGrowthYoY', 0.1506, 'informativo', '')]} />);
    expect(screen.getByTestId('ev-FUNDAMENTAL-FND-02.operatingMargin').querySelector('[data-ev="value"]')!.textContent).toBe('33.01 %');
    expect(screen.getByTestId('ev-FUNDAMENTAL-FND-02.revenueGrowthYoY').querySelector('[data-ev="value"]')!.textContent).toBe('15.06 %');
  });
});

describe('Valores largos: ajuste en varias líneas, texto completo', () => {
  it('referencia de aprobación e identificadores sin espacios se conservan íntegros y pueden partirse', () => {
    const ref = 'C08-UI-EDUCATIONAL-ASSUMPTIONS (no es una política financiera aprobada) · coordinación académica y aprobación docente pendiente de registro formal';
    const id = 'POLICY_ID_SIN_ESPACIOS_' + 'X'.repeat(120);
    render(<EvidenceView coreId="FUNDAMENTAL" evidence={[ev('FND-01.approvalRef', ref, 'n/a', ''), ev('FND-01.policyId', id, 'n/a', '')]} />);
    for (const [m, text] of [['FND-01.approvalRef', ref], ['FND-01.policyId', id]] as const) {
      const row = screen.getByTestId(`ev-FUNDAMENTAL-${m}`);
      const value = row.querySelector('[data-ev="value"]')!;
      expect(value.textContent).toBe(text); // sin recorte ni puntos suspensivos
      expect(value.className).not.toContain('shrink-0');
      expect(value.className).toContain('[overflow-wrap:anywhere]');
      expect(value.className).toContain('max-w-[60%]');
    }
  });
});

describe('Criterio en una ayuda contextual (clic, foco, Escape)', () => {
  it('muestra el criterio real y la explicación del core; se abre con clic o foco y se cierra con Escape', () => {
    render(<EvidenceView coreId="INDICADORES" evidence={[ev('rsi14', 74.4959, '<35 CSP; >65 CC', 'RSI14 de Wilder; igualdades 35/65 neutrales.')]} />);
    const btn = screen.getByRole('button', { name: 'Criterio de RSI (14)' });
    const tip = document.getElementById(btn.getAttribute('aria-controls')!)!;
    expect(tip.hidden).toBe(true);
    fireEvent.click(btn);
    expect(tip.hidden).toBe(false);
    expect(tip.textContent).toBe('Criterio: <35 CSP; >65 CCRSI14 de Wilder; igualdades 35/65 neutrales.');
    fireEvent.keyDown(btn, { key: 'Escape' });
    expect(tip.hidden).toBe(true);
    fireEvent.focus(btn);
    expect(tip.hidden).toBe(false);
    fireEvent.blur(btn);
    expect(tip.hidden).toBe(true);
    expect(screen.getByTestId('ev-INDICADORES-rsi14').textContent).toContain('74.50');
  });
});

describe('Estructuras complejas como tablas y listas', () => {
  const level = (role: string, price: number, validated: boolean, availableAt: string | null) => JSON.stringify({ role, anchor: price, anchorAt: '2026-03-14T05:00:00.000Z', price, lower: price - 1, upper: price + 1,
    members: [], touches: validated ? [{}, {}] : [{}], decisions: [], lastBreakIndex: null, lastBreakAt: null, priceDefinedAt: '2026-03-20T05:00:00.000Z', validFrom: validated ? '2026-04-01T05:00:00.000Z' : null, availableAt, validated });

  it('soportes y resistencias: niveles con detectado / válido desde / disponible / validado; pivotes históricos aparte; selección', () => {
    render(<EvidenceView coreId="TECNICO" evidence={[
      ev('TEC.pivots', JSON.stringify([{ originIndex: 7, originAt: '2026-03-02T05:00:00.000Z', confirmedIndex: 10, confirmedAt: '2026-03-06T05:00:00.000Z', role: 'RESISTANCE', price: 104.17 }]), 'strict L/R extrema', 'Origin and confirmation are separate'),
      ev('TEC.level.0', level('SUPPORT', 97.14, true, '2026-04-01T05:00:00.000Z'), 'two current separated tests', ''),
      ev('TEC.level.1', level('RESISTANCE', 120, false, null), 'two current separated tests', ''),
      ev('TEC.selection', JSON.stringify({ support: null, resistance: null }), 'nearest valid side', ''),
      ev('TEC.rule.NO_VALID_SUPPORT', 'NO_VALID_SUPPORT', 'strike < support', 'FAIL'),
      ev('TEC.identity', '{"symbol":"AAPL"}', 'C00', ''),
    ]} />);
    const levels = screen.getByTestId('ev-TECNICO-levels');
    const rows = within(levels).getAllByRole('row').map((r) => r.textContent);
    expect(rows[1]).toBe('Soporte$97.14$96.14 – $98.1422026-03-14 05:00 UTC2026-04-01 05:00 UTC2026-04-01 05:00 UTCSí—');
    expect(rows[2]).toBe('Resistencia$120.00$119.00 – $121.001—————No—'.replace('1—————No—', '12026-03-14 05:00 UTC——No—'));
    expect(levels.textContent).toContain('ningún nivel validado del lado correcto del precio');
    const pivots = screen.getByTestId('ev-TECNICO-pivots') as HTMLDetailsElement;
    expect(pivots.open).toBe(false);
    expect(pivots.textContent).toContain('no son niveles vigentes');
    expect(screen.getByTestId('ev-TECNICO-TEC.rule.NO_VALID_SUPPORT').textContent).toContain('Resultado: NO_VALID_SUPPORT');
    // estructuras de auditoría solo en datos originales, íntegras
    expect(screen.getByTestId('ev-TECNICO-raw').textContent).toContain('TEC.identity');
    expect(screen.getByTestId('ev-TECNICO-raw').textContent).toContain('"symbol":"AAPL"');
    expect(screen.queryByText(/originIndex/, { selector: 'td,li > span:not([class*="ContainedText"])' })).toBeNull();
  });

  it('Monte Carlo: percentiles en tablas; votos de indicadores en claro; desconocidos en «Otros datos técnicos»', () => {
    render(<EvidenceView coreId="MONTE_CARLO" evidence={[
      ev('MC.probabilityOfProfit', 0.7278, 0.7, 'Cálculo terminal condicional a los supuestos explícitos.'),
      ev('MC.price.p5', 97.95, 'USD per underlying unit', ''), ev('MC.price.p50', 115.06, 'USD per underlying unit', ''),
      ev('MC.pnl.min', -2850.4, 'USD total', 'Mínimo muestral, no límite de pérdida garantizado.'), ev('MC.pnl.mean', -60.73, 'USD total', ''),
      ev('MC.desconocido', 3, 'x', ''),
    ]} />);
    expect(screen.getByTestId('ev-MONTE_CARLO-MC.probabilityOfProfit').querySelector('[data-ev="value"]')!.textContent).toBe('72.78 %');
    const mc = screen.getByTestId('ev-MONTE_CARLO-mc');
    expect(mc.textContent).toContain('P5$97.95');
    expect(mc.textContent).toContain('Mínimo−$2,850.40');
    expect(mc.textContent).toContain('no un límite de pérdida garantizado');
    expect(screen.getByTestId('ev-MONTE_CARLO-other').textContent).toContain('MC.desconocido: 3');
    cleanup();
    render(<EvidenceView coreId="INDICADORES" evidence={[ev('vote.rsi', 0, '0 desfavorable;0.5 neutral;1 favorable', ''), ev('vote.macd', 1, '0 desfavorable;0.5 neutral;1 favorable', '')]} />);
    expect(screen.getByTestId('ev-INDICADORES-vote.rsi').querySelector('[data-ev="value"]')!.textContent).toBe('Desfavorable');
    expect(screen.getByTestId('ev-INDICADORES-vote.macd').querySelector('[data-ev="value"]')!.textContent).toBe('Favorable');
  });
});
