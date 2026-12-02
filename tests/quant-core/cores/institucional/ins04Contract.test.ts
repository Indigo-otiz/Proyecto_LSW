import { describe, expect, it } from 'vitest';
import { evaluateInstitucional } from '../../../../projects/packages/quant-core/src/cores/institucional/index.js';
import { institutionalFixture } from './fixtures.js';

// INS-04 por contrato (decisión de coordinación): numerador = volumen de la sesión del contrato OCC seleccionado, de la misma
// fuente que su línea base; denominador = media de sus 20 sesiones previas. Datos sintéticos; nada es dato real.
const ASOF_OPEN = '2026-11-09T15:00:00.000Z'; // lunes 10:00 ET: sesión abierta (volumen parcial)
const ASOF_CLOSED = '2026-11-09T22:00:00.000Z'; // lunes 17:00 ET: sesión cerrada (volumen final)
const CV = { contractSymbol: 'TEST261218P00100000', avgDailyVolume20D: 200, sessionCount: 20, currentVolume: 500, currentSessionDate: '2026-11-09' };
const run = (asOf: string, cv: Record<string, unknown> | undefined, extra: Parameters<typeof institutionalFixture>[0] = {}) =>
  evaluateInstitucional(institutionalFixture({
    context: { asOf, evaluatedAt: asOf }, market: { selectedStrike: 100 }, input: { observedAt: asOf, contractVolume: cv },
    ...extra,
  }));
const ev = (dto: ReturnType<typeof evaluateInstitucional>, metric: string) => dto.evidence.find((e) => e.metric === metric)?.observedValue;

describe('INS-04 por contrato individual', () => {
  it('sesión cerrada: razón 2.5x sobre el volumen FINAL; alerta definitiva; el agregado heredado se ignora', () => {
    const dto = run(ASOF_CLOSED, CV, { market: { selectedStrike: 100, avgDailyVolume20D: 10000, currentTotalVolume: 19000 } });
    expect(dto.status).toBe('PASS');
    expect(ev(dto, 'INS-04.scope')).toBe('PER_CONTRACT');
    expect(ev(dto, 'INS-04.sessionStatus')).toBe('FINAL');
    expect(ev(dto, 'INS-04.unusualVolumeRatio')).toBe(2.5);
    expect(ev(dto, 'INS-04.alert')).toBe('UNUSUAL_VOLUME');
    expect(ev(dto, 'INS-04.legacyAggregate.ratio')).toBeUndefined(); // hay línea base por contrato: el agregado ni se calcula
  });

  it('sesión abierta: razón PROVISIONAL; sobre el umbral ya es alerta, bajo el umbral NO se concluye «normal»', () => {
    const over = run(ASOF_OPEN, CV);
    expect(ev(over, 'INS-04.sessionStatus')).toBe('PROVISIONAL');
    expect(ev(over, 'INS-04.alert')).toBe('UNUSUAL_VOLUME');
    const under = run(ASOF_OPEN, { ...CV, currentVolume: 100 });
    expect(ev(under, 'INS-04.alert')).toBe('PROVISIONAL_INCONCLUSIVE');
    expect(run(ASOF_CLOSED, { ...CV, currentVolume: 100 }) && ev(run(ASOF_CLOSED, { ...CV, currentVolume: 100 }), 'INS-04.alert')).toBe('NORMAL');
  });

  it('frontera del umbral (inclusivo) y volumen extremo; sin umbral aprobado la razón se informa y el core CONSERVA veredicto (INS-12)', () => {
    expect(ev(run(ASOF_CLOSED, { ...CV, currentVolume: 400 }), 'INS-04.alert')).toBe('UNUSUAL_VOLUME'); // 2.0x exacto
    expect(ev(run(ASOF_CLOSED, { ...CV, currentVolume: 399 }), 'INS-04.alert')).toBe('NORMAL');
    expect(ev(run(ASOF_CLOSED, { ...CV, currentVolume: 0 }), 'INS-04.unusualVolumeRatio')).toBe(0);
    expect(ev(run(ASOF_CLOSED, { ...CV, currentVolume: 9_000_000 }), 'INS-04.alert')).toBe('UNUSUAL_VOLUME');
    const noPolicy = run(ASOF_CLOSED, CV, { policy: { unusualVolumeThreshold: undefined } });
    // INS-12: sin umbral aprobado la alerta no se emite y su motivo consta, pero ya NO tumba el veredicto: la
    // alerta es analítica y ninguna regla de estrategia la requiere.
    expect(noPolicy.status).not.toBe('UNAVAILABLE');
    expect(ev(noPolicy, 'INS-04.unusualVolumeRatio')).toBe(2.5);
    expect(ev(noPolicy, 'INS-04.alert')).toBeUndefined();
    expect(noPolicy.evidence.find((e) => e.metric === 'INS-04.unusualVolumeRatio')?.thresholdValue).toBe('EXPLICIT_APPROVED_POLICY_REQUIRED');
  });

  it('CC usa la línea base de la call (símbolo OCC con C)', () => {
    const dto = run(ASOF_CLOSED, { ...CV, contractSymbol: 'TEST261218C00100000' }, { strategy: 'COVERED_CALL', market: { selectedStrike: 100 } });
    expect(ev(dto, 'INS-04.scope')).toBe('PER_CONTRACT');
    expect(dto.evidence.some((e) => e.metric.startsWith('INS-01.issue.contractVolume'))).toBe(false);
  });

  it('sin volumen de la sesión (ausencia ≠ 0) y sin línea base por contrato: el motivo consta y el veredicto se conserva (INS-12); el agregado heredado sigue sin sustituirla', () => {
    const { currentVolume: _v, ...noToday } = CV;
    const missing = run(ASOF_CLOSED, noToday);
    // Antes de INS-12 ambos casos dejaban el core UNAVAILABLE pese a que Max Pain y el PCR eran calculables.
    expect(missing.status).not.toBe('UNAVAILABLE');
    expect(ev(missing, 'INS-04.currentContractVolume')).toBe('NOT_PROVIDED');
    const legacy = run(ASOF_CLOSED, undefined, { market: { selectedStrike: 100, avgDailyVolume20D: 10000, currentTotalVolume: 19000 } });
    expect(legacy.status).not.toBe('UNAVAILABLE');
    expect(ev(legacy, 'INS-04.baseline')).toBe('NO_CONTRACT_BASELINE');
    expect(ev(legacy, 'INS-04.legacyAggregate.ratio')).toBe(1.9); // aislado y etiquetado; no es INS-04 por contrato
    expect(ev(legacy, 'INS-04.unusualVolumeRatio')).toBeUndefined();
    expect(ev(legacy, 'INS-04.scope')).toBeUndefined();
  });

  it.each([
    ['otro strike', { contractSymbol: 'TEST261218P00090000' }],
    ['otro vencimiento', { contractSymbol: 'TEST261217P00100000' }],
    ['lado incorrecto (call en CSP)', { contractSymbol: 'TEST261218C00100000' }],
    ['otro subyacente', { contractSymbol: 'OTHR261218P00100000' }],
    ['19 sesiones', { sessionCount: 19 }],
    ['volumen de otra sesión', { currentSessionDate: '2026-11-06' }],
  ])('línea base incoherente (%s) → UNAVAILABLE con incidencia', (_n, patch) => {
    const dto = run(ASOF_CLOSED, { ...CV, ...patch });
    expect(dto.status).toBe('UNAVAILABLE');
    expect(dto.evidence.some((e) => e.metric.startsWith('INS-01.issue.contractVolume'))).toBe(true);
  });
});
