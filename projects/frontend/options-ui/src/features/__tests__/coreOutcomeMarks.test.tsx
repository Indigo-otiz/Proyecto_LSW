import React from 'react';
import { afterEach, describe, expect, it } from 'vitest';
import { cleanup, render, screen, within } from '@testing-library/react';
import type { CoreStatus } from '@sixseven/contracts';
import { CoreDiagnosisCard, CoreDiagnosisGrid } from '../screener/CoreDiagnosisCard';
import { dto } from './helpers';

afterEach(() => cleanup());

const evidence = [
  { metric: 'FND-03.debtToEquity', observedValue: 0.8, thresholdValue: '<= 1.5', interpretation: 'i' },
  { metric: 'FND-02.eps', observedValue: -1, thresholdValue: '> 0', interpretation: 'i' },
  { metric: 'close', observedValue: 101.2, thresholdValue: 'Última vela elegible', interpretation: 'i' },
  { metric: 'FND-03.currentRatio', observedValue: 'NOT_PROVIDED', thresholdValue: '>= 1', interpretation: 'i' },
];

describe('[UMB-UI-01] marca del core junto a su nombre', () => {
  it('PASS muestra palomita verde y el badge sigue diciendo PASS', () => {
    render(<CoreDiagnosisCard coreId="FUNDAMENTAL" result={dto('FUNDAMENTAL', 'PASS', 0.8)} />);
    const mark = screen.getByTestId('core-outcome-FUNDAMENTAL');
    expect(mark.getAttribute('data-outcome')).toBe('PASS');
    expect(mark.getAttribute('aria-label')).toBe('Cumple');
    expect(mark.className).toContain('text-ss-gain');
    expect(within(screen.getByTestId('card-FUNDAMENTAL')).getByText('PASS')).toBeTruthy();
  });

  it('FAIL muestra X roja y el badge sigue diciendo FAIL', () => {
    render(<CoreDiagnosisCard coreId="FUNDAMENTAL" result={dto('FUNDAMENTAL', 'FAIL', 0.2)} />);
    const mark = screen.getByTestId('core-outcome-FUNDAMENTAL');
    expect(mark.getAttribute('data-outcome')).toBe('FAIL');
    expect(mark.getAttribute('aria-label')).toBe('No cumple');
    expect(mark.className).toContain('text-ss-error');
    expect(within(screen.getByTestId('card-FUNDAMENTAL')).getByText('FAIL')).toBeTruthy();
  });

  it.each<CoreStatus>(['DEGRADED', 'UNAVAILABLE'])('%s no muestra marca y conserva su aviso', (status) => {
    render(<CoreDiagnosisCard coreId="FUNDAMENTAL" result={dto('FUNDAMENTAL', status, status === 'UNAVAILABLE' ? 0 : 0.5, { evidence: [] })} />);
    expect(screen.queryByTestId('core-outcome-FUNDAMENTAL')).toBeNull();
    expect(screen.getByText(status === 'DEGRADED' ? 'Datos degradados' : 'Datos incompletos')).toBeTruthy();
  });

  it('desactivado y sin evaluación no muestran marcas', () => {
    render(<><CoreDiagnosisCard coreId="TECNICO" disabled /><CoreDiagnosisCard coreId="FUNDAMENTAL" /></>);
    expect(screen.queryAllByRole('img', { name: /cumple/i })).toHaveLength(0);
    expect(screen.getByText('Desactivado')).toBeTruthy();
    expect(screen.getByText('Sin evaluación.')).toBeTruthy();
  });
});

