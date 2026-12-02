import { describe, it, expect } from 'vitest';
import { computeConfluence, assertCoherentResults } from '../confluence/confluenceAdapter';
import { ConfluenceCoherenceError } from '../confluence/confluenceTypes';
import { ALL_IDS, AS_OF, dto } from './helpers';

describe('computeConfluence (task 3.1 / 3.2)', () => {
  it('siete PASS con score 0.70 y pesos iguales dan exactamente 70 %, no 100 %', () => {
    const results = ALL_IDS.map((id) => dto(id, 'PASS', 0.7));
    const s = computeConfluence(results, ALL_IDS);
    expect(s.state).toBe('EVALUABLE');
    expect(s.confluencePct).toBe(70);
    expect(s.label).toBe('7 de 7 cores evaluables favorables');
    expect(s.incomplete).toBe(false);
  });

  it('3 UNAVAILABLE + 4 evaluables (3 pases) muestra "3 de 4 ... (3 cores sin datos suficientes)" y no 3 de 7', () => {
    const results = [
      dto('ESTRATEGIA_PROPIA', 'PASS', 0.8),
      dto('TECNICO', 'PASS', 0.6),
      dto('INDICADORES', 'PASS', 0.7),
      dto('MONTE_CARLO', 'FAIL', 0.3),
      dto('FUNDAMENTAL', 'UNAVAILABLE', 0),
      dto('INSTITUCIONAL', 'UNAVAILABLE', 0),
      dto('NOTICIAS', 'UNAVAILABLE', 0),
    ];
    const s = computeConfluence(results, ALL_IDS);
    expect(s.label).toBe('3 de 4 cores evaluables favorables (3 cores sin datos suficientes)');
    expect(s.label).not.toContain('de 7');
    // media sobre los 4 evaluables: (0.8+0.6+0.7+0.3)/4 = 0.6
    expect(s.confluencePct).toBe(60);
    expect(s.evaluableCount).toBe(4);
    expect(s.neutralizedCount).toBe(3);
    expect(s.incomplete).toBe(true);
    const unavailable = s.rows.filter((r) => r.status === 'UNAVAILABLE');
    expect(unavailable.every((r) => r.effectiveWeight === 0 && r.neutralized)).toBe(true);
  });

  it('todos UNAVAILABLE -> NO_EVALUABLE con porcentaje nulo (no 0 %)', () => {
    const s = computeConfluence(ALL_IDS.map((id) => dto(id, 'UNAVAILABLE', 0)), ALL_IDS);
    expect(s.state).toBe('NO_EVALUABLE');
    expect(s.confluencePct).toBeNull();
    expect(s.label).toBe('Sin evaluación cuantitativa disponible');
    expect(s.evaluableCount).toBe(0);
  });

  it('ningún core habilitado -> NO_EVALUABLE; resultados vacíos -> NO_EVALUABLE', () => {
    expect(computeConfluence([dto('TECNICO', 'PASS', 0.9)], []).state).toBe('NO_EVALUABLE');
    expect(computeConfluence([], ALL_IDS).state).toBe('NO_EVALUABLE');
  });

  it('suma de pesos válidos cero (todos los pesos en 0) -> NO_EVALUABLE', () => {
    const results = [dto('TECNICO', 'PASS', 0.9), dto('INDICADORES', 'PASS', 0.9)];
    const s = computeConfluence(results, ALL_IDS, { TECNICO: 0, INDICADORES: 0 });
    expect(s.state).toBe('NO_EVALUABLE');
  });

  it('frontera: un único core evaluable determina la confluencia', () => {
    const s = computeConfluence(
      [dto('TECNICO', 'PASS', 0.5), dto('NOTICIAS', 'UNAVAILABLE', 0)], ALL_IDS);
    expect(s.confluencePct).toBe(50);
    expect(s.label).toBe('1 de 1 cores evaluables favorables (1 core sin datos suficientes)');
  });

  it('los cores deshabilitados no participan en el cálculo', () => {
    const results = [dto('TECNICO', 'PASS', 1), dto('INDICADORES', 'FAIL', 0)];
    expect(computeConfluence(results, ['TECNICO']).confluencePct).toBe(100);
    expect(computeConfluence(results, ['TECNICO', 'INDICADORES']).confluencePct).toBe(50);
  });

  it('pesos configurables: media ponderada y saneamiento de pesos inválidos', () => {
    const results = [dto('TECNICO', 'PASS', 1), dto('INDICADORES', 'FAIL', 0)];
    expect(computeConfluence(results, ALL_IDS, { TECNICO: 3, INDICADORES: 1 }).confluencePct).toBe(75);
    // peso negativo -> 0; NaN -> 1 (por defecto); > máximo -> 5
    expect(computeConfluence(results, ALL_IDS, { TECNICO: -2, INDICADORES: 1 }).confluencePct).toBe(0);
    expect(computeConfluence(results, ALL_IDS, { TECNICO: Number.NaN, INDICADORES: 1 }).confluencePct).toBe(50);
    const high = computeConfluence(results, ALL_IDS, { TECNICO: 99, INDICADORES: 1 });
    expect(high.rows.find((r) => r.coreId === 'TECNICO')?.requestedWeight).toBe(5);
  });

  it('DEGRADED con confidence 0 (sin información) se neutraliza; DEGRADED con información participa', () => {
    const noInfo = dto('MONTE_CARLO', 'DEGRADED', 0, { confidence: 0 });
    const partial = dto('INDICADORES', 'DEGRADED', 0.4, { confidence: 0.5 });
    const s = computeConfluence([noInfo, partial], ALL_IDS);
    expect(s.rows.find((r) => r.coreId === 'MONTE_CARLO')?.neutralizationReason).toBe('DEGRADED_NO_INFORMATION');
    expect(s.confluencePct).toBe(40);
  });

  it('el resultado coincide con calculateConfluenceScore del paquete (reutilización, sin reimplementar)', async () => {
    const { calculateConfluenceScore } = await import('@sixseven/quant-core/cores');
    const results = [dto('TECNICO', 'PASS', 0.9), dto('INDICADORES', 'FAIL', 0.2), dto('MONTE_CARLO', 'PASS', 0.76)];
    const direct = calculateConfluenceScore(results, ALL_IDS, { TECNICO: 1, INDICADORES: 1, MONTE_CARLO: 1 });
    expect(computeConfluence(results, ALL_IDS).confluencePct).toBe(direct.confluencePct);
  });
});

