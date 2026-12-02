import { CoreResultDTOSchema, type CoreResultDTO } from '@sixseven/contracts';
import { describe, expect, it } from 'vitest';
import { evaluateNoticias } from './evaluator.js';
import { NoticiasInputError } from './input.js';
import { article, AS_OF, baseContext, deepFreeze, EVALUATED_AT, hoursBefore, OBSERVED_AT } from './fixtures.mjs';

function metric(dto: CoreResultDTO, name: string) {
  return dto.evidence.find(e => e.metric === name);
}

const POSITIVE = [
  article({ headline: 'Apple beats estimates', ageHours: 0 }),
  article({ headline: 'Analyst upgrade lifts Apple', source: 'FINNHUB', ageHours: 24 }),
  article({ headline: 'Apple schedules developer event', ageHours: 48 }),
];

describe('NWS-10 DTO compatible con C00', () => {
  it('PASS completo con 16 campos validados y procedencia', () => {
    const dto = evaluateNoticias(baseContext({ articles: POSITIVE }));
    expect(Object.keys(dto)).toHaveLength(16);
    expect(CoreResultDTOSchema.parse(dto)).toEqual(dto);
    // Pesos 1, 0.5, 0.25; puntajes +1, +1, 0 → S = 1.5/1.75 = 6/7.
    expect(dto).toMatchObject({
      coreId: 'NOTICIAS', version: 'noticias/1', symbol: 'AAPL', strategy: 'CASH_SECURED_PUT', timeframe: '1Day',
      asOf: AS_OF, evaluatedAt: EVALUATED_AT, source: 'ALPACA+FINNHUB+earnings:FINNHUB+LocalEngine', status: 'PASS', signal: 'SELL',
    });
    expect(dto.score).toBeCloseTo((6 / 7 + 1) / 2, 12);
    expect(dto.confidence).toBeCloseTo(0.3, 12);
    // max(edad del corte asOf 300 s, observación más antigua 240 s).
    expect(dto.freshnessSeconds).toBe(300);
    expect(metric(dto, 'sentiment.aggregate')?.observedValue).toBe(0.857143);
    expect(metric(dto, 'articles.bySource')?.observedValue).toBe('ALPACA=2; FINNHUB=1');
    expect(metric(dto, 'articles.withoutTerms')?.observedValue).toBe(1);
    expect(metric(dto, 'headline.1')?.interpretation).toBe('Apple beats estimates | términos: estimates+beat +');
    expect(dto.explanation).toContain('no es probabilidad');
  });

  it('NWS-10-A todas las reglas producen DTO estricto sin NaN', () => {
    const contexts = [
      baseContext({ earnings: { status: 'UNKNOWN', dates: [], source: 'FINNHUB', observedAt: OBSERVED_AT } }),
      baseContext({ earnings: { status: 'SCHEDULED', dates: [{ date: '2026-11-20', timing: 'AMC' }], source: 'FINNHUB', coverageEnd: '2027-03-31', observedAt: OBSERVED_AT }, articles: POSITIVE }),
      baseContext({ sources: [{ source: 'ALPACA', status: 'UNAVAILABLE', observedAt: OBSERVED_AT, errorCode: 'TIMEOUT' }] }),
      baseContext({ sources: [{ source: 'ALPACA', status: 'OK', observedAt: hoursBefore(EVALUATED_AT, 2) }] }),
      baseContext({ articles: POSITIVE }),
      baseContext({ articles: [article({ headline: 'Fraud probe hits Apple' })] }),
    ];
    const rules = contexts.map(c => {
      const dto = evaluateNoticias(c);
      expect(() => CoreResultDTOSchema.parse(dto)).not.toThrow();
      expect(JSON.stringify(dto)).not.toMatch(/NaN|Infinity/);
      return metric(dto, 'policy.rule')?.observedValue;
    });
    expect(rules).toEqual(['EARNINGS_UNCERTIFIABLE', 'EARNINGS_IN_WINDOW', 'ALL_SOURCES_UNAVAILABLE', 'STALE_DATA', 'SENTIMENT_PASS', 'SENTIMENT_FAIL']);
  });

  it('[COR-05]-F/H/I publica outcome en sentimiento, earnings y frescura, y lo omite en informativas y avisos de asignación', () => {
    const passDto = evaluateNoticias(baseContext({ articles: POSITIVE }));
    expect(metric(passDto, 'sentiment.aggregate')?.outcome).toBe('PASS');
    expect(metric(passDto, 'earnings.status')?.outcome).toBe('PASS');
    expect(metric(passDto, 'freshness.ageSeconds')?.outcome).toBe('PASS');
    for (const name of ['articles.unique', 'policy.rule', 'news.link.1', 'news.listed', 'earnings.provenance']) {
      const entry = metric(passDto, name);
      expect(entry, name).toBeDefined();
      expect('outcome' in entry!, name).toBe(false);
    }

    const negDto = evaluateNoticias(baseContext({ articles: [article({ headline: 'Fraud probe hits Apple' })] }));
    expect(metric(negDto, 'sentiment.aggregate')?.outcome).toBe('FAIL');
    const cspRisk = metric(negDto, 'csp.assignmentRisk');
    expect(cspRisk).toBeDefined();
    expect('outcome' in cspRisk!).toBe(false);

    const inWindow = evaluateNoticias(baseContext({
      earnings: { status: 'SCHEDULED', dates: [{ date: '2026-11-20', timing: 'AMC' }], source: 'FINNHUB', coverageEnd: '2027-03-31', observedAt: OBSERVED_AT },
    }));
    expect(metric(inWindow, 'earnings.status')?.outcome).toBe('FAIL');
    const unknownEarn = evaluateNoticias(baseContext({
      earnings: { status: 'UNKNOWN', dates: [], source: 'FINNHUB', observedAt: OBSERVED_AT },
    }));
    expect(metric(unknownEarn, 'earnings.status')?.outcome).toBe('UNAVAILABLE');

    const allDown = evaluateNoticias(baseContext({
      sources: [{ source: 'ALPACA', status: 'UNAVAILABLE', observedAt: OBSERVED_AT, errorCode: 'TIMEOUT' }],
    }));
    expect(metric(allDown, 'sentiment.aggregate')?.outcome).toBe('UNAVAILABLE');

    const staleDto = evaluateNoticias(baseContext({
      sources: [{ source: 'ALPACA', status: 'OK', observedAt: hoursBefore(EVALUATED_AT, 2) }],
    }));
    expect(metric(staleDto, 'freshness.ageSeconds')?.outcome).toBe('FAIL');
  });
});

