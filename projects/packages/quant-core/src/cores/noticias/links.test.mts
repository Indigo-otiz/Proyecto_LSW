import { CoreResultDTOSchema, type CoreResultDTO } from '@sixseven/contracts';
import { describe, expect, it } from 'vitest';
import { evaluateNoticias, MAX_LINKED_NEWS, NEWS_LINK_METRIC_PREFIX } from './evaluator.js';
import { article, AS_OF, baseContext, deepFreeze, EVALUATED_AT, hoursBefore, OBSERVED_AT } from './fixtures.mjs';

function metric(dto: CoreResultDTO, name: string) {
  return dto.evidence.find(e => e.metric === name);
}

function links(dto: CoreResultDTO) {
  return dto.evidence.filter(e => e.metric.startsWith(NEWS_LINK_METRIC_PREFIX));
}

/** Snapshot con ausencia certificada: deja el veredicto en manos del sentimiento, no del veto por earnings. */
const CLEAR_EARNINGS = { status: 'NONE_SCHEDULED', dates: [], source: 'FINNHUB', coverageEnd: '2027-03-31', observedAt: OBSERVED_AT };

describe('[NWS-12] enlaces y fechas de publicación de las noticias usadas', () => {
  it('NWS-12-A lista la URL literal y la fecha de publicación de cada noticia', () => {
    const url = 'https://news.test/apple/beats?utm_source=feed&id=7';
    const dto = evaluateNoticias(baseContext({
      earnings: CLEAR_EARNINGS,
      articles: [article({ headline: 'Apple beats estimates', url, ageHours: 2 })],
    }));
    const [entry] = links(dto);
    expect(entry?.metric).toBe('news.link.1');
    // La URL viaja sin reescribir: ni canonicalización ni limpieza de parámetros de campaña.
    expect(entry?.observedValue).toBe(url);
    expect(entry?.thresholdValue).toBe(hoursBefore(AS_OF, 2));
    expect(entry?.interpretation).toContain('Apple beats estimates');
    expect(entry?.interpretation).toContain('fuente ALPACA');
    expect(entry?.interpretation).toContain(`publicado ${hoursBefore(AS_OF, 2)}`);
  });

  it('NWS-12-B respeta el tope y declara cuántas noticias quedaron sin listar', () => {
    const many = Array.from({ length: 12 }, (_, i) => article({
      headline: 'Apple beats estimates',
      url: `https://news.test/apple/${i}`,
      ageHours: i,
    }));
    const dto = evaluateNoticias(baseContext({ earnings: CLEAR_EARNINGS, articles: many }));
    const listed = links(dto);
    expect(listed).toHaveLength(MAX_LINKED_NEWS);
    // Mayor impacto = menor edad: se listan las diez más recientes, de la 0 a la 9.
    expect(listed.map(e => e.observedValue)).toEqual(
      Array.from({ length: MAX_LINKED_NEWS }, (_, i) => `https://news.test/apple/${i}`),
    );
    expect(metric(dto, 'news.listed')?.observedValue).toBe(MAX_LINKED_NEWS);
    // El total de únicas viaja como umbral: el consumidor obtiene las no listadas sin leer texto libre.
    expect(metric(dto, 'news.listed')?.thresholdValue).toBe(12);
    expect(metric(dto, 'news.listed')?.interpretation).toContain(`tope de ${MAX_LINKED_NEWS}`);
    expect(metric(dto, 'news.listed')?.interpretation).toContain('2 sin listar');
  });

  it('NWS-12-C declara la ausencia de enlace sin fabricar ninguno', () => {
    const dto = evaluateNoticias(baseContext({
      earnings: CLEAR_EARNINGS,
      articles: [article({ id: 'sin-url', headline: 'Apple beats estimates', source: 'FINNHUB', ageHours: 1 })],
    }));
    const [entry] = links(dto);
    expect(entry?.observedValue).toBe('NO_DISPONIBLE');
    expect(entry?.thresholdValue).toBe(hoursBefore(AS_OF, 1));
    expect(entry?.interpretation).toContain('la fuente no publicó enlace');
    expect(entry?.interpretation).toContain('fuente FINNHUB');
    // Ninguna URL derivada del titular, del identificador o del nombre de la fuente.
    expect(`${entry?.observedValue} ${entry?.interpretation}`).not.toMatch(/https?:\/\//);
    expect(metric(dto, 'news.listed')?.interpretation).toContain('1 listada(s) sin enlace publicado');
  });

  it('NWS-12-D lista el artículo conservado por la deduplicación, no la copia fusionada', () => {
    const dto = evaluateNoticias(baseContext({
      earnings: CLEAR_EARNINGS,
      articles: [
        article({ id: 'tarde', source: 'ALPACA', headline: 'Apple beats estimates', url: 'https://news.test/apple/beats?utm_source=alpaca', ageHours: 1 }),
        article({ id: 'temprano', source: 'FINNHUB', headline: 'Apple beats estimates', url: 'https://news.test/apple/beats?utm_source=finnhub', ageHours: 3 }),
      ],
    }));
    const listed = links(dto);
    expect(listed).toHaveLength(1);
    // Conservado: la publicación más temprana, con su URL literal, no la de la copia descartada.
    expect(listed[0]?.observedValue).toBe('https://news.test/apple/beats?utm_source=finnhub');
    expect(listed[0]?.thresholdValue).toBe(hoursBefore(AS_OF, 3));
    expect(metric(dto, 'articles.duplicatesMerged')?.observedValue).toBe(1);
    expect(metric(dto, 'news.listed')?.observedValue).toBe(1);
  });

  it('NWS-12-E ordena de forma determinista ante impactos empatados y conserva headline.1..3', () => {
    // Mismo titular (mismo puntaje) y misma edad (mismo peso) ⇒ impactos idénticos; el desempate es explícito.
    const tie = [
      article({ id: 'c', headline: 'Apple beats estimates', url: 'https://news.test/c', ageHours: 1 }),
      article({ id: 'a', headline: 'Apple beats estimates', url: 'https://news.test/a', ageHours: 1 }),
      article({ id: 'b', headline: 'Apple beats estimates', url: 'https://news.test/b', ageHours: 1 }),
      article({ id: 'd', headline: 'Apple beats estimates', url: 'https://news.test/d', ageHours: 0 }),
    ];
    const first = evaluateNoticias(baseContext({ earnings: CLEAR_EARNINGS, articles: tie }));
    const second = evaluateNoticias(baseContext({ earnings: CLEAR_EARNINGS, articles: [...tie].reverse() }));
    // Publicación más reciente primero; a igual fecha, identificador ascendente.
    expect(links(first).map(e => e.observedValue))
      .toEqual(['https://news.test/d', 'https://news.test/a', 'https://news.test/b', 'https://news.test/c']);
    expect(links(second).map(e => e.observedValue)).toEqual(links(first).map(e => e.observedValue));
    // El ranking de titulares conserva su criterio previo: tres entradas, orden de llegada ante empates.
    const headlines = first.evidence.filter(e => e.metric.startsWith('headline.'));
    expect(headlines.map(e => e.metric)).toEqual(['headline.1', 'headline.2', 'headline.3']);
    expect(headlines[0]?.interpretation).toContain('Apple beats estimates');
  });

  it('NWS-12-F sin noticias elegibles no emite ninguna entrada de enlace', () => {
    const dto = evaluateNoticias(baseContext({ earnings: CLEAR_EARNINGS, articles: [] }));
    expect(links(dto)).toHaveLength(0);
    expect(metric(dto, 'news.listed')?.observedValue).toBe(0);
    expect(metric(dto, 'news.listed')?.thresholdValue).toBe(0);
    expect(metric(dto, 'news.listed')?.interpretation).toContain('0 noticia(s) única(s) elegible(s)');
    expect(dto.status).toBe('PASS');
  });

  it('NWS-12-G lista los enlaces también cuando el resultado no vota, sin alterarlo', () => {
    const articles = [article({ headline: 'Apple beats estimates', url: 'https://news.test/u', ageHours: 1 })];
    // UNAVAILABLE por calendario no certificable.
    const unavailable = evaluateNoticias(baseContext({
      earnings: { status: 'UNKNOWN', dates: [], source: 'FINNHUB', observedAt: OBSERVED_AT },
      articles,
    }));
    expect(links(unavailable)).toHaveLength(1);
    expect(unavailable).toMatchObject({ status: 'UNAVAILABLE', signal: 'NONE', score: 0, confidence: 0 });
    // DEGRADED por observación de una fuente OK más vieja que el límite de frescura.
    const degraded = evaluateNoticias(baseContext({
      earnings: CLEAR_EARNINGS,
      sources: [{ source: 'ALPACA', status: 'OK', observedAt: hoursBefore(EVALUATED_AT, 2) }],
      articles,
    }));
    expect(links(degraded)).toHaveLength(1);
    expect(degraded).toMatchObject({ status: 'DEGRADED', signal: 'NONE', score: 0, confidence: 0 });
  });

  it('NWS-11 repite el resultado y no muta la entrada congelada', () => {
    const context = deepFreeze(baseContext({
      earnings: CLEAR_EARNINGS,
      articles: [
        article({ id: 'x', headline: 'Apple beats estimates', url: 'https://news.test/x', ageHours: 1 }),
        article({ id: 'y', headline: 'Fraud probe hits Apple', ageHours: 4 }),
      ],
    }));
    const snapshot = JSON.stringify(context);
    expect(evaluateNoticias(context)).toEqual(evaluateNoticias(context));
    expect(JSON.stringify(context)).toBe(snapshot);
  });
});

describe('[NWS-13] procedencia declarada del calendario de earnings', () => {
  it('NWS-13-A declara proveedor, observación y cobertura, y la ausencia de enlace por evento', () => {
    const dto = evaluateNoticias(baseContext({ earnings: CLEAR_EARNINGS }));
    const entry = metric(dto, 'earnings.provenance');
    expect(entry?.observedValue).toBe('FINNHUB');
    expect(entry?.thresholdValue).toBe(OBSERVED_AT);
    expect(entry?.interpretation).toContain('cobertura declarada hasta 2027-03-31');
    expect(entry?.interpretation).toContain('no publica un enlace por evento');
  });

  it('NWS-13-B conserva la procedencia con el calendario desconocido, sin certificar ausencia', () => {
    const dto = evaluateNoticias(baseContext({
      earnings: { status: 'UNKNOWN', dates: [], source: 'FINNHUB', observedAt: OBSERVED_AT },
    }));
    const entry = metric(dto, 'earnings.provenance');
    expect(entry?.observedValue).toBe('FINNHUB');
    expect(entry?.interpretation).toContain('cobertura declarada hasta NO_DISPONIBLE');
    expect(dto.status).toBe('UNAVAILABLE');
    expect(metric(dto, 'earnings.status')?.observedValue).toBe('UNCERTIFIABLE');
  });

  it('NWS-13-C ninguna evidencia del calendario contiene una URL, en los tres estados', () => {
    const snapshots = [
      CLEAR_EARNINGS,
      { status: 'SCHEDULED', dates: [{ date: '2026-11-20', timing: 'AMC' }], source: 'FINNHUB', coverageEnd: '2027-03-31', observedAt: OBSERVED_AT },
      { status: 'UNKNOWN', dates: [], source: 'FINNHUB', observedAt: OBSERVED_AT },
    ];
    for (const earnings of snapshots) {
      const dto = evaluateNoticias(baseContext({ earnings }));
      const calendar = dto.evidence.filter(e => e.metric.startsWith('earnings.'));
      expect(calendar.length).toBeGreaterThan(0);
      for (const entry of calendar) {
        expect(`${entry.observedValue} ${entry.thresholdValue} ${entry.interpretation}`).not.toMatch(/https?:\/\//);
      }
    }
  });
});

describe('[NWS-10] el contenido nuevo cabe en el contrato vigente', () => {
  it('NWS-10-B conserva los 16 campos y transporta los enlaces dentro de evidence', () => {
    const dto = evaluateNoticias(baseContext({
      earnings: CLEAR_EARNINGS,
      articles: [article({ headline: 'Apple beats estimates', url: 'https://news.test/z', ageHours: 1 })],
    }));
    expect(Object.keys(dto)).toHaveLength(16);
    expect(() => CoreResultDTOSchema.parse(dto)).not.toThrow();
    expect(CoreResultDTOSchema.parse(dto)).toEqual(dto);
    expect(JSON.stringify(dto)).not.toMatch(/NaN|Infinity/);
    // Las entradas nuevas van al final, de modo que las métricas clave de la ficha no cambian de posición.
    expect(dto.evidence.slice(0, 4).map(e => e.metric))
      .toEqual(['sentiment.aggregate', 'articles.unique', 'articles.duplicatesMerged', 'articles.withoutTerms']);
    const tail = dto.evidence.slice(-3).map(e => e.metric);
    expect(tail).toEqual(['news.link.1', 'news.listed', 'earnings.provenance']);
    for (const entry of dto.evidence) expect(Object.keys(entry).filter(k => k !== 'outcome')).toHaveLength(4);
  });
});
