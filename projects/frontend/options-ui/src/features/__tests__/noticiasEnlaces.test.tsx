import React from 'react';
import { describe, it, expect } from 'vitest';
import { render, screen } from '@testing-library/react';
import type { CoreEvidence, CoreResultDTO } from '@sixseven/contracts';
import { CoreDiagnosisCard, NEWS_LINK_METRIC_PREFIX, newsDetailText, newsNotListed, newsReferences, safeNewsUrl } from '../screener/CoreDiagnosisCard';
import { CONTAINED_TEXT_MAX_CHARS } from '../../components/ContainedText';
import { dto } from './helpers';

const PUBLISHED = '2026-11-10T12:00:00.000Z';

function link(index: number, url: string, over: Partial<CoreEvidence> = {}): CoreEvidence {
  return {
    metric: `${NEWS_LINK_METRIC_PREFIX}${index}`,
    observedValue: url,
    thresholdValue: PUBLISHED,
    interpretation: `Apple beats estimates | fuente ALPACA | publicado ${PUBLISHED}`,
    ...over,
  };
}

function listed(count: number, total: number): CoreEvidence {
  return { metric: 'news.listed', observedValue: count, thresholdValue: total, interpretation: `${total} noticia(s) única(s) elegible(s).` };
}

function noticias(evidence: CoreEvidence[]): CoreResultDTO {
  return dto('NOTICIAS', 'PASS', 0.9, { evidence, confidence: 0.3 });
}

describe('[NWS-UI-01] enlaces de noticias en la ficha del core', () => {
  it('muestra cada noticia declarada como enlace con su fecha, fuente y dominio', () => {
    render(<CoreDiagnosisCard coreId="NOTICIAS" result={noticias([link(1, 'https://news.test/apple/beats?id=7'), listed(1, 1)])} />);
    const anchor = screen.getByTestId(`news-link-${NEWS_LINK_METRIC_PREFIX}1`);
    expect(anchor).toHaveProperty('tagName', 'A');
    // El destino es exactamente el declarado por el core: ni normalizado ni recortado.
    expect(anchor.getAttribute('href')).toBe('https://news.test/apple/beats?id=7');
    expect(anchor.textContent).toBe('Apple beats estimates');
    const section = screen.getByTestId('news-NOTICIAS');
    expect(section.textContent).toContain(`publicado ${PUBLISHED}`);
    expect(section.textContent).toContain('ALPACA');
    expect(section.textContent).toContain('news.test');
  });

  it('una noticia sin enlace se muestra como texto, sin destino inventado', () => {
    const entry = link(1, 'NO_DISPONIBLE', {
      observedValue: 'NO_DISPONIBLE',
      interpretation: `Apple beats estimates | fuente FINNHUB | publicado ${PUBLISHED} | la fuente no publicó enlace`,
    });
    const { container } = render(<CoreDiagnosisCard coreId="NOTICIAS" result={noticias([entry, listed(1, 1)])} />);
    expect(screen.getByTestId(`news-text-${NEWS_LINK_METRIC_PREFIX}1`).textContent).toBe('Apple beats estimates');
    expect(container.querySelectorAll('a')).toHaveLength(0);
    expect(screen.getByTestId('news-NOTICIAS').textContent).toContain('la fuente no publicó enlace');
  });

  it('un core que no declara noticias no muestra la sección', () => {
    render(<CoreDiagnosisCard coreId="TECNICO" result={dto('TECNICO', 'PASS', 0.5, {
      evidence: [{ metric: 'rsi', observedValue: 44, thresholdValue: 30, interpretation: 'RSI' }],
    })} />);
    expect(screen.queryByTestId('news-TECNICO')).toBeNull();
    // El resto de la ficha se conserva.
    expect(screen.getByTestId('signal-TECNICO').textContent).toBe('SELL');
  });

  it('declara cuántas noticias únicas quedaron sin listar', () => {
    render(<CoreDiagnosisCard coreId="NOTICIAS" result={noticias([
      link(1, 'https://news.test/a'), link(2, 'https://news.test/b'), listed(2, 5),
    ])} />);
    expect(screen.getByTestId('news-not-listed-NOTICIAS').textContent).toContain('3 noticia(s)');
    expect(screen.getByTestId('news-NOTICIAS').textContent).toContain('Noticias y fuentes (2 de 5)');
  });

  it('sin entrada de resumen no inventa un recuento de omitidas', () => {
    render(<CoreDiagnosisCard coreId="NOTICIAS" result={noticias([link(1, 'https://news.test/a')])} />);
    expect(screen.queryByTestId('news-not-listed-NOTICIAS')).toBeNull();
    expect(screen.getByTestId('news-NOTICIAS').textContent).toContain('Noticias y fuentes (1)');
  });
});

