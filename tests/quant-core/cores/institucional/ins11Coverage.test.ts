import { describe, expect, it } from 'vitest';
import { validateInstitutionalInput } from '../../../../projects/packages/quant-core/src/cores/institucional/input.js';
import { evaluateInstitucional } from '../../../../projects/packages/quant-core/src/cores/institucional/evaluator.js';
import { institutionalFixture, TEST_POLICY } from './fixtures.js';

// INS-11: cobertura declarada del historial de sesiones del contrato OCC. Dobles sintéticos: no prueba proveedores.
const OCC = 'TEST261218P00095000'; // strike seleccionado del fixture (95), lado put de CASH_SECURED_PUT
const baseline = (over: Record<string, unknown> = {}) => ({
  contractSymbol: OCC,
  avgDailyVolume20D: 10000,
  sessionCount: 20,
  currentVolume: 19000,
  currentSessionDate: '2026-11-07',
  ...over,
});
const issuesOf = (contractVolume: Record<string, unknown>) =>
  validateInstitutionalInput(institutionalFixture({ input: { contractVolume } })).issues;
const paths = (contractVolume: Record<string, unknown>) => issuesOf(contractVolume).map(i => `${i.path}:${i.code}`);

describe('C05 INS-11 — esquema de la cobertura del historial de sesiones', () => {
  it('acepta un historial completo con su cobertura declarada', () => {
    expect(paths(baseline({ sessionCoverage: { publishedSessions: 20, requestedSessions: 20 } }))).toEqual([]);
  });

  it('acepta un historial parcial cuando la cobertura lo declara y es coherente', () => {
    expect(paths(baseline({ sessionCount: 9, sessionCoverage: { publishedSessions: 9, requestedSessions: 20 } }))).toEqual([]);
  });

  it('sin cobertura declarada se mantiene la exigencia de las 20 sesiones: una cobertura que no se declara no se infiere', () => {
    expect(paths(baseline())).toEqual([]);
    expect(paths(baseline({ sessionCount: 9 }))).toContain('contractVolume.sessionCount:INVALID_DATA');
  });

  it.each([
    ['la cobertura contradice la línea base', { sessionCount: 9, sessionCoverage: { publishedSessions: 14, requestedSessions: 20 } }],
    ['publica más sesiones de las solicitadas', { sessionCount: 25, sessionCoverage: { publishedSessions: 25, requestedSessions: 20 } }],
    ['no publica ninguna sesión', { sessionCount: 0, sessionCoverage: { publishedSessions: 0, requestedSessions: 20 } }],
    ['el denominador no es el que INS-04 solicita', { sessionCount: 9, sessionCoverage: { publishedSessions: 9, requestedSessions: 10 } }],
  ])('rechaza una cobertura incoherente: %s', (_nombre, over) => {
    expect(paths(baseline(over))).toContain('contractVolume.sessionCoverage:INVALID_DATA');
  });

  it.each([
    ['sin publishedSessions', { requestedSessions: 20 }],
    ['sin requestedSessions', { publishedSessions: 9 }],
    ['con valores no enteros', { publishedSessions: 9.5, requestedSessions: 20 }],
    ['con valores negativos', { publishedSessions: -1, requestedSessions: 20 }],
  ])('rechaza una cobertura malformada: %s', (_nombre, sessionCoverage) => {
    const malas = paths(baseline({ sessionCount: 9, sessionCoverage }));
    expect(malas.length).toBeGreaterThan(0);
    expect(malas.every(p => p.startsWith('contractVolume'))).toBe(true);
  });

  it('una clave desconocida se descarta sin invalidar la cobertura, como en el resto de esquemas del core', () => {
    // Convención establecida del core: los esquemas usan `strip`, no `strict`. Se fija aquí para que quede
    // explícito que la permisividad es deliberada y no un descuido de INS-11.
    expect(paths(baseline({ sessionCount: 9, sessionCoverage: { publishedSessions: 9, requestedSessions: 20, inventada: 1 } }))).toEqual([]);
  });
});

// Evaluador: la cobertura declarada decide si la línea base sostiene la alerta (INS-11-A/B/C).
// El fixture FUSIONA la política con TEST_POLICY, así que para quitar una clave hay que suministrarla entera.
const evaluar = (contractVolume: Record<string, unknown>, policy?: Record<string, unknown>) =>
  evaluateInstitucional(institutionalFixture(
    policy === undefined
      ? { input: { contractVolume } }
      : { policy: null, input: { contractVolume, policy } },
  ));
const metrica = (dto: ReturnType<typeof evaluateInstitucional>, metric: string) =>
  dto.evidence.find(e => e.metric === metric)?.observedValue;