describe('[UMB-UI-02] marca por métrica en la ficha', () => {
  it('marca cumplidas e incumplidas; deja sin marca la informativa y el dato ausente ([UMB-UI-06])', () => {
    render(<CoreDiagnosisCard coreId="FUNDAMENTAL" result={dto('FUNDAMENTAL', 'FAIL', 0.3, { evidence })} />);
    const out = (m: string) => screen.queryByTestId(`metric-outcome-FUNDAMENTAL-${m}`)?.getAttribute('data-outcome') ?? null;
    expect(out('FND-03.debtToEquity')).toBe('PASS');
    expect(out('FND-02.eps')).toBe('FAIL');
    expect(out('close')).toBeNull();
    expect(out('FND-03.currentRatio')).toBeNull();
  });

  it('las marcas no alteran el texto de las métricas', () => {
    render(<CoreDiagnosisCard coreId="FUNDAMENTAL" result={dto('FUNDAMENTAL', 'PASS', 0.8, { evidence: evidence.slice(0, 1) })} />);
    expect(screen.getByLabelText('Métricas clave').textContent).toBe('FND-03.debtToEquity: 0.8 (umbral <= 1.5)');
  });
});

describe('[UMB-UI-03] accesibilidad y contención', () => {
  it('cada marca se anuncia como "Cumple" o "No cumple"', () => {
    render(<CoreDiagnosisCard coreId="FUNDAMENTAL" result={dto('FUNDAMENTAL', 'FAIL', 0.3, { evidence })} />);
    const card = screen.getByTestId('card-FUNDAMENTAL');
    expect(within(card).getAllByRole('img', { name: 'Cumple' })).toHaveLength(1);
    expect(within(card).getAllByRole('img', { name: 'No cumple' })).toHaveLength(2); // core + eps
  });

  it('texto largo en una métrica marcada sigue contenido y la marca queda al inicio de la línea', () => {
    const long = 'z'.repeat(4000);
    render(<CoreDiagnosisCard coreId="TECNICO" result={dto('TECNICO', 'PASS', 0.7, {
      evidence: [{ metric: 'm_' + 'x'.repeat(300), observedValue: 1, thresholdValue: '>= 0', interpretation: long }],
    })} />);
    const item = screen.getByLabelText('Métricas clave').querySelector('li')!;
    expect(item.className).toContain('min-w-0');
    expect(item.firstElementChild!.querySelector('[data-outcome="PASS"]')).not.toBeNull();
    expect((item.lastElementChild as HTMLElement).className).toContain('[overflow-wrap:anywhere]');
  });

  it('convive con la sección de noticias de #154: los enlaces no reciben marca', () => {
    render(<CoreDiagnosisCard coreId="NOTICIAS" result={dto('NOTICIAS', 'PASS', 0.7, { evidence: [
      { metric: 'freshness.ageSeconds', observedValue: 30, thresholdValue: 600, interpretation: 'i' },
      { metric: 'news.link.1', observedValue: 'https://example.com/a', thresholdValue: '2026-11-20T10:00:00Z', interpretation: 'Titular | términos: x' },
      { metric: 'news.listed', observedValue: 1, thresholdValue: 1, interpretation: 'i' },
    ] })} />);
    expect(screen.getByTestId('core-outcome-NOTICIAS').getAttribute('data-outcome')).toBe('PASS');
    expect(screen.getByTestId('metric-outcome-NOTICIAS-freshness.ageSeconds').getAttribute('data-outcome')).toBe('PASS');
    expect(screen.queryByTestId('metric-outcome-NOTICIAS-news.link.1')).toBeNull();
    expect(screen.queryByTestId('metric-outcome-NOTICIAS-news.listed')).toBeNull();
    expect(screen.getByTestId('news-link-news.link.1').getAttribute('href')).toBe('https://example.com/a');
  });

  it('la rejilla de siete fichas conserva un resultado marcado por core', () => {
    render(<CoreDiagnosisGrid results={[dto('TECNICO', 'PASS', 0.7), dto('NOTICIAS', 'FAIL', 0.1)]} />);
    expect(screen.getByTestId('core-outcome-TECNICO').getAttribute('data-outcome')).toBe('PASS');
    expect(screen.getByTestId('core-outcome-NOTICIAS').getAttribute('data-outcome')).toBe('FAIL');
  });
});

