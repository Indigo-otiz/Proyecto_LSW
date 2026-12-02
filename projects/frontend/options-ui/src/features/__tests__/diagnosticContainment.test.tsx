import React from 'react';
import fs from 'node:fs';
import path from 'node:path';
import { describe, it, expect, vi, afterEach } from 'vitest';
import { render, screen, fireEvent, waitFor, within } from '@testing-library/react';
import type { CoreResultDTO, CoreStatus } from '@sixseven/contracts';
import { CoreDiagnosisCard, CoreDiagnosisGrid } from '../screener/CoreDiagnosisCard';
import { ContainedText, CONTAINED_TEXT_MAX_CHARS } from '../../components/ContainedText';
import { dto } from './helpers';

// F02: JSDOM NO mide layout; el tamaño real se valida en Chrome (openspec/changes/v2-f02-diagnostico-json-contenido/evidencia-*.md).
const BIG_JSON = JSON.stringify({ nested: { a: { b: { c: [1, 2, 3] } } }, list: Array.from({ length: 800 }, (_, i) => ({ id: i, v: `valor-${i}` })) });
const NO_SPACES = 'A'.repeat(4000);
const LONG_ERROR = `HTTP 502 upstream: ${BIG_JSON.slice(0, 3000)}`;

const longResult = (status: CoreStatus): CoreResultDTO => dto('TECNICO', status, status === 'UNAVAILABLE' ? 0 : 0.61, {
  signal: 'HOLD',
  confidence: 0.4,
  explanation: BIG_JSON,
  limitations: [BIG_JSON, NO_SPACES, 'limitación corta', LONG_ERROR],
  evidence: [{ metric: 'm_largo_' + 'z'.repeat(300), observedValue: BIG_JSON, thresholdValue: NO_SPACES, interpretation: 'x' }],
});

afterEach(() => { vi.unstubAllGlobals(); });

describe('F02: ContainedText', () => {
  it('texto corto: se muestra tal cual, sin detalle ni botón', () => {
    const { container } = render(<ContainedText text="corto" />);
    expect(container.textContent).toBe('corto');
    expect(container.querySelector('details')).toBeNull();
  });

  it('texto vacío: no falla y no crea detalle', () => {
    const { container } = render(<ContainedText text="" />);
    expect(container.querySelector('details')).toBeNull();
    expect(container.textContent).toBe('');
  });

  it('texto en el umbral exacto no se resume; uno más sí', () => {
    const edge = 'x'.repeat(CONTAINED_TEXT_MAX_CHARS);
    expect(render(<ContainedText text={edge} />).container.querySelector('details')).toBeNull();
    expect(render(<ContainedText text={edge + 'y'} />).container.querySelector('details')).not.toBeNull();
  });

  it('texto largo: texto COMPLETO íntegro en el detalle con scroll acotado y foco por teclado', () => {
    render(<ContainedText text={BIG_JSON} label="Explicación" />);
    const full = screen.getByTestId('contained-text-full');
    expect(full.textContent).toBe(BIG_JSON);
    expect(full.className).toContain('max-h-48');
    expect(full.className).toContain('overflow-auto');
    expect(full.className).toContain('whitespace-pre-wrap');
    expect(full.className).toContain('[overflow-wrap:anywhere]');
    expect(full.getAttribute('tabindex')).toBe('0');
    expect(full.getAttribute('aria-label')).toBe('Explicación completo');
    expect(screen.getByText(new RegExp(`ver completo \\(${BIG_JSON.length} caracteres\\)`))).toBeTruthy();
  });

  it('cadena sin espacios: ajuste seguro y texto íntegro', () => {
    render(<ContainedText text={NO_SPACES} />);
    expect(screen.getByTestId('contained-text-full').textContent).toBe(NO_SPACES);
    expect(screen.getByTestId('contained-text').className).toContain('break-words');
  });

  it('«Copiar» entrega el texto completo y es un botón accesible', async () => {
    const writeText = vi.fn(async () => undefined);
    vi.stubGlobal('navigator', { ...navigator, clipboard: { writeText } });
    render(<ContainedText text={BIG_JSON} />);
    const btn = screen.getByRole('button', { name: 'Copiar' });
    expect(btn.getAttribute('type')).toBe('button');
    fireEvent.click(btn);
    expect(writeText).toHaveBeenCalledWith(BIG_JSON);
    await waitFor(() => expect(screen.getByRole('button', { name: 'Copiado' })).toBeTruthy());
  });

  it.each([
    ['ausente', undefined],
    ['rechazado', { writeText: vi.fn(async () => { throw new Error('denied'); }) }],
    ['con excepción síncrona', { writeText: vi.fn(() => { throw new Error('sync'); }) }],
  ])('portapapeles %s: no lanza, NO declara «Copiado» y avisa del fallo', async (_n, clipboard) => {
    vi.stubGlobal('navigator', { ...navigator, clipboard });
    render(<ContainedText text={BIG_JSON} />);
    expect(() => fireEvent.click(screen.getByRole('button', { name: 'Copiar' }))).not.toThrow();
    await waitFor(() => expect(screen.getByRole('button', { name: 'No se pudo copiar' })).toBeTruthy());
    expect(screen.queryByRole('button', { name: 'Copiado' })).toBeNull();
    expect(screen.getByTestId('contained-text-full').textContent).toBe(BIG_JSON);
  });
});

