import React from 'react';
import { describe, it, expect, vi } from 'vitest';
import { render, screen, fireEvent } from '@testing-library/react';
import { ConfluenceToggles } from '../confluence/ConfluenceToggles';
import type { ConfluenceSummary } from '../confluence/confluenceTypes';
import { dto } from './helpers';

const results = [
  dto('TECNICO', 'PASS', 1),
  dto('INDICADORES', 'FAIL', 0),
  dto('FUNDAMENTAL', 'UNAVAILABLE', 0),
];

describe('ConfluenceToggles (task 3.3)', () => {
  it('recalcula al alternar un core y al cambiar su peso', () => {
    const seen: (ConfluenceSummary | null)[] = [];
    render(<ConfluenceToggles results={results} onSummaryChange={(s) => seen.push(s)} />);
    expect(screen.getByTestId('confluence-pct').textContent).toBe('50.0%');
    expect(screen.getByTestId('confluence-label').textContent).toBe('1 de 2 cores evaluables favorables (1 core sin datos suficientes)');
    expect(screen.getByTestId('neutralized-FUNDAMENTAL')).toBeDefined();

    // Cambiar el peso del técnico a 3 -> (1*3 + 0*1) / 4 = 75 %
    fireEvent.change(screen.getByLabelText('Peso Soportes y resistencias'), { target: { value: '3' } });
    expect(screen.getByTestId('confluence-pct').textContent).toBe('75.0%');

    // Desactivar indicadores -> solo técnico: 100 %
    fireEvent.click(screen.getByLabelText('Activar Indicadores técnicos'));
    expect(screen.getByTestId('confluence-pct').textContent).toBe('100.0%');
    expect(seen.at(-1)?.confluencePct).toBe(100);
  });

  it('sin cores evaluables muestra NO EVALUABLE y N/A, no 0 %', () => {
    render(<ConfluenceToggles results={[dto('FUNDAMENTAL', 'UNAVAILABLE', 0)]} />);
    expect(screen.getByTestId('confluence-pct').textContent).toBe('N/A');
    expect(screen.getByTestId('badge-no-evaluable')).toBeDefined();
    expect(screen.getByTestId('confluence-label').textContent).toBe('Sin evaluación cuantitativa disponible');
  });

  it('desactivar todos los cores conduce a NO EVALUABLE', () => {
    render(<ConfluenceToggles results={results} />);
    fireEvent.click(screen.getByLabelText('Activar Soportes y resistencias'));
    fireEvent.click(screen.getByLabelText('Activar Indicadores técnicos'));
    fireEvent.click(screen.getByLabelText('Activar Fundamental'));
    expect(screen.getByTestId('confluence-pct').textContent).toBe('N/A');
  });

  it('resultados incoherentes se rechazan con una alerta y sin resumen', () => {
    const onChange = vi.fn();
    render(<ConfluenceToggles results={[dto('TECNICO', 'PASS', 1), dto('INDICADORES', 'PASS', 1, { symbol: 'MSFT' })]} onSummaryChange={onChange} />);
    expect(screen.getByRole('alert').textContent).toContain('incoherentes');
    expect(onChange).toHaveBeenLastCalledWith(null);
  });

  it('declara que la confluencia no es PoP', () => {
    render(<ConfluenceToggles results={results} />);
    expect(screen.getByText(/no es la probabilidad de beneficio/i)).toBeDefined();
  });
});
