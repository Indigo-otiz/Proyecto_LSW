import React from 'react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import type { CoreEvidence } from '@sixseven/contracts';
import { GeminiAssistantSection, NEWS_VISIBLE_LIMIT, RecentNewsSection } from '../screener/Mode2Sections';
import { CoreDiagnosisCard, NEWS_LINK_METRIC_PREFIX } from '../screener/CoreDiagnosisCard';
import { api } from '../../services/api';
import { dto } from './helpers';

afterEach(() => { cleanup(); vi.restoreAllMocks(); });

const PUBLISHED = '2026-11-25T12:00:00.000Z';
const item = (i: number, url: string | null = `https://www.example.com/articulo/${i}?utm=${'x'.repeat(120)}`): CoreEvidence => ({
  metric: `${NEWS_LINK_METRIC_PREFIX}${i}`, observedValue: url ?? 'sin enlace', thresholdValue: PUBLISHED,
  interpretation: `Titular ${i} | fuente ALPACA | publicado ${PUBLISHED} | términos: apple, ventas`,
});
const noticias = (n: number, extra: CoreEvidence[] = []) =>
  dto('NOTICIAS', 'PASS', 0.9, { evidence: [...Array.from({ length: n }, (_, k) => item(k + 1)), ...extra], confidence: 0.7 });

describe('Noticias recientes (Modo 2)', () => {
  it('lista las siete noticias en su orden, con titular enlazado, fecha, fuente y dominio, sin URL larga visible', () => {
    render(<RecentNewsSection result={noticias(7)} />);
    expect(screen.getByRole('heading', { name: /Noticias recientes/ }).textContent).toContain('(7)');
    const links = screen.getAllByTestId(/^news-link-/);
    expect(links.map((a) => a.textContent)).toEqual([1, 2, 3, 4, 5, 6, 7].map((i) => `Titular ${i}`));
    expect(links[0]!.getAttribute('href')).toContain('https://www.example.com/articulo/1');
    expect(links[0]!.getAttribute('rel')).toContain('noopener');
    const row = links[0]!.closest('li')!;
    expect(row.textContent).toContain(`Publicada: ${PUBLISHED}`);
    expect(row.textContent).toContain('example.com');
    expect(row.textContent).toContain('fuente ALPACA');
    expect(screen.queryByTestId('news-toggle')).toBeNull(); // 7 ≤ límite: nada oculto
    expect(screen.getByTestId('news-provenance').textContent).toContain('Fuente:');
  });
  it('con muchas noticias muestra un subconjunto y un control para ver todas; ninguna se pierde', () => {
    const n = NEWS_VISIBLE_LIMIT + 4;
    render(<RecentNewsSection result={noticias(n)} />);
    expect(screen.getAllByTestId(/^news-link-/).length).toBe(5);
    fireEvent.click(screen.getByTestId('news-toggle'));
    expect(screen.getAllByTestId(/^news-link-/).length).toBe(n);
    fireEvent.click(screen.getByTestId('news-toggle'));
    expect(screen.getAllByTestId(/^news-link-/).length).toBe(5);
  });
  it('un enlace inseguro se muestra como texto, nunca como href, y el detalle conserva el texto íntegro', () => {
    const r = dto('NOTICIAS', 'PASS', 0.9, { evidence: [item(1, 'javascript:alert(1)')] });
    render(<RecentNewsSection result={r} />);
    expect(screen.queryByTestId('news-link-news.link.1')).toBeNull();
    expect(screen.getByTestId('news-text-news.link.1').textContent).toBe('Titular 1');
  });
  it('sin noticias declaradas no se pinta ninguna sección', () => {
    const { container } = render(<RecentNewsSection result={dto('NOTICIAS', 'PASS', 0.9, { evidence: [] })} />);
    expect(container.innerHTML).toBe('');
    expect(render(<RecentNewsSection result={undefined} />).container.innerHTML).toBe('');
  });
  it('declara las noticias no listadas por el tope del core', () => {
    render(<RecentNewsSection result={noticias(2, [{ metric: 'news.listed', observedValue: 2, thresholdValue: 5, interpretation: 'i' }])} />);
    expect(screen.getByRole('heading', { name: /Noticias recientes/ }).textContent).toContain('(2 de 5)');
    expect(screen.getByTestId('news-not-listed-NOTICIAS').textContent).toContain('3 noticia(s)');
  });
  it('la ficha compartida (otros modos) conserva su propia lista sin cambios', () => {
    render(<CoreDiagnosisCard coreId="NOTICIAS" result={noticias(2)} />);
    expect(screen.getByTestId('news-NOTICIAS').textContent).toContain('Noticias y fuentes (2)');
  });
});

describe('Asistente de análisis (Gemini) en Modo 2', () => {
  const ia = dto('IA', 'PASS', 0.8, { evidence: [] });
  const context = { symbol: 'AAPL', strategy: 'CASH_SECURED_PUT' as const, activeCoreIds: [] as never[], coreWeights: {} };
  it('no aparece sin resultado del core IA y empieza oculto con el control actual', () => {
    expect(render(<GeminiAssistantSection results={[noticias(1)]} conversationContext={context} />).container.innerHTML).toBe('');
    cleanup();
    render(<GeminiAssistantSection results={[ia]} conversationContext={context} />);
    const toggle = screen.getByTestId('toggle-ia-conversation');
    expect(toggle.textContent).toContain('Consultar con Gemini');
    expect(screen.getByTestId('ia-conversation-panel').closest('[hidden]')).not.toBeNull();
    fireEvent.click(toggle);
    expect(toggle.textContent).toContain('Ocultar conversación');
    expect(screen.getByTestId('ia-conversation-panel').closest('[hidden]')).toBeNull();
    expect(screen.getByText('Las respuestas conversacionales no modifican la evaluación oficial.')).toBeDefined();
  });
  it('envía una pregunta sugerida, conserva la conversación al ocultar y mostrar, y Reiniciar la borra', async () => {
    const ask = vi.spyOn(api, 'askIaConversation').mockResolvedValue({ status: 'OK', answer: 'Respuesta de prueba del asistente.', suggestedQuestions: [] } as never);
    render(<GeminiAssistantSection results={[ia]} conversationContext={context} />);
    fireEvent.click(screen.getByTestId('toggle-ia-conversation'));
    fireEvent.click(screen.getByRole('button', { name: '¿Por qué emitiste este veredicto?' }));
    await waitFor(() => expect(screen.getByText('Respuesta de prueba del asistente.')).toBeDefined());
    expect(ask).toHaveBeenCalledOnce();
    fireEvent.click(screen.getByTestId('toggle-ia-conversation')); // ocultar
    fireEvent.click(screen.getByTestId('toggle-ia-conversation')); // mostrar
    expect(screen.getByText('Respuesta de prueba del asistente.')).toBeDefined();
    fireEvent.click(screen.getByRole('button', { name: /Reiniciar/i }));
    expect(screen.queryByText('Respuesta de prueba del asistente.')).toBeNull();
  });
});