describe('F02: fichas de core con datos largos', () => {
  const statuses: CoreStatus[] = ['PASS', 'FAIL', 'DEGRADED', 'UNAVAILABLE'];

  it.each(statuses)('%s: estado, señal y score originales visibles y ningún texto se pierde', (status) => {
    const result = longResult(status);
    const frozen = JSON.stringify(result);
    render(<CoreDiagnosisCard coreId="TECNICO" result={result} />);
    const card = screen.getByTestId('card-TECNICO');
    expect(within(card).getAllByText(status).length).toBeGreaterThan(0);
    expect(screen.getByTestId('signal-TECNICO').textContent).toBe('HOLD');
    expect(screen.getByTestId('score-TECNICO').textContent).toBe(status === 'UNAVAILABLE' ? 'N/A' : '0.61');
    const fulls = screen.getAllByTestId('contained-text-full').map((n) => n.textContent);
    expect(fulls).toContain(BIG_JSON);
    expect(fulls).toContain(NO_SPACES);
    expect(fulls).toContain(LONG_ERROR);
    expect(card.textContent).toContain('limitación corta');
    expect(JSON.stringify(result)).toBe(frozen); // la presentación no muta el DTO
  });

  it('la tarjeta y la rejilla declaran contención (min-w-0, una columna base)', () => {
    render(<CoreDiagnosisGrid results={[longResult('PASS')]} />);
    expect(screen.getByTestId('card-TECNICO').className).toContain('min-w-0');
    expect(screen.getByTestId('core-grid').className).toContain('grid-cols-1');
  });

  it('condiciones vacías: sin evidencia, limitaciones ni explicación no falla ni crea detalles', () => {
    const empty = dto('TECNICO', 'PASS', 0.5, { explanation: '', limitations: [], evidence: [] });
    const { container } = render(<CoreDiagnosisCard coreId="TECNICO" result={empty} />);
    expect(container.querySelector('details')).toBeNull();
    expect(screen.getByTestId('signal-TECNICO')).toBeTruthy();
  });

  it('desactivado y sin evaluación no cambian', () => {
    render(<><CoreDiagnosisCard coreId="TECNICO" disabled /><CoreDiagnosisCard coreId="FUNDAMENTAL" /></>);
    expect(screen.getByText('Desactivado')).toBeTruthy();
    expect(screen.getByText('Sin evaluación.')).toBeTruthy();
  });

  it('valor numérico de evidencia se redondea igual que antes', () => {
    const r = dto('TECNICO', 'PASS', 0.5, { evidence: [{ metric: 'rsi', observedValue: 55.123456, thresholdValue: 70, interpretation: 'i' }] });
    render(<CoreDiagnosisCard coreId="TECNICO" result={r} />);
    expect(screen.getByLabelText('Métricas clave').textContent).toBe('rsi: 55.1235 (umbral 70)');
  });
});

describe('F02: avisos y errores de los modos', () => {
  const css = fs.readFileSync(path.resolve(__dirname, '../../index.css'), 'utf8');
  it('index.css acota alertas, estados y avisos de datos (ajuste de texto y altura máxima con scroll)', () => {
    const rule = css.slice(css.indexOf("[role='alert']"));
    expect(rule).toContain("[role='status']");
    expect(rule).toContain("[data-testid='data-warnings']");
    expect(rule).toContain('overflow-wrap: anywhere');
    expect(rule).toContain('max-height: 12rem');
    expect(rule).toContain('overflow-y: auto');
  });
});
