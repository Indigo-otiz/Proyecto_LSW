import { describe, expect, it } from 'vitest';
import { NoticiasInputError, parseCalendarDate, parseNoticiasInput, sourceKindOf, utcDateOf } from './input.js';
import { article, baseContext, deepFreeze, EVALUATED_AT } from './fixtures.mjs';

function expectRejected(context: Record<string, unknown>, path: string): void {
  try {
    parseNoticiasInput(context);
  } catch (error) {
    expect(error).toBeInstanceOf(NoticiasInputError);
    expect((error as NoticiasInputError).path).toBe(path);
    expect((error as NoticiasInputError).code).toBe('INVALID_INPUT');
    return;
  }
  throw new Error(`Se esperaba rechazo en ${path}`);
}

describe('NWS-01 entrada válida', () => {
  it('NWS-01-A normaliza el símbolo y no muta la entrada congelada', () => {
    const context = deepFreeze(baseContext({ articles: [article({ url: 'https://news.example/x?utm_source=a' })] }));
    const before = JSON.stringify(context);
    const parsed = parseNoticiasInput(context);
    expect(parsed.symbol).toBe('AAPL');
    expect(parsed.articles).toHaveLength(1);
    expect(parsed.sources).toHaveLength(2);
    expect(JSON.stringify(context)).toBe(before);
  });

  it('acepta asOf igual a evaluatedAt y vencimiento el mismo día del corte', () => {
    const parsed = parseNoticiasInput(baseContext({ asOf: EVALUATED_AT, expirationDate: '2026-11-02' }));
    expect(parsed.expirationDate).toBe('2026-11-02');
  });
});

describe('NWS-01-B entrada contradictoria', () => {
  it('rechaza asOf posterior a evaluatedAt', () => {
    expectRejected(baseContext({ asOf: '2026-11-02T20:06:00.000Z' }), 'asOf');
  });
  it('rechaza fechas sin offset', () => {
    expectRejected(baseContext({ asOf: '2026-11-02T20:00:00' }), 'asOf');
  });
  it('rechaza fechas inexistentes y vencimiento anterior al corte', () => {
    expectRejected(baseContext({ expirationDate: '2026-02-30' }), 'expirationDate');
    expectRejected(baseContext({ expirationDate: '2026-11-01' }), 'expirationDate');
  });
  it('rechaza lookback y frescura no positivos o fuera de cota', () => {
    expectRejected(baseContext({ lookbackHours: 0 }), 'lookbackHours');
    expectRejected(baseContext({ lookbackHours: 721 }), 'lookbackHours');
    expectRejected(baseContext({ freshnessLimitSeconds: Number.POSITIVE_INFINITY }), 'freshnessLimitSeconds');
  });
  it('rechaza fuentes vacías, desconocidas, duplicadas u observadas en el futuro', () => {
    expectRejected(baseContext({ sources: [] }), 'sources');
    expectRejected(baseContext({ sources: [{ source: 'YAHOO', status: 'OK', observedAt: EVALUATED_AT }] }), 'sources.0.source');
    expectRejected(baseContext({ sources: [
      { source: 'ALPACA', status: 'OK', observedAt: EVALUATED_AT },
      { source: 'ALPACA', status: 'OK', observedAt: EVALUATED_AT },
    ] }), 'sources.1.source');
    expectRejected(baseContext({ sources: [{ source: 'ALPACA', status: 'OK', observedAt: '2026-11-02T20:05:00.001Z' }] }), 'sources.0.observedAt');
  });
  it('rechaza artículos de fuentes no declaradas o caídas', () => {
    expectRejected(baseContext({ articles: [article({ source: 'RSS:reuters' })] }), 'articles.0.source');
    expectRejected(baseContext({
      sources: [{ source: 'ALPACA', status: 'UNAVAILABLE', observedAt: EVALUATED_AT, errorCode: 'TIMEOUT' }],
      articles: [article()],
    }), 'articles.0.source');
  });
  it('rechaza ids duplicados en la misma fuente pero los admite entre fuentes', () => {
    expectRejected(baseContext({ articles: [article({ id: 'x' }), article({ id: 'x' })] }), 'articles.1.id');
    expect(parseNoticiasInput(baseContext({ articles: [article({ id: 'x' }), article({ id: 'x', source: 'FINNHUB' })] })).articles).toHaveLength(2);
  });
  it('rechaza titular vacío, URL no http y textos demasiado largos', () => {
    expectRejected(baseContext({ articles: [article({ headline: '   ' })] }), 'articles.0.headline');
    expectRejected(baseContext({ articles: [article({ url: 'ftp://x.example/a' })] }), 'articles.0.url');
    expectRejected(baseContext({ articles: [article({ headline: 'a'.repeat(2001) })] }), 'articles.0.headline');
  });
  it('W3: rechaza errorCode con texto libre o credenciales; acepta códigos saneados', () => {
    const withCode = (errorCode: unknown) => baseContext({
      sources: [{ source: 'ALPACA', status: 'UNAVAILABLE', observedAt: EVALUATED_AT, errorCode }],
    });
    expectRejected(withCode('token=sk_live_ABC123'), 'sources.0.errorCode');
    expectRejected(withCode('timeout'), 'sources.0.errorCode');
    expectRejected(withCode('A'.repeat(65)), 'sources.0.errorCode');
    expect(parseNoticiasInput(withCode('HTTP_429')).sources[0]!.errorCode).toBe('HTTP_429');
  });
  it('S5: rechaza titulares sin letras ni dígitos', () => {
    expectRejected(baseContext({ articles: [article({ headline: '!!!' })] }), 'articles.0.headline');
    expect(parseNoticiasInput(baseContext({ articles: [article({ headline: '¡Sube 5%!' })] })).articles).toHaveLength(1);
  });
  it('rechaza estados de earnings incoherentes', () => {
    expectRejected(baseContext({ earnings: { status: 'SCHEDULED', dates: [], source: 'FINNHUB', coverageEnd: '2027-03-31', observedAt: EVALUATED_AT } }), 'earnings.dates');
    expectRejected(baseContext({ earnings: { status: 'UNKNOWN', dates: [{ date: '2026-12-01', timing: 'BMO' }], source: 'FINNHUB', observedAt: EVALUATED_AT } }), 'earnings.dates');
    expectRejected(baseContext({ earnings: { status: 'SCHEDULED', dates: [{ date: '2026-12-01', timing: 'NOON' }], source: 'FINNHUB', coverageEnd: '2027-03-31', observedAt: EVALUATED_AT } }), 'earnings.dates.0.timing');
  });
  it('rechaza más de 500 artículos sin truncar', () => {
    const many = Array.from({ length: 501 }, () => article());
    expectRejected(baseContext({ articles: many }), 'articles');
    expect(parseNoticiasInput(baseContext({ articles: many.slice(0, 500) })).articles).toHaveLength(500);
  });
  it('rechaza contexto base inválido', () => {
    expectRejected(baseContext({ strategy: 'IRON_CONDOR' }), 'strategy');
  });
});