describe('UMB-ED-08 aviso de umbrales modificados por el usuario (v2-umbrales-editables-cores)', () => {
  const modified = {
    metric: 'POLICY.userModified', observedValue: 'adxFavorableMax: 30 (predeterminado 25)',
    thresholdValue: 'Predeterminado del proyecto', interpretation: 'Umbrales editados por el usuario antes del análisis.',
  };
  it('muestra el aviso aunque la evidencia quede fuera de las primeras métricas, sin marca ✓/✗', () => {
    const base = dto('INDICADORES', 'FAIL', 0.4);
    const many = Array.from({ length: 6 }, (_, i) => ({ metric: `m${i}`, observedValue: i, thresholdValue: 'informativo', interpretation: '' }));
    render(<CoreDiagnosisCard coreId="INDICADORES" result={{ ...base, evidence: [...many, modified] }} />);
    const notice = screen.getByTestId('user-modified-INDICADORES');
    expect(within(notice).getByText('Umbrales modificados por el usuario')).toBeDefined();
    expect(notice.textContent).toContain('adxFavorableMax: 30 (predeterminado 25)');
    expect(screen.queryByTestId('metric-outcome-INDICADORES-POLICY.userModified')).toBeNull();
  });
  it('sin la evidencia no hay aviso', () => {
    render(<CoreDiagnosisCard coreId="INDICADORES" result={dto('INDICADORES', 'FAIL', 0.4)} />);
    expect(screen.queryByTestId('user-modified-INDICADORES')).toBeNull();
  });
});

describe('[UMB-UI-08] métricas con marca primero', () => {
  it('muestra primero las evidencias con marca en el orden del core y no muta result.evidence', () => {
    const ordered = [
      { metric: 'info.1', observedValue: 'a', thresholdValue: 'informativo', interpretation: 'i' },
      { metric: 'info.2', observedValue: 'b', thresholdValue: 'informativo', interpretation: 'i' },
      { metric: 'info.3', observedValue: 'c', thresholdValue: 'informativo', interpretation: 'i' },
      { metric: 'info.4', observedValue: 'd', thresholdValue: 'informativo', interpretation: 'i' },
      { metric: 'rule.1', observedValue: 25, thresholdValue: '<35 CSP; >65 CC', interpretation: 'i', outcome: 'PASS' as const },
      { metric: 'rule.2', observedValue: -0.5, thresholdValue: -0.2, interpretation: 'i', outcome: 'FAIL' as const },
    ];
    const snapshot = JSON.stringify(ordered);
    const result = dto('INDICADORES', 'FAIL', 0.4, { evidence: ordered });
    render(<CoreDiagnosisCard coreId="INDICADORES" result={result} />);
    const items = Array.from(screen.getByLabelText('Métricas clave').querySelectorAll('li')).map((li) => li.textContent ?? '');
    expect(items).toHaveLength(4);
    expect(items[0]).toContain('rule.1');
    expect(items[1]).toContain('rule.2');
    expect(items[2]).toContain('info.1');
    expect(items[3]).toContain('info.2');
    expect(JSON.stringify(result.evidence)).toBe(snapshot);
  });

  it('sin evidencias con marca conserva el orden inicial del core', () => {
    const plain = [
      { metric: 'info.1', observedValue: 'a', thresholdValue: 'informativo', interpretation: 'i' },
      { metric: 'info.2', observedValue: 'b', thresholdValue: 'informativo', interpretation: 'i' },
      { metric: 'info.3', observedValue: 'c', thresholdValue: 'informativo', interpretation: 'i' },
      { metric: 'info.4', observedValue: 'd', thresholdValue: 'informativo', interpretation: 'i' },
      { metric: 'info.5', observedValue: 'e', thresholdValue: 'informativo', interpretation: 'i' },
    ];
    render(<CoreDiagnosisCard coreId="INDICADORES" result={dto('INDICADORES', 'UNAVAILABLE', 0, { evidence: plain })} />);
    const items = Array.from(screen.getByLabelText('Métricas clave').querySelectorAll('li')).map((li) => li.textContent ?? '');
    expect(items).toHaveLength(4);
    expect(items.map((text, idx) => text.includes(`info.${idx + 1}`))).toEqual([true, true, true, true]);
  });
});
