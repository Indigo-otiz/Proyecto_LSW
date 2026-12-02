import { describe, expect, it } from 'vitest';
import { evaluateInstitucional } from '../../../../projects/packages/quant-core/src/cores/institucional/evaluator.js';
import { institutionalFixture } from './fixtures.js';

// INS-12: la alerta analítica de INS-04 no determina por sí sola el estado global. Dobles sintéticos.
const OCC = 'TEST261218P00095000';
const CV = { contractSymbol: OCC, avgDailyVolume20D: 10000, sessionCount: 20, currentVolume: 19000, currentSessionDate: '2026-11-07' };
const { currentVolume: _omitido, ...CV_SIN_SESION } = CV;

const conAlerta = (over: Record<string, unknown> = {}) =>
  evaluateInstitucional(institutionalFixture({ input: { contractVolume: CV }, ...over }));
const sinAlerta = (over: Record<string, unknown> = {}) =>
  evaluateInstitucional(institutionalFixture({ input: { contractVolume: CV_SIN_SESION }, ...over }));
const metrica = (dto: ReturnType<typeof evaluateInstitucional>, metric: string) =>
  dto.evidence.find(e => e.metric === metric)?.observedValue;

describe('C05 INS-12 — la alerta de volumen inusual no determina el estado global', () => {
  it('INS-12-A con la alerta no calculable el veredicto se conserva y el motivo consta en la evidencia', () => {
    const dto = sinAlerta();
    expect(['PASS', 'FAIL']).toContain(dto.status);
    expect(metrica(dto, 'INS-04.currentContractVolume')).toBe('NOT_PROVIDED');
    // La ausencia NO se presenta como alerta negativa: no hay veredicto de volumen normal.
    expect(metrica(dto, 'INS-04.alert')).toBeUndefined();
  });

  it('INS-12-B una métrica requerida por la estrategia sigue bloqueando aunque la alerta sí sea calculable', () => {
    const dto = conAlerta({ policy: { maxPcrCsp: undefined } });
    expect(dto.status).toBe('UNAVAILABLE');
    // La alerta estaba disponible: lo que bloquea es el PCR de volumen que INS-05 necesita.
    expect(metrica(dto, 'INS-04.unusualVolumeRatio')).toBeCloseTo(1.9, 10);
  });

  it('INS-12-C la confianza refleja la completitud observada: sin la alerta es menor que con ella', () => {
    const con = conAlerta();
    const sin = sinAlerta();
    expect(con.status).not.toBe('UNAVAILABLE');
    expect(sin.status).not.toBe('UNAVAILABLE');
    expect(sin.confidence).toBeGreaterThan(0);
    expect(sin.confidence).toBeLessThan(con.confidence);
    // Cuatro de las cinco familias de métricas frente a cinco de cinco: la razón es exactamente 4/5.
    expect(metrica(con, 'INS-12.completeness')).toBe('5/5 familias de métricas calculadas');
    expect(metrica(sin, 'INS-12.completeness')).toBe('4/5 familias de métricas calculadas');
    expect(sin.confidence / con.confidence).toBeCloseTo(0.8, 10);
  });

  it('el score de FAIL no cambia por la ausencia de la alerta: INS-04 nunca participó en él', () => {
    // Strike de la put SOBRE Max Pain (100) → FAIL. El OCC de la línea base debe seguir al strike seleccionado.
    const cv105 = { ...CV, contractSymbol: 'TEST261218P00105000' };
    const { currentVolume: _sinSesion, ...cv105SinSesion } = cv105;
    const con = evaluateInstitucional(institutionalFixture({ market: { selectedStrike: 105 }, input: { contractVolume: cv105 } }));
    const sin = evaluateInstitucional(institutionalFixture({ market: { selectedStrike: 105 }, input: { contractVolume: cv105SinSesion } }));
    expect(con.status).toBe('FAIL');
    expect(sin.status).toBe('FAIL');
    expect(sin.score).toBe(con.score);
  });

  it('con datos completos la confianza no se penaliza', () => {
    expect(metrica(conAlerta(), 'INS-12.completeness')).toBe('5/5 familias de métricas calculadas');
  });
});
