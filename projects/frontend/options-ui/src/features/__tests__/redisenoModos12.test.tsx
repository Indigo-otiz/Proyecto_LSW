// Rediseño local de los Modos 1 y 2: ayuda del universo, título del resumen y confluencia alineada. Solo presentación.
import React from 'react';
import { afterEach, describe, expect, it } from 'vitest';
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { HelpTip } from '../../components/HelpTip';
import { AiExplainerDrawer } from '../explainer/AiExplainerDrawer';
import { ConfluenceToggles } from '../confluence/ConfluenceToggles';
import { CORE_IDS, CORE_LABELS } from '../confluence/confluenceTypes';
import { dto } from './helpers';

afterEach(cleanup);

describe('HelpTip (ayuda flotante del universo)', () => {
  const text = 'Selecciona el conjunto de activos que SIXSEVEN revisará para encontrar oportunidades.';
  it('abre con clic, muestra el texto original, cierra con Escape, con otro clic y al pulsar fuera', () => {
    render(<div><HelpTip label="Ayuda: universo de búsqueda" text={text} /><button>fuera</button></div>);
    const btn = screen.getByRole('button', { name: 'Ayuda: universo de búsqueda' });
    const tip = () => screen.getByRole('tooltip', { hidden: true });
    expect(btn.getAttribute('aria-expanded')).toBe('false');
    expect(tip().hasAttribute('hidden')).toBe(true);
    fireEvent.click(btn);
    expect(btn.getAttribute('aria-expanded')).toBe('true');
    expect(tip().hasAttribute('hidden')).toBe(false);
    expect(tip().textContent).toBe(text);
    fireEvent.keyDown(btn, { key: 'Escape' });
    expect(btn.getAttribute('aria-expanded')).toBe('false');
    fireEvent.click(btn);
    fireEvent.click(btn);
    expect(btn.getAttribute('aria-expanded')).toBe('false');
    fireEvent.click(btn);
    fireEvent.mouseDown(screen.getByText('fuera'));
    expect(btn.getAttribute('aria-expanded')).toBe('false');
  });
});

describe('Resumen del Analisis', () => {
  it('el encabezado visible cambia; el identificador interno IA_EXPLAINER se conserva', () => {
    render(<AiExplainerDrawer symbol="AAPL" strategy="COVERED_CALL" results={[]} summary={null} />);
    expect(screen.getByRole('button', { name: /Resumen del Analisis/ })).toBeTruthy();
    expect(screen.queryByText(/Explicación cualitativa/)).toBeNull();
    expect(screen.getByTestId('ai-explainer').getAttribute('aria-label')).toBe('IA_EXPLAINER');
  });
});

describe('Confluencia alineada (Modo 2)', () => {
  const results = CORE_IDS.map((id, i) => dto(id, i === 0 ? 'UNAVAILABLE' : i % 2 ? 'PASS' : 'FAIL', i === 0 ? 0 : i % 2 ? 1 : 0));
  it('conserva los ocho cores, estados, pesos editables y peso efectivo 0; el porcentaje sigue visible', () => {
    render(<ConfluenceToggles results={results} aligned />);
    for (const id of CORE_IDS) {
      expect(screen.getByTestId(`row-${id}`)).toBeTruthy();
      expect(screen.getByLabelText(`Activar ${CORE_LABELS[id]}`)).toBeTruthy();
      expect(screen.getByLabelText(`Peso ${CORE_LABELS[id]}`)).toBeTruthy();
    }
    expect(CORE_IDS).toHaveLength(8);
    expect(screen.getByTestId('confluence-pct').textContent).toMatch(/%$|N\/A/);
    expect(screen.getAllByText('UNAVAILABLE').length).toBeGreaterThan(0);
    expect(screen.getAllByText('PASS').length).toBeGreaterThan(0);
    expect(screen.getAllByText('FAIL').length).toBeGreaterThan(0);
    expect(screen.getByText(/no es la probabilidad de beneficio \(PoP\)/)).toBeTruthy();
    fireEvent.change(screen.getByLabelText(`Peso ${CORE_LABELS[CORE_IDS[1]!]}`), { target: { value: '3' } });
    expect((screen.getByLabelText(`Peso ${CORE_LABELS[CORE_IDS[1]!]}`) as HTMLInputElement).value).toBe('3');
  });
  it('el cálculo es idéntico con y sin `aligned`', () => {
    const a = render(<ConfluenceToggles results={results} />);
    const plain = screen.getByTestId('confluence-pct').textContent;
    a.unmount();
    render(<ConfluenceToggles results={results} aligned />);
    expect(screen.getByTestId('confluence-pct').textContent).toBe(plain);
  });
});