describe('NWS-07 recorridos de estado', () => {
  it('NWS-07-A earnings en ventana veta un sentimiento positivo con advertencia', () => {
    const dto = evaluateNoticias(baseContext({
      articles: POSITIVE,
      earnings: { status: 'SCHEDULED', dates: [{ date: '2026-12-18', timing: 'AMC' }], source: 'FINNHUB', coverageEnd: '2027-03-31', observedAt: OBSERVED_AT },
    }));
    expect(dto).toMatchObject({ status: 'FAIL', signal: 'HOLD', score: 0 });
    expect(dto.explanation).toContain('Advertencia');
    expect(metric(dto, 'earnings.status')?.observedValue).toBe('IN_WINDOW');
  });
  it('NWS-07-C sin noticias: PASS neutral con confidence 0 y limitación', () => {
    const dto = evaluateNoticias(baseContext());
    expect(dto).toMatchObject({ status: 'PASS', signal: 'SELL', score: 0.5, confidence: 0 });
    expect(dto.limitations).toContain('Sin noticias elegibles en la ventana; confidence 0.');
  });
  it('earnings cercanos pero posteriores al vencimiento: PASS con advertencia visible', () => {
    const dto = evaluateNoticias(baseContext({
      expirationDate: '2026-11-13',
      earnings: { status: 'SCHEDULED', dates: [{ date: '2026-11-16', timing: 'BMO' }], source: 'FINNHUB', coverageEnd: '2027-03-31', observedAt: OBSERVED_AT },
    }));
    expect(dto.status).toBe('PASS');
    expect(metric(dto, 'earnings.daysToNext')).toMatchObject({ observedValue: 14, interpretation: 'Reporte cercano: advertencia.' });
    expect(dto.limitations.some(l => l.startsWith('Advertencia: earnings el 2026-11-16, a 14 días'))).toBe(true);
  });
  it('calendario desconocido → UNAVAILABLE aunque haya noticias', () => {
    const dto = evaluateNoticias(baseContext({ articles: POSITIVE, earnings: { status: 'UNKNOWN', dates: [], source: 'FINNHUB', observedAt: OBSERVED_AT } }));
    expect(dto).toMatchObject({ status: 'UNAVAILABLE', signal: 'NONE', score: 0, confidence: 0 });
  });
  it('datos vencidos → DEGRADED', () => {
    const dto = evaluateNoticias(baseContext({
      articles: POSITIVE,
      sources: [{ source: 'ALPACA', status: 'OK', observedAt: hoursBefore(EVALUATED_AT, 2) }, { source: 'FINNHUB', status: 'OK', observedAt: OBSERVED_AT }],
    }));
    expect(dto).toMatchObject({ status: 'DEGRADED', signal: 'NONE', score: 0, confidence: 0, freshnessSeconds: 7200 });
  });
});