describe('C05 INS-11 — la cobertura declarada decide si la línea base sostiene la alerta', () => {
  it('INS-11-A por encima del mínimo: la media se calcula sobre lo publicado y la cobertura consta como limitación', () => {
    const dto = evaluar(baseline({ sessionCount: 14, sessionCoverage: { publishedSessions: 14, requestedSessions: 20 } }));
    expect(metrica(dto, 'INS-11.sessionCoverage')).toBe('14/20 sesiones previas publicadas');
    expect(metrica(dto, 'INS-04.scope')).toBe('PER_CONTRACT');
    // La alerta SÍ se calcula: 19000 / 10000 = 1,9 frente al umbral 2,0.
    expect(metrica(dto, 'INS-04.unusualVolumeRatio')).toBeCloseTo(1.9, 10);
    expect(dto.limitations.join(' ')).toContain('14 de las 20 sesiones previas solicitadas');
  });

  it('INS-11-A con cobertura completa no se emite limitación de universo parcial', () => {
    const dto = evaluar(baseline({ sessionCoverage: { publishedSessions: 20, requestedSessions: 20 } }));
    expect(metrica(dto, 'INS-11.sessionCoverage')).toBe('20/20 sesiones previas publicadas');
    expect(dto.limitations.join(' ')).not.toContain('sesiones previas solicitadas del contrato');
  });

  it('INS-11-B por debajo del mínimo: la línea base no se calcula y la cobertura observada consta con su motivo', () => {
    const dto = evaluar(baseline({ sessionCount: 6, sessionCoverage: { publishedSessions: 6, requestedSessions: 20 } }));
    expect(metrica(dto, 'INS-04.sessionCoverage')).toBe('6/20 sesiones publicadas');
    // No se calcula la razón ni se sustituye por el promedio agregado de la cadena.
    expect(metrica(dto, 'INS-04.unusualVolumeRatio')).toBeUndefined();
    expect(metrica(dto, 'INS-04.legacyAggregate.ratio')).toBeUndefined();
    expect(dto.limitations.join(' ')).not.toContain('6 de las 20 sesiones previas solicitadas');
  });

  it('INS-11-C sin el mínimo en la política, la línea base no se calcula y se exige política aprobada explícita', () => {
    const { minVolumeHistoryCoverageFraction: _sin, ...sinMinimo } = TEST_POLICY;
    const dto = evaluar(baseline({ sessionCount: 14, sessionCoverage: { publishedSessions: 14, requestedSessions: 20 } }), sinMinimo);
    expect(metrica(dto, 'INS-04.sessionCoverage')).toBe('14/20 sesiones publicadas');
    expect(dto.evidence.find(e => e.metric === 'INS-04.sessionCoverage')?.thresholdValue).toBe('EXPLICIT_APPROVED_POLICY_REQUIRED');
    expect(metrica(dto, 'INS-04.unusualVolumeRatio')).toBeUndefined();
  });

  it('INS-11-D una sesión incoherente con el contrato no se excusa por declarar cobertura', () => {
    const otroStrike = baseline({
      contractSymbol: 'TEST261218P00110000', // strike 110, no el seleccionado (95)
      sessionCount: 14,
      sessionCoverage: { publishedSessions: 14, requestedSessions: 20 },
    });
    expect(paths(otroStrike)).toContain('contractVolume.contractSymbol:INVALID_DATA');
    expect(evaluar(otroStrike).status).toBe('UNAVAILABLE');
  });

  it('INS-11-E la EVIDENCIA declara el rango real de fechas, no solo la fracción', () => {
    // El escenario exige el rango en el resultado, no solo en el feed: `20/20` se leería como veinte sesiones
    // consecutivas cuando la ventana de consulta puede abarcar seis semanas.
    const dto = evaluar(baseline({
      sessionCoverage: { publishedSessions: 20, requestedSessions: 20, firstSessionDate: '2026-09-28', lastSessionDate: '2026-11-06' },
    }));
    expect(metrica(dto, 'INS-11.sessionCoverage')).toBe('20/20 sesiones previas publicadas (2026-09-28 a 2026-11-06)');
    // Sin rango declarado la evidencia no lo inventa: la fracción se publica sola.
    expect(metrica(evaluar(baseline({ sessionCoverage: { publishedSessions: 20, requestedSessions: 20 } })), 'INS-11.sessionCoverage'))
      .toBe('20/20 sesiones previas publicadas');
  });

  it('INS-11.baselineAverage se publica solo cuando la línea base sostiene una razón', () => {
    const conRazon = evaluar(baseline({ sessionCount: 14, sessionCoverage: { publishedSessions: 14, requestedSessions: 20 } }));
    expect(metrica(conRazon, 'INS-11.baselineAverage')).toBe(10000);
    expect(conRazon.limitations.join(' ')).toContain('14 de las 20 sesiones previas solicitadas');
    // Sin volumen de la sesión no hay razón que la media sostenga, de modo que no se anuncia: la cobertura alcanza
    // el mínimo, así que este caso NO lo cubre la comprobación de cobertura insuficiente. Es el caso REAL de
    // madrugada (S-3): llega el historial del contrato pero no el volumen de la sesión en curso.
    const sinVolumen = evaluar(baseline({ currentVolume: undefined, sessionCount: 14, sessionCoverage: { publishedSessions: 14, requestedSessions: 20 } }));
    expect(metrica(sinVolumen, 'INS-04.currentContractVolume')).toBe('NOT_PROVIDED');
    expect(metrica(sinVolumen, 'INS-11.baselineAverage')).toBeUndefined();
    // Y la limitación hermana tampoco: afirmaba «la media se calculó» y que «INS-04 usa» una línea base sobre un
    // veredicto que no la usa, mientras el mismo resultado ocultaba la media por no haberse usado.
    expect(sinVolumen.limitations.join(' ')).not.toContain('14 de las 20 sesiones previas solicitadas');
    // Y con cobertura por debajo del mínimo tampoco, aunque la cobertura sí se declare.
    const sinCobertura = evaluar(baseline({ sessionCount: 6, sessionCoverage: { publishedSessions: 6, requestedSessions: 20 } }));
    expect(metrica(sinCobertura, 'INS-11.sessionCoverage')).toBe('6/20 sesiones previas publicadas');
    expect(metrica(sinCobertura, 'INS-11.baselineAverage')).toBeUndefined();
  });
});
