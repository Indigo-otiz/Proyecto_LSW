/** [POL-02] y [POL-03]: política C05 derivada modificada por el usuario y validación compartida. */
import { describe, expect, it } from 'vitest';
import { ACADEMIC_POLICY_C05 } from '../../../../projects/packages/quant-core/src/cores/policies/academicC05.js';
import { evaluateFundamental, validateFundamentalPolicy } from '../../../../projects/packages/quant-core/src/cores/fundamental/index.js';
import { evaluateInstitucional, validateInstitutionalPolicy } from '../../../../projects/packages/quant-core/src/cores/institucional/index.js';
import { fundamentalFixture } from '../fundamental/fixtures.js';
import { institutionalFixture } from '../institucional/fixtures.js';

const fp = { ...ACADEMIC_POLICY_C05.fundamental };
const ip = { ...ACADEMIC_POLICY_C05.institucional };
const fresh = { input: { publishedAt: '2026-09-15T00:00:00.000Z' } };
const dated = { market: { quoteAsOf: '2026-11-07T11:30:00.000Z', openInterestDate: '2026-11-06' } };
const derived = (base: { id: string }, values: Record<string, unknown>) => ({
  ...base, ...values, id: `${base.id}+USER_MODIFIED`,
  approvalRef: `USER_MODIFIED — sin aprobación; deriva de ${base.id}`,
});
const record = (dto: { evidence: { metric: string; observedValue: unknown; thresholdValue: unknown }[] }, metric: string) =>
  dto.evidence.find(e => e.metric === metric);

describe('POL-02 identificación de la política derivada', () => {
  it('A: FUNDAMENTAL con D/E 1.5 publica el sufijo y no la llama aprobada', () => {
    const dto = evaluateFundamental(fundamentalFixture({ policy: derived(fp, { maxDebtToEquity: 1.5 }), ...fresh }));
    expect(record(dto, 'FND-01.policyId')).toMatchObject({
      observedValue: `${fp.id}+USER_MODIFIED`, thresholdValue: 'política derivada modificada por el usuario (no aprobada)' });
    expect(String(record(dto, 'FND-01.approvalRef')?.observedValue)).toContain('sin aprobación');
    expect(String(record(dto, 'FND-01.approvalRef')?.observedValue)).toContain(fp.id);
  });
  it('B: la política vigente conserva el umbral «explicit approved policy»', () => {
    const dto = evaluateFundamental(fundamentalFixture({ policy: fp, ...fresh }));
    expect(record(dto, 'FND-01.policyId')?.thresholdValue).toBe('explicit approved policy');
  });
  it('C: INSTITUCIONAL publica el mismo umbral para una política derivada', () => {
    const dto = evaluateInstitucional(institutionalFixture({ policy: derived(ip, { maxPcrCsp: 1.1 }), ...dated }));
    expect(record(dto, 'INS-01.policyId')).toMatchObject({
      observedValue: `${ip.id}+USER_MODIFIED`, thresholdValue: 'política derivada modificada por el usuario (no aprobada)' });
  });
  it('la política derivada cambia el veredicto según sus valores', () => {
    const strict = evaluateFundamental(fundamentalFixture({ policy: derived(fp, { maxDebtToEquity: 1.0 }), ...fresh }));
    expect(strict.status).toBe('FAIL');
  });
});

describe('POL-03 reglas vigentes para la política derivada', () => {
  it.each([
    ['veto quick 0', { vetoQuickRatio: 0 }],
    ['veto current por encima del sano', { vetoCurrentRatio: 1.2 }],
    ['techo CC bajo el general', { ccMaxDebtToEquity: 1.5 }],
    ['negativo', { maxDebtToEquity: -1 }],
  ])('FUNDAMENTAL %s: UNAVAILABLE y nunca PASS', (_name, values) => {
    const dto = evaluateFundamental(fundamentalFixture({ policy: derived(fp, values), ...fresh }));
    expect(dto.status).toBe('UNAVAILABLE');
  });
  it.each([
    ['cobertura 0', { minOiCoverageFraction: 0 }],
    ['cobertura 1.5', { minVolumeCoverageFraction: 1.5 }],
    ['PCR negativo', { maxPcrCsp: -1 }],
  ])('INSTITUCIONAL %s: UNAVAILABLE y nunca PASS', (_name, values) => {
    const dto = evaluateInstitucional(institutionalFixture({ policy: derived(ip, values), ...dated }));
    expect(dto.status).toBe('UNAVAILABLE');
  });
});