describe('NWS-08 sin fallback silencioso', () => {
  it('NWS-08-A fuente secundaria caída: se evalúa, se declara y baja confidence', () => {
    const dto = evaluateNoticias(baseContext({
      sources: [
        { source: 'ALPACA', status: 'OK', observedAt: OBSERVED_AT },
        { source: 'FINNHUB', status: 'UNAVAILABLE', observedAt: OBSERVED_AT, errorCode: 'RATE_LIMIT' },
      ],
      articles: POSITIVE.filter(a => a.source === 'ALPACA'),
    }));
    expect(dto.status).toBe('PASS');
    expect(dto.source).toBe('ALPACA+earnings:FINNHUB+LocalEngine');
    expect(dto.confidence).toBeCloseTo(0.1, 12);
    expect(dto.limitations.some(l => l.includes('FINNHUB') && l.includes('RATE_LIMIT'))).toBe(true);
    expect(metric(dto, 'sources.unavailable')?.observedValue).toBe('FINNHUB(RATE_LIMIT)');
  });
  it('todas caídas: UNAVAILABLE con sentimiento NO_DISPONIBLE, nunca neutral', () => {
    const dto = evaluateNoticias(baseContext({ sources: [{ source: 'ALPACA', status: 'UNAVAILABLE', observedAt: OBSERVED_AT, errorCode: 'TIMEOUT' }] }));
    expect(dto).toMatchObject({ status: 'UNAVAILABLE', source: 'earnings:FINNHUB+LocalEngine', score: 0 });
    expect(metric(dto, 'sentiment.aggregate')?.observedValue).toBe('NO_DISPONIBLE');
  });
});