describe('assertCoherentResults (task 3.1)', () => {
  it('rechaza símbolo, estrategia y asOf incoherentes, o cores duplicados', () => {
    const base = dto('TECNICO', 'PASS', 0.5);
    expect(() => assertCoherentResults([base, dto('INDICADORES', 'PASS', 0.5, { symbol: 'MSFT' })])).toThrowError(ConfluenceCoherenceError);
    expect(() => assertCoherentResults([base, dto('INDICADORES', 'PASS', 0.5, { strategy: 'COVERED_CALL' })])).toThrow(/COVERED_CALL/);
    expect(() => assertCoherentResults([base, dto('INDICADORES', 'PASS', 0.5, { asOf: '2026-11-10T15:06:00.000Z' })])).toThrow(/300 s/);
    expect(() => assertCoherentResults([base, base])).toThrow(/duplicado/);
  });

  it('tolera hasta 300 s y valida contra el contexto esperado', () => {
    const ok = [dto('TECNICO', 'PASS', 0.5), dto('INDICADORES', 'PASS', 0.5, { asOf: '2026-11-10T15:05:00.000Z' })];
    expect(() => assertCoherentResults(ok)).not.toThrow();
    expect(() => assertCoherentResults(ok, { symbol: 'AAPL', strategy: 'CASH_SECURED_PUT', asOf: AS_OF })).not.toThrow();
    expect(() => assertCoherentResults(ok, { symbol: 'MSFT', strategy: 'CASH_SECURED_PUT' })).toThrow(/MSFT/);
    expect(() => assertCoherentResults(ok, { symbol: 'AAPL', strategy: 'CASH_SECURED_PUT', asOf: '2026-11-10T14:00:00.000Z' })).toThrow();
  });
});

describe('Estrategia propia seleccionada por defecto (rev. 9): sin votos inventados en la confluencia', () => {
  const others = [
    dto('TECNICO', 'PASS', 0.6), dto('INDICADORES', 'PASS', 0.7), dto('MONTE_CARLO', 'FAIL', 0.3),
    dto('FUNDAMENTAL', 'PASS', 0.5), dto('INSTITUCIONAL', 'FAIL', 0.4), dto('NOTICIAS', 'PASS', 0.9),
  ];
  const without = computeConfluence(others, ALL_IDS.filter((id) => id !== 'ESTRATEGIA_PROPIA'));

  it('con Estrategia propia UNAVAILABLE (sin cuenta o sin evidencia) no aporta voto ni peso: la confluencia es la de los demás cores', () => {
    const s = computeConfluence([dto('ESTRATEGIA_PROPIA', 'UNAVAILABLE', 0), ...others], ALL_IDS);
    expect(s.confluencePct).toBe(without.confluencePct);
    expect(s.favorableCount).toBe(without.favorableCount);
    expect(s.evaluableCount).toBe(without.evaluableCount);
    expect(s.neutralizedCount).toBe(without.neutralizedCount + 1);
    const own = s.rows.find((r) => r.coreId === 'ESTRATEGIA_PROPIA')!;
    expect(own.effectiveWeight).toBe(0);
    expect(own.neutralized).toBe(true);
    expect(s.incomplete).toBe(true);
  });

  it('con Estrategia propia desactivada por la persona no participa y los demás cores no cambian', () => {
    const s = computeConfluence([dto('ESTRATEGIA_PROPIA', 'PASS', 0.9), ...others], ALL_IDS.filter((id) => id !== 'ESTRATEGIA_PROPIA'));
    expect(s.confluencePct).toBe(without.confluencePct);
    expect(s.enabledCount).toBe(without.enabledCount);
  });

  it('con Estrategia propia PASS o FAIL evaluada sí participa con su propio score', () => {
    const pass = computeConfluence([dto('ESTRATEGIA_PROPIA', 'PASS', 0.9), ...others], ALL_IDS);
    const fail = computeConfluence([dto('ESTRATEGIA_PROPIA', 'FAIL', 0.1), ...others], ALL_IDS);
    expect(pass.evaluableCount).toBe(without.evaluableCount + 1);
    expect(pass.favorableCount).toBe(without.favorableCount + 1);
    expect(fail.favorableCount).toBe(without.favorableCount);
    expect(pass.confluencePct!).toBeGreaterThan(fail.confluencePct!);
  });
});