describe('utilidades de entrada', () => {
  it('valida fechas calendario reales', () => {
    expect(parseCalendarDate('2028-02-29', 'd')).toBe('2028-02-29');
    expect(() => parseCalendarDate('2027-02-29', 'd')).toThrow(NoticiasInputError);
  });
  it('toma la fecha UTC del corte', () => {
    expect(utcDateOf('2026-11-02T23:30:00-05:00')).toBe('2026-11-03');
  });
  it('clasifica fuentes admitidas', () => {
    expect(sourceKindOf('ALPACA')).toBe('ALPACA');
    expect(sourceKindOf('RSS:reuters.markets')).toBe('RSS');
    expect(sourceKindOf('RSS:')).toBeUndefined();
    expect(sourceKindOf('alpaca')).toBeUndefined();
    // FMP: proveedor real del calendario de earnings (CORPORATE_ACTIONS); los nombres de capacidad nunca son una fuente.
    expect(sourceKindOf('FMP')).toBe('FMP');
    for (const capability of ['NEWS', 'CORPORATE_ACTIONS', 'FUNDAMENTALS', 'YAHOO', 'FMP:x']) expect(sourceKindOf(capability), capability).toBeUndefined();
  });
  it('admite FMP como fuente declarada (OK o UNAVAILABLE) y sigue rechazando nombres de capacidad', () => {
    expect(() => parseNoticiasInput(baseContext({ sources: [
      { source: 'ALPACA', status: 'OK', observedAt: EVALUATED_AT },
      { source: 'FMP', status: 'UNAVAILABLE', observedAt: EVALUATED_AT, errorCode: 'CREDENTIALS_MISSING' },
    ] }))).not.toThrow();
    expectRejected(baseContext({ sources: [
      { source: 'ALPACA', status: 'OK', observedAt: EVALUATED_AT },
      { source: 'CORPORATE_ACTIONS', status: 'UNAVAILABLE', observedAt: EVALUATED_AT, errorCode: 'PROVIDER_NOT_CONFIGURED' },
    ] }), 'sources.1.source');
  });
});