describe('correcciones de la revisión independiente', () => {
  it('W1/NWS-07-B de punta a punta: S = −0.20 exacto a 30 h da PASS con score 0.40', () => {
    const dto = evaluateNoticias(baseContext({ articles: [article({ headline: 'Apple beats', summary: 'lawsuit probe recall', ageHours: 30 })] }));
    expect(dto).toMatchObject({ status: 'PASS', signal: 'SELL' });
    expect(dto.score).toBe(0.4);
    expect(metric(dto, 'sentiment.aggregate')?.observedValue).toBe(-0.2);
  });
  it('W3: el errorCode saneado llega a limitations sin texto libre', () => {
    const dto = evaluateNoticias(baseContext({
      sources: [{ source: 'ALPACA', status: 'OK', observedAt: OBSERVED_AT }, { source: 'FINNHUB', status: 'UNAVAILABLE', observedAt: OBSERVED_AT, errorCode: 'HTTP_429' }],
    }));
    expect(dto.limitations).toContain('Fuente FINNHUB no disponible (HTTP_429); no se sustituyó con datos simulados.');
  });
  it('S2: una fuente caída con observación vieja no degrada a las fuentes OK', () => {
    const dto = evaluateNoticias(baseContext({
      sources: [
        { source: 'ALPACA', status: 'OK', observedAt: OBSERVED_AT },
        { source: 'FINNHUB', status: 'UNAVAILABLE', observedAt: hoursBefore(EVALUATED_AT, 43), errorCode: 'TIMEOUT' },
      ],
      articles: POSITIVE.filter(a => a.source === 'ALPACA'),
    }));
    expect(dto.status).toBe('PASS');
    expect(dto.freshnessSeconds).toBe(300);
  });
  it('S3: snapshot SCHEDULED vencido es UNAVAILABLE pero conserva la fecha conocida como evidencia', () => {
    const dto = evaluateNoticias(baseContext({
      earnings: { status: 'SCHEDULED', dates: [{ date: '2026-11-20', timing: 'AMC' }], source: 'FINNHUB', coverageEnd: '2027-03-31', observedAt: hoursBefore(EVALUATED_AT, 2) },
    }));
    expect(dto).toMatchObject({ status: 'UNAVAILABLE', signal: 'NONE', score: 0, confidence: 0 });
    expect(metric(dto, 'earnings.nextDate')?.observedValue).toBe('2026-11-20');
    expect(dto.limitations).toContain('Snapshot de earnings vencido. Próxima fecha conocida (no certificada): 2026-11-20, dentro de la vida del contrato.');
  });
  it('N3: snapshot vencido con fecha a 8 días conserva la advertencia de cercanía', () => {
    const dto = evaluateNoticias(baseContext({
      earnings: { status: 'SCHEDULED', dates: [{ date: '2026-11-10', timing: 'BMO' }], source: 'FINNHUB', coverageEnd: '2027-03-31', observedAt: hoursBefore(EVALUATED_AT, 2) },
    }));
    expect(dto.status).toBe('UNAVAILABLE');
    expect(metric(dto, 'earnings.daysToNext')).toMatchObject({ observedValue: 8, interpretation: 'Reporte cercano: advertencia.' });
  });
  it('W3 (revisión 4): la ausencia de earnings solo se certifica si la cobertura llega al vencimiento', () => {
    const earnings = (coverageEnd: string, dates: { date: string; timing: string }[] = []) => ({
      status: dates.length > 0 ? 'SCHEDULED' : 'NONE_SCHEDULED', dates, source: 'FINNHUB', coverageEnd, observedAt: OBSERVED_AT,
    });
    // Cobertura hasta el vencimiento exacto (2026-12-18): certificada.
    expect(evaluateNoticias(baseContext({ earnings: earnings('2026-12-18') })).status).toBe('PASS');
    // Cobertura un día corta: no certificable.
    const short = evaluateNoticias(baseContext({ earnings: earnings('2026-12-17') }));
    expect(short).toMatchObject({ status: 'UNAVAILABLE', signal: 'NONE', score: 0, confidence: 0 });
    expect(metric(short, 'earnings.status')).toMatchObject({
      observedValue: 'UNCERTIFIABLE',
      interpretation: 'El calendario de earnings solo cubre hasta 2026-12-17, antes del vencimiento 2026-12-18; no se certifica la ausencia.',
    });
    // Solo fechas pasadas con cobertura corta (antiguo S5): no certificable; con cobertura suficiente: certificada.
    expect(evaluateNoticias(baseContext({ earnings: earnings('2026-11-30', [{ date: '2026-10-28', timing: 'AMC' }]) })).status).toBe('UNAVAILABLE');
    const pastCovered = evaluateNoticias(baseContext({ earnings: earnings('2027-03-31', [{ date: '2026-10-28', timing: 'AMC' }]) }));
    expect(pastCovered.status).toBe('PASS');
    expect(metric(pastCovered, 'earnings.status')?.interpretation).toBe('Sin earnings programados hasta 2027-03-31.');
    // Una fecha conocida dentro del contrato veta aunque la cobertura sea corta.
    expect(evaluateNoticias(baseContext({ earnings: earnings('2026-11-10', [{ date: '2026-11-05', timing: 'BMO' }]) })).status).toBe('FAIL');
  });
  it('W3 (revisión 4): coverageEnd es obligatorio salvo en UNKNOWN y prohibido en UNKNOWN', () => {
    expect(() => evaluateNoticias(baseContext({ earnings: { status: 'NONE_SCHEDULED', dates: [], source: 'FINNHUB', observedAt: OBSERVED_AT } })))
      .toThrow(NoticiasInputError);
    expect(() => evaluateNoticias(baseContext({ earnings: { status: 'UNKNOWN', dates: [], source: 'FINNHUB', coverageEnd: '2027-03-31', observedAt: OBSERVED_AT } })))
      .toThrow(NoticiasInputError);
  });
  it('W2 (revisión 3): fuente UNAVAILABLE sin código o fuente OK con código se rechazan', () => {
    expect(() => evaluateNoticias(baseContext({ sources: [{ source: 'ALPACA', status: 'OK', observedAt: OBSERVED_AT }, { source: 'FINNHUB', status: 'UNAVAILABLE', observedAt: OBSERVED_AT }] })))
      .toThrow(NoticiasInputError);
    expect(() => evaluateNoticias(baseContext({ sources: [{ source: 'ALPACA', status: 'OK', observedAt: OBSERVED_AT, errorCode: 'TIMEOUT' }] })))
      .toThrow(NoticiasInputError);
  });
  it('S6 (revisión 3): fechas de earnings duplicadas se rechazan', () => {
    expect(() => evaluateNoticias(baseContext({ earnings: { status: 'SCHEDULED', dates: [{ date: '2027-01-28', timing: 'AMC' }, { date: '2027-01-28', timing: 'BMO' }], source: 'FINNHUB', coverageEnd: '2027-03-31', observedAt: OBSERVED_AT } })))
      .toThrow(NoticiasInputError);
  });
  it('S1 de punta a punta: "did not miss but warns" queda neutral (P=2, N=2)', () => {
    const dto = evaluateNoticias(baseContext({ articles: [article({ headline: 'Apple did not miss but warns' })] }));
    expect(metric(dto, 'sentiment.aggregate')?.observedValue).toBe(0);
  });
  it('NWS-09-A de punta a punta: 5 artículos y 1 de 2 fuentes OK → confidence 0.25', () => {
    const dto = evaluateNoticias(baseContext({
      sources: [{ source: 'ALPACA', status: 'OK', observedAt: OBSERVED_AT }, { source: 'FINNHUB', status: 'UNAVAILABLE', observedAt: OBSERVED_AT, errorCode: 'TIMEOUT' }],
      articles: Array.from({ length: 5 }, (_, i) => article({ headline: `Apple update ${i}`, ageHours: i })),
    }));
    expect(dto.confidence).toBe(0.25);
    expect(metric(dto, 'articles.unique')?.observedValue).toBe(5);
  });
});