describe('[NWS-UI-02] apertura segura de enlaces externos', () => {
  it.each(['javascript:alert(1)', 'data:text/html,<script>x()</script>', 'file:///c:/secret', '/ruta/relativa', 'no es una url'])(
    'degrada a texto un valor con esquema no permitido: %s',
    (value) => {
      const { container } = render(<CoreDiagnosisCard coreId="NOTICIAS" result={noticias([link(1, value), listed(1, 1)])} />);
      expect(container.querySelectorAll('a')).toHaveLength(0);
      expect(screen.getByTestId(`news-text-${NEWS_LINK_METRIC_PREFIX}1`)).toBeTruthy();
      expect(safeNewsUrl(value)).toBeNull();
    },
  );

  it('el enlace válido se abre en pestaña nueva sin ventana de origen ni referente', () => {
    render(<CoreDiagnosisCard coreId="NOTICIAS" result={noticias([link(1, 'http://news.test/a'), listed(1, 1)])} />);
    const anchor = screen.getByTestId(`news-link-${NEWS_LINK_METRIC_PREFIX}1`);
    expect(anchor.getAttribute('target')).toBe('_blank');
    const rel = anchor.getAttribute('rel') ?? '';
    expect(rel).toContain('noopener');
    expect(rel).toContain('noreferrer');
    expect(rel).toContain('nofollow');
  });

  it('safeNewsUrl acepta http y https y rechaza cualquier otro valor', () => {
    expect(safeNewsUrl('https://news.test/a')).toBe('https://news.test/a');
    expect(safeNewsUrl('http://news.test/a')).toBe('http://news.test/a');
    expect(safeNewsUrl(42)).toBeNull();
    expect(safeNewsUrl(undefined)).toBeNull();
  });
});

