import { describe, expect, it } from 'vitest';
import type { CoreResultDTO } from '@sixseven/contracts';
import { evaluateFundamental } from '../../../projects/packages/quant-core/src/cores/fundamental/index.js';
import { evaluateInstitucional } from '../../../projects/packages/quant-core/src/cores/institucional/index.js';
import { fundamentalFixture } from './fundamental/fixtures.js';
import { institutionalFixture } from './institucional/fixtures.js';

const AS_OF = '2026-11-24T15:00:00.000Z';
const before = (seconds: number) => new Date(Date.parse(AS_OF) - seconds * 1000).toISOString();
const age = (dto: CoreResultDTO) => dto.evidence.find(e => e.metric === (dto.coreId === 'FUNDAMENTAL' ? 'FND-01.ageSeconds' : 'INS-01.ageSeconds'))!;

describe('[COR-05-H/J] FUNDAMENTAL: antigüedad efectiva', () => {
  it.each(['RETRIEVAL', 'SOURCE_DATES'] as const)('%s: usa la fecha correcta y acepta igualdad', basis => {
    const evaluate = (seconds: number, limit = 60) => evaluateFundamental(fundamentalFixture({
      context: { asOf: AS_OF, evaluatedAt: AS_OF },
      input: { observedAt: basis === 'SOURCE_DATES' ? AS_OF : before(seconds), publishedAt: before(seconds + (basis === 'SOURCE_DATES' ? 0 : 1000)) },
      policy: { freshnessBasis: basis === 'SOURCE_DATES' ? basis : undefined, maxObservationAgeSeconds: limit },
    }));
    for (const seconds of [59, 60, 61]) {
      const dto = evaluate(seconds);
      expect(age(dto)).toMatchObject({ observedValue: seconds, thresholdValue: '<= 60', outcome: seconds > 60 ? 'FAIL' : 'PASS' });
      expect(dto).toMatchObject(seconds > 60 ? { status: 'UNAVAILABLE', score: 0, signal: 'NONE' } : { status: 'PASS', score: 1, signal: 'HOLD' });
    }
    expect(age(evaluate(61, 61)).outcome).toBe('PASS');
    expect(age(evaluate(-1)).outcome).toBe('UNAVAILABLE');
  });

  it.each([
    { policy: { maxObservationAgeSeconds: undefined } },
    { input: { observedAt: undefined } },
    { input: { observedAt: 'invalid' } },
    { policy: { freshnessBasis: 'SOURCE_DATES' }, input: { publishedAt: undefined } },
    { policy: { freshnessBasis: 'SOURCE_DATES' }, input: { publishedAt: 'invalid' } },
  ])('sin dato válido o límite no inventa cumplimiento: %j', overrides => {
    const dto = evaluateFundamental(fundamentalFixture(overrides));
    expect(age(dto).outcome).toBe('UNAVAILABLE');
    expect(dto.status).toBe('UNAVAILABLE');
  });

  it('límite cero acepta solo antigüedad cero', () => {
    for (const seconds of [0, 1]) {
      const dto = evaluateFundamental(fundamentalFixture({
        context: { asOf: AS_OF, evaluatedAt: AS_OF }, input: { observedAt: before(seconds) },
        policy: { maxObservationAgeSeconds: 0 },
      }));
      expect(age(dto).outcome).toBe(seconds === 0 ? 'PASS' : 'FAIL');
    }
  });

  it('publicación posterior a la obtención no recibe PASS aunque la edad numérica esté dentro del límite', () => {
    const dto = evaluateFundamental(fundamentalFixture({
      context: { asOf: AS_OF, evaluatedAt: AS_OF },
      input: { publishedAt: before(10), observedAt: before(20) },
      policy: { freshnessBasis: 'SOURCE_DATES', maxObservationAgeSeconds: 60 },
    }));
    expect(age(dto).outcome).toBe('UNAVAILABLE');
    expect(dto.status).toBe('UNAVAILABLE');
  });
});