describe('NWS-09 advertencia CC', () => {
  it('NWS-09-B Covered Call con S > 0.60 agrega evidencia sin cambiar el estado', () => {
    const cc = evaluateNoticias(baseContext({ strategy: 'COVERED_CALL', articles: POSITIVE }));
    expect(cc.status).toBe('PASS');
    expect(metric(cc, 'cc.assignmentRisk')?.observedValue).toBe(0.857143);
    const csp = evaluateNoticias(baseContext({ articles: POSITIVE }));
    expect(metric(csp, 'cc.assignmentRisk')).toBeUndefined();
  });
});

describe('integración unificación + corte', () => {
  it('fusiona duplicados entre fuentes y excluye otros símbolos y artículos viejos', () => {
    const dto = evaluateNoticias(baseContext({
      articles: [
        article({ headline: 'Apple beats estimates', url: 'https://n.example/1', ageHours: 2 }),
        article({ headline: 'Apple beats estimates', url: 'https://n.example/1?utm_source=fh', source: 'FINNHUB', ageHours: 1 }),
        article({ headline: 'Microsoft misses', symbols: ['MSFT'] }),
        article({ headline: 'Old lawsuit news', ageHours: 73 }),
      ],
    }));
    expect(metric(dto, 'articles.unique')?.observedValue).toBe(1);
    expect(metric(dto, 'articles.duplicatesMerged')).toMatchObject({ observedValue: 1, thresholdValue: 'FINNHUB' });
    expect(dto.score).toBe(1);
  });
  it('titulares largos se recortan a 160 caracteres en evidencia', () => {
    const long = `Apple beats estimates ${'x'.repeat(300)}`;
    const dto = evaluateNoticias(baseContext({ articles: [article({ headline: long })] }));
    const shown = metric(dto, 'headline.1')?.interpretation ?? '';
    expect(shown.split(' | términos: ')[0]).toHaveLength(160);
    expect(shown.endsWith(' | términos: estimates+beat +')).toBe(true);
  });
});