describe('[NWS-UI-03] los enlaces no alteran el diagnóstico ni su contención', () => {
  it('una URL larga sin espacios se ajusta al contenedor y sigue consultable completa', () => {
    const long = `https://news.test/${'a'.repeat(1200)}`;
    const { container } = render(<CoreDiagnosisCard coreId="NOTICIAS" result={noticias([link(1, long), listed(1, 1)])} />);
    const item = screen.getByTestId(`news-link-${NEWS_LINK_METRIC_PREFIX}1`).closest('li')!;
    // JSDOM no mide layout: se comprueba la política de ajuste declarada en la clase.
    expect(item.className).toContain('break-words');
    expect(item.className).toContain('[overflow-wrap:anywhere]');
    expect(item.className).toContain('min-w-0');
    expect(screen.getByTestId(`news-link-${NEWS_LINK_METRIC_PREFIX}1`).getAttribute('href')).toBe(long);
    // Contención de diagnósticos: altura acotada con scroll interno y texto íntegro, sin truncar datos.
    const full = container.querySelector('[data-testid="contained-text-full"]')!;
    expect(full.textContent).toContain(long);
    expect(full.className).toContain('max-h-48');
    expect(full.className).toContain('overflow-auto');
  });

  it('un titular más largo que la etiqueta se recorta solo en el enlace, nunca en el detalle', () => {
    const headline = 'T'.repeat(400);
    const entry = link(1, 'https://news.test/a', { interpretation: `${headline} | fuente ALPACA | publicado ${PUBLISHED}` });
    const { container } = render(<CoreDiagnosisCard coreId="NOTICIAS" result={noticias([entry, listed(1, 1)])} />);
    const anchor = screen.getByTestId(`news-link-${NEWS_LINK_METRIC_PREFIX}1`);
    expect(anchor.textContent!.length).toBeLessThan(headline.length);
    expect(anchor.textContent!.endsWith('…')).toBe(true);
    expect(container.querySelector('[data-testid="contained-text-full"]')!.textContent).toContain(headline);
  });

  it('el estado, la señal, el score y la confianza son idénticos con y sin noticias declaradas', () => {
    const evidence = [{ metric: 'sentiment.aggregate', observedValue: 0.42, thresholdValue: -0.2, interpretation: 'S' }];
    const sinEnlaces = render(<CoreDiagnosisCard coreId="NOTICIAS" result={noticias(evidence)} />);
    const base = {
      signal: sinEnlaces.getByTestId('signal-NOTICIAS').textContent,
      score: sinEnlaces.getByTestId('score-NOTICIAS').textContent,
    };
    sinEnlaces.unmount();
    const conEnlaces = render(<CoreDiagnosisCard coreId="NOTICIAS" result={noticias([...evidence, link(1, 'https://news.test/a'), listed(1, 1)])} />);
    expect(conEnlaces.getByTestId('signal-NOTICIAS').textContent).toBe(base.signal);
    expect(conEnlaces.getByTestId('score-NOTICIAS').textContent).toBe(base.score);
    // La métrica clave sigue siendo la primera entrada de evidencia, no un enlace.
    expect(conEnlaces.container.textContent).toContain('sentiment.aggregate');
  });
});

describe('lectura de la evidencia declarada', () => {
  it('newsReferences conserva el orden del core y no fabrica entradas', () => {
    const result = noticias([link(1, 'https://news.test/a'), link(2, 'https://news.test/b'), listed(2, 2)]);
    expect(newsReferences(result).map((r) => r.url)).toEqual(['https://news.test/a', 'https://news.test/b']);
    expect(newsReferences(dto('NOTICIAS', 'PASS', 0.5))).toEqual([]);
  });

  it('una interpretación sin la forma declarada degrada a etiqueta completa, sin perder texto', () => {
    const entry = link(1, 'https://news.test/a', { interpretation: 'texto sin segmentos declarados' });
    render(<CoreDiagnosisCard coreId="NOTICIAS" result={noticias([entry, listed(1, 1)])} />);
    expect(screen.getByTestId(`news-link-${NEWS_LINK_METRIC_PREFIX}1`).textContent).toBe('texto sin segmentos declarados');
  });

  it('newsDetailText reúne el texto declarado y el enlace, y declara su ausencia', () => {
    const [conEnlace] = newsReferences(noticias([link(1, 'https://news.test/a')]));
    expect(newsDetailText(conEnlace!)).toContain('enlace https://news.test/a');
    const [sinEnlace] = newsReferences(noticias([link(1, 'NO_DISPONIBLE', {
      observedValue: 'NO_DISPONIBLE',
      interpretation: `Titular | fuente FINNHUB | publicado ${PUBLISHED} | la fuente no publicó enlace`,
    })]));
    expect(newsDetailText(sinEnlace!)).not.toContain('enlace http');
    expect(newsDetailText(sinEnlace!)).toContain('la fuente no publicó enlace');
    expect(newsDetailText(sinEnlace!).length).toBeLessThan(CONTAINED_TEXT_MAX_CHARS);
  });

  it('newsNotListed devuelve 0 sin resumen, con resumen no numérico o sin omisión', () => {
    expect(newsNotListed(noticias([link(1, 'https://news.test/a')]))).toBe(0);
    expect(newsNotListed(noticias([listed(2, 2)]))).toBe(0);
    expect(newsNotListed(noticias([{ metric: 'news.listed', observedValue: 'n/a', thresholdValue: 'n/a', interpretation: '' }]))).toBe(0);
    expect(newsNotListed(noticias([listed(2, 7)]))).toBe(5);
  });
});