describe('[COR-05-H/J] INSTITUCIONAL: captura, sesión y límite efectivo', () => {
  const sourceInput = (quoteAsOf: string | undefined, asOf = AS_OF, limit: number | undefined = 60) => institutionalFixture({
    context: { asOf, evaluatedAt: asOf },
    input: {
      observedAt: asOf,
      contractVolume: { contractSymbol: 'TEST261218P00095000', avgDailyVolume20D: 10000, sessionCount: 20, currentVolume: 19000, currentSessionDate: '2026-11-24' },
    },
    market: { quoteAsOf, openInterestDate: '2026-11-23', volumeCoverage: { publishedContracts: 6, totalContracts: 6, sessionDate: '2026-11-24' } },
    policy: { freshnessBasis: 'SOURCE_DATES', maxObservationAgeSeconds: limit },
  });

  it.each([59, 60, 61])('sesión abierta: %i segundos frente a 60', seconds => {
    const dto = evaluateInstitucional(sourceInput(before(seconds)));
    expect(age(dto)).toMatchObject({ observedValue: seconds, thresholdValue: '<= 60', outcome: seconds > 60 ? 'FAIL' : 'PASS' });
    expect(dto).toMatchObject(seconds > 60 ? { status: 'UNAVAILABLE', score: 0, signal: 'NONE', confidence: 0 } : { status: 'PASS', score: 1, signal: 'BUY' });
  });

  it('el límite editado y el límite cero se usan sin cambiar el veto de datos obsoletos', () => {
    expect(age(evaluateInstitucional(sourceInput(before(61), AS_OF, 61))).outcome).toBe('PASS');
    expect(age(evaluateInstitucional(sourceInput(AS_OF, AS_OF, 0))).outcome).toBe('PASS');
    expect(age(evaluateInstitucional(sourceInput(before(1), AS_OF, 0))).outcome).toBe('FAIL');
  });

  it.each([3599, 3600, 3601])('captura fuera de sesión: el límite %i sí se aplica', limit => {
    const dto = evaluateInstitucional(institutionalFixture({ policy: { maxObservationAgeSeconds: limit } }));
    expect(age(dto)).toMatchObject({ observedValue: 3600, thresholdValue: `<= ${limit}`, outcome: limit < 3600 ? 'FAIL' : 'PASS' });
    expect(dto.status).toBe(limit < 3600 ? 'UNAVAILABLE' : 'PASS');
  });

  it('fuera de sesión no compara la edad al cierre con el límite intradía ni reduce confianza', () => {
    const asOf = '2026-11-25T04:00:00.000Z';
    const dto = evaluateInstitucional(sourceInput('2026-11-24T15:00:00.000Z', asOf, 1));
    expect(age(dto)).toMatchObject({ observedValue: 21600, thresholdValue: 'NOT_APPLICABLE_OUT_OF_SESSION', outcome: 'NOT_APPLICABLE' });
    expect(dto).toMatchObject({ status: 'PASS', signal: 'BUY', score: 1, confidence: 1 });
  });

  it('cotización de otra sesión sigue inválida, sin marca PASS ni NOT_APPLICABLE', () => {
    const dto = evaluateInstitucional(sourceInput('2026-11-23T20:00:00.000Z', '2026-11-25T04:00:00.000Z'));
    expect(age(dto).outcome).toBe('UNAVAILABLE');
    expect(dto).toMatchObject({ status: 'UNAVAILABLE', score: 0, signal: 'NONE', confidence: 0 });
  });

  it.each([undefined, 'invalid', '2026-11-25T05:00:00.000Z'])('fuera de sesión: fecha ausente, inválida o futura (%s)', quote => {
    expect(age(evaluateInstitucional(sourceInput(quote, '2026-11-25T04:00:00.000Z'))).outcome).toBe('UNAVAILABLE');
  });

  it.each([
    { policy: { maxObservationAgeSeconds: undefined } },
    { input: { observedAt: undefined } },
    { input: { observedAt: 'invalid' } },
    { input: { observedAt: '2026-11-07T12:00:01.000Z' } },
  ])('captura: dato/límite ausente o inválido: %j', overrides => {
    expect(age(evaluateInstitucional(institutionalFixture(overrides))).outcome).toBe('UNAVAILABLE');
  });

  it('SOURCE_DATES sin límite produce UNAVAILABLE también fuera de sesión', () => {
    const fx = sourceInput('2026-11-24T15:00:00.000Z', '2026-11-25T04:00:00.000Z');
    (fx.institutionalInput!.policy as Record<string, unknown>).maxObservationAgeSeconds = undefined;
    expect(age(evaluateInstitucional(fx)).outcome).toBe('UNAVAILABLE');
  });
});