describe('NWS-02 y NWS-11 invariantes', () => {
  it('NWS-02-A un sufijo de artículos futuros no cambia el resultado', () => {
    const base = baseContext({ articles: POSITIVE });
    const withFuture = baseContext({
      articles: [...POSITIVE, ...Array.from({ length: 50 }, (_, i) => article({ headline: `Fraud lawsuit ${i}`, publishedAt: new Date(Date.parse(AS_OF) + (i + 1) * 60_000).toISOString() }))],
    });
    expect(evaluateNoticias(withFuture)).toEqual(evaluateNoticias(base));
  });
  it('NWS-11-A repetición determinista sobre entrada congelada', () => {
    const context = deepFreeze(baseContext({ articles: POSITIVE }));
    const snapshot = JSON.stringify(context);
    const first = evaluateNoticias(context);
    evaluateNoticias(baseContext({ articles: [article({ headline: 'Unrelated plunge' })] }));
    expect(evaluateNoticias(context)).toEqual(first);
    expect(JSON.stringify(context)).toBe(snapshot);
  });
  it('el orden de entrada de los artículos no altera el resultado', () => {
    expect(evaluateNoticias(baseContext({ articles: [...POSITIVE].reverse() }))).toEqual(evaluateNoticias(baseContext({ articles: POSITIVE })));
  });
  it('entrada inválida lanza error tipado y no produce DTO', () => {
    expect(() => evaluateNoticias(baseContext({ asOf: 'ayer' }))).toThrow(NoticiasInputError);
    expect(() => evaluateNoticias(null)).toThrow(NoticiasInputError);
  });
});