describe('Validadores exportados con los mismos path y code que el core', () => {
  it('la política vigente es válida', () => {
    expect(validateFundamentalPolicy(fp)).toEqual([]);
    expect(validateInstitutionalPolicy(ip)).toEqual([]);
  });
  it('FUNDAMENTAL: esquema y coherencia', () => {
    expect(validateFundamentalPolicy({ ...fp, maxDebtToEquity: -1 })).toEqual([
      expect.objectContaining({ path: 'policy.maxDebtToEquity', code: 'INVALID_DATA' })]);
    expect(validateFundamentalPolicy({ ...fp, vetoCurrentRatio: 1.2 })).toEqual([
      { path: 'policy.vetoCurrentRatio', code: 'INVALID_DATA', message: 'Veto threshold must not exceed the healthy threshold' }]);
    expect(validateFundamentalPolicy({ ...fp, vetoQuickRatio: 0 }).map(i => i.message))
      .toEqual(['Veto threshold must be strictly positive']);
    expect(validateFundamentalPolicy({ ...fp, ccMaxDebtToEquity: 1 }).map(i => i.path)).toEqual(['policy.ccMaxDebtToEquity']);
  });
  it('coinciden con las issues que el core reporta para la misma política', () => {
    const bad = { ...fp, vetoCurrentRatio: 1.2, ccMaxDebtToEquity: 1 };
    const dto = evaluateFundamental(fundamentalFixture({ policy: bad, ...fresh }));
    const issues = validateFundamentalPolicy(bad);
    expect(issues.length).toBe(2);
    for (const issue of issues) {
      expect(dto.limitations.join(' | ')).toContain(`${issue.path}: ${issue.code} — ${issue.message}`);
    }
  });
  it('INSTITUCIONAL: solo esquema, sin reglas entre campos', () => {
    expect(validateInstitutionalPolicy({ ...ip, minOiCoverageFraction: 0 }).map(i => i.path)).toEqual(['policy.minOiCoverageFraction']);
    expect(validateInstitutionalPolicy({ ...ip, unusualVolumeThreshold: 0 }).map(i => i.path)).toEqual(['policy.unusualVolumeThreshold']);
    expect(validateInstitutionalPolicy({ ...ip, maxPcrCsp: 0, minCallOiConcentrationFraction: 1 })).toEqual([]);
  });
});

describe('POL-03-B cobertura del historial de volumen derivada (INS-11)', () => {
  // Strike seleccionado del fixture (95), lado put de CASH_SECURED_PUT; 10 de las 20 sesiones previas publicadas.
  const contractVolume = {
    contractSymbol: 'TEST261218P00095000', avgDailyVolume20D: 10000, sessionCount: 10, currentVolume: 19000,
    currentSessionDate: '2026-11-07', sessionCoverage: { publishedSessions: 10, requestedSessions: 20 },
  };
  const evaluar = (policy: Record<string, unknown>) =>
    evaluateInstitucional(institutionalFixture({ policy, ...dated, input: { contractVolume } }));
  it('0,6 derivado: INS-11 aplica 0,6, no calcula la línea base y declara 10/20 con el sufijo', () => {
    const dto = evaluar(derived(ip, { minVolumeHistoryCoverageFraction: 0.6 }));
    expect(record(dto, 'INS-11.sessionCoverage')).toMatchObject({
      observedValue: '10/20 sesiones previas publicadas', thresholdValue: '>= 0.6 de las sesiones solicitadas' });
    expect(record(dto, 'INS-04.sessionCoverage')?.observedValue).toBe('10/20 sesiones publicadas');
    expect(record(dto, 'INS-04.unusualVolumeRatio')).toBeUndefined();
    expect(record(dto, 'INS-01.policyId')?.observedValue).toBe(`${ip.id}+USER_MODIFIED`);
  });
  it('0,6 derivado se comporta como una política aprobada con 0,6, salvo la identificación', () => {
    const sinId = (dto: ReturnType<typeof evaluar>) => ({
      ...dto, evidence: dto.evidence.filter(e => !['INS-01.policyId', 'INS-01.approvalRef'].includes(e.metric)) });
    const derivada = evaluar(derived(ip, { minVolumeHistoryCoverageFraction: 0.6 }));
    const aprobada = evaluar({ ...ip, minVolumeHistoryCoverageFraction: 0.6 });
    expect(sinId(derivada)).toEqual(sinId(aprobada));
  });
  it('con el predeterminado 0,4 la misma entrada sí calcula la línea base', () => {
    const dto = evaluar(ip);
    expect(record(dto, 'INS-11.sessionCoverage')?.thresholdValue).toBe('>= 0.4 de las sesiones solicitadas');
    expect(record(dto, 'INS-04.unusualVolumeRatio')?.observedValue).toBeCloseTo(1.9, 10);
  });
  it.each([0, 1.5])('fuera de (0,1] (%s): UNAVAILABLE y nunca PASS', (value) => {
    expect(evaluar(derived(ip, { minVolumeHistoryCoverageFraction: value })).status).toBe('UNAVAILABLE');
  });
});