describe('revisión completa: correcciones W1, W3, S1–S3 y cobertura', () => {
  it('W1: CSP con sentimiento negativo agrega csp.assignmentRisk; CC y CSP positivo no', () => {
    const negative = [article({ headline: 'Apple fraud probe lawsuit' })];
    const csp = evaluateNoticias(baseContext({ articles: negative }));
    expect(csp.status).toBe('FAIL');
    expect(metric(csp, 'csp.assignmentRisk')).toMatchObject({ observedValue: -1, thresholdValue: 0 });
    // Levemente negativo pero sobre el umbral: PASS con advertencia CSP.
    const mild = evaluateNoticias(baseContext({ articles: [article({ headline: 'Apple beats', summary: 'lawsuit probe recall' })] }));
    expect(mild.status).toBe('PASS');
    expect(metric(mild, 'csp.assignmentRisk')?.observedValue).toBe(-0.2);
    expect(metric(evaluateNoticias(baseContext({ strategy: 'COVERED_CALL', articles: negative })), 'csp.assignmentRisk')).toBeUndefined();
    expect(metric(evaluateNoticias(baseContext({ articles: POSITIVE })), 'csp.assignmentRisk')).toBeUndefined();
  });
  it('W3: un corte asOf más viejo que el límite degrada aunque las fuentes sean frescas', () => {
    const old = evaluateNoticias(baseContext({ asOf: '2026-10-30T20:00:00.000Z', articles: [article({ headline: 'Apple beats', publishedAt: '2026-10-30T19:00:00.000Z' })] }));
    expect(old).toMatchObject({ status: 'DEGRADED', signal: 'NONE', score: 0, confidence: 0 });
    expect(old.freshnessSeconds).toBe(259_500);
    expect(metric(old, 'policy.rule')?.observedValue).toBe('STALE_DATA');
    // Frontera: edad del corte igual al límite → aceptado.
    const edge = evaluateNoticias(baseContext({ asOf: '2026-11-02T19:05:00.000Z' }));
    expect(edge).toMatchObject({ status: 'PASS', freshnessSeconds: 3600 });
    const over = evaluateNoticias(baseContext({ asOf: '2026-11-02T19:04:59.999Z' }));
    expect(over.status).toBe('DEGRADED');
  });
  it('S1: el proveedor de earnings debe ser un identificador cerrado y aparece en source', () => {
    expect(() => evaluateNoticias(baseContext({ earnings: { status: 'NONE_SCHEDULED', dates: [], source: 'token=sk_live_SECRET', observedAt: OBSERVED_AT } })))
      .toThrow(NoticiasInputError);
    const dto = evaluateNoticias(baseContext({ earnings: { status: 'NONE_SCHEDULED', dates: [], source: 'NASDAQ', coverageEnd: '2027-03-31', observedAt: OBSERVED_AT } }));
    expect(dto.source).toBe('ALPACA+FINNHUB+earnings:NASDAQ+LocalEngine');
  });
  it('S2: snapshot vencido con fecha fuera de la ventana no dice "dentro de la vida del contrato"', () => {
    const dto = evaluateNoticias(baseContext({
      earnings: { status: 'SCHEDULED', dates: [{ date: '2027-01-28', timing: 'AMC' }], source: 'FINNHUB', coverageEnd: '2027-03-31', observedAt: hoursBefore(EVALUATED_AT, 2) },
    }));
    expect(dto.limitations).toContain('Snapshot de earnings vencido. Próxima fecha conocida (no certificada): 2027-01-28.');
  });
  it('S3: una noticia vieja republicada por otra fuente no cuenta como reciente', () => {
    const dto = evaluateNoticias(baseContext({
      articles: [
        article({ headline: 'Apple fraud probe', url: 'https://n.example/old', ageHours: 80 }),
        article({ headline: 'Apple fraud probe', url: 'https://n.example/old?utm_source=fh', source: 'FINNHUB', ageHours: 1 }),
      ],
    }));
    expect(metric(dto, 'articles.unique')?.observedValue).toBe(0);
    expect(dto).toMatchObject({ status: 'PASS', score: 0.5 });
  });
  it('NWS-06-B en el DTO: reporte el día siguiente al vencimiento queda como próxima fecha', () => {
    const dto = evaluateNoticias(baseContext({
      earnings: { status: 'SCHEDULED', dates: [{ date: '2026-12-19', timing: 'BMO' }], source: 'FINNHUB', coverageEnd: '2027-03-31', observedAt: OBSERVED_AT },
    }));
    expect(dto.status).toBe('PASS');
    expect(metric(dto, 'earnings.status')?.observedValue).toBe('CLEAR');
    expect(metric(dto, 'earnings.nextDate')).toMatchObject({ observedValue: '2026-12-19', thresholdValue: 'BMO' });
    expect(metric(dto, 'earnings.daysToNext')?.observedValue).toBe(47);
  });
  it('NWS-10-A también para Covered Call en todas las reglas', () => {
    const contexts = [
      baseContext({ strategy: 'COVERED_CALL', earnings: { status: 'UNKNOWN', dates: [], source: 'FINNHUB', observedAt: OBSERVED_AT } }),
      baseContext({ strategy: 'COVERED_CALL', earnings: { status: 'SCHEDULED', dates: [{ date: '2026-11-20', timing: 'AMC' }], source: 'FINNHUB', coverageEnd: '2027-03-31', observedAt: OBSERVED_AT } }),
      baseContext({ strategy: 'COVERED_CALL', sources: [{ source: 'ALPACA', status: 'UNAVAILABLE', observedAt: OBSERVED_AT, errorCode: 'TIMEOUT' }] }),
      baseContext({ strategy: 'COVERED_CALL', sources: [{ source: 'ALPACA', status: 'OK', observedAt: hoursBefore(EVALUATED_AT, 2) }] }),
      baseContext({ strategy: 'COVERED_CALL', articles: POSITIVE }),
      baseContext({ strategy: 'COVERED_CALL', articles: [article({ headline: 'Fraud probe hits Apple' })] }),
    ];
    const rules = contexts.map(c => {
      const dto = evaluateNoticias(c);
      expect(CoreResultDTOSchema.parse(dto).strategy).toBe('COVERED_CALL');
      expect(JSON.stringify(dto)).not.toMatch(/NaN|Infinity/);
      return metric(dto, 'policy.rule')?.observedValue;
    });
    expect(rules).toEqual(['EARNINGS_UNCERTIFIABLE', 'EARNINGS_IN_WINDOW', 'ALL_SOURCES_UNAVAILABLE', 'STALE_DATA', 'SENTIMENT_PASS', 'SENTIMENT_FAIL']);
  });
});