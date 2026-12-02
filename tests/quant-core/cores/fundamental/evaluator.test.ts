import { describe, expect, it } from 'vitest';
import { CoreResultDTOSchema } from '@sixseven/contracts';
import { fundamentalCore, evaluateFundamental } from '../../../../projects/packages/quant-core/src/cores/fundamental/index.js';
import { CoreRegistry, coreRegistry } from '../../../../projects/packages/quant-core/src/cores/coreRegistry.js';
import { fundamentalFixture } from './fixtures.js';

const scenarios = {
  'CSP PASS': fundamentalFixture(),
  'CC PASS': fundamentalFixture({ strategy: 'COVERED_CALL' }),
  'FAIL (zone 3 veto)': fundamentalFixture({ metrics: { currentRatio: 0 } }),
  'FAIL (negative EPS)': fundamentalFixture({ metrics: { eps: -1 } }),
  'UNAVAILABLE (no policy)': fundamentalFixture({ policy: null }),
  'UNAVAILABLE (NaN metric)': fundamentalFixture({ metrics: { eps: NaN } }),
  'UNAVAILABLE (stale)': fundamentalFixture({ policy: { maxObservationAgeSeconds: 1 } }),
  'UNAVAILABLE (asOf after evaluatedAt)': fundamentalFixture({ context: { evaluatedAt: '2026-11-07T00:00:00.000Z' } }),
};

describe('C05-01 fundamental DTO and plugin', () => {
  it.each(Object.entries(scenarios))('C05-01-A %s satisfies CoreResultDTOSchema strictly', (_name, context) => {
    const dto = evaluateFundamental(context);
    expect(CoreResultDTOSchema.safeParse(dto).success).toBe(true);
    expect(dto.coreId).toBe('FUNDAMENTAL');
    expect(dto.score).toBeGreaterThanOrEqual(0);
    expect(dto.score).toBeLessThanOrEqual(1);
    expect(dto.confidence).toBeGreaterThanOrEqual(0);
    expect(dto.confidence).toBeLessThanOrEqual(1);
    expect(['PASS', 'FAIL', 'UNAVAILABLE']).toContain(dto.status);
    expect(Object.keys(dto).sort()).toEqual(Object.keys(CoreResultDTOSchema.shape).sort());
  });

  it('C05-01-A score bands and signals follow the design semantics', () => {
    expect(evaluateFundamental(scenarios['CSP PASS'])).toMatchObject({ status: 'PASS', signal: 'HOLD', score: 1 });
    for (const name of ['FAIL (zone 3 veto)', 'FAIL (negative EPS)'] as const) {
      const dto = evaluateFundamental(scenarios[name]);
      expect(dto.status).toBe('FAIL');
      expect(dto.signal).toBe('NONE');
      expect(dto.score).toBeLessThanOrEqual(0.49);
    }
    const unavailable = evaluateFundamental(scenarios['UNAVAILABLE (no policy)']);
    expect(unavailable).toMatchObject({ status: 'UNAVAILABLE', signal: 'NONE', score: 0, confidence: 0 });
    expect(unavailable.evidence.some(e => e.thresholdValue === 'EXPLICIT_APPROVED_POLICY_REQUIRED')).toBe(true);
  });

  it('C05-01-A is deterministic and does not mutate its input', () => {
    const context = fundamentalFixture();
    const snapshot = JSON.stringify(context);
    const first = evaluateFundamental(context);
    expect(evaluateFundamental(context)).toEqual(first);
    expect(JSON.stringify(context)).toBe(snapshot);
  });

  it('C05-01-A declares the mandatory limitations and never presents score as PoP', () => {
    const dto = evaluateFundamental(scenarios['CSP PASS']);
    expect(dto.limitations.some(l => l.includes('indicadores estáticos de balances pasados'))).toBe(true);
    expect(dto.limitations.some(l => l.includes('Probabilidad de Beneficio'))).toBe(true);
  });

  it('C05-01-A confidence reflects observation freshness within [0, 1]', () => {
    const fresh = evaluateFundamental(fundamentalFixture({ input: { observedAt: '2026-11-07T12:00:00.000Z' } }));
    const aging = evaluateFundamental(fundamentalFixture());
    expect(fresh.confidence).toBe(1);
    expect(aging.confidence).toBeGreaterThan(0);
    expect(aging.confidence).toBeLessThan(fresh.confidence);
  });

  it('C05-01-B fundamentalCore is an immutable CorePlugin with id FUNDAMENTAL', () => {
    expect(fundamentalCore.id).toBe('FUNDAMENTAL');
    expect(fundamentalCore.name).toBe('Salud Financiera Corporativa');
    expect(fundamentalCore.version).toBe('1.0.0');
    expect(Object.isFrozen(fundamentalCore)).toBe(true);
    expect(() => {
      (fundamentalCore as { id: string }).id = 'OTHER';
    }).toThrow();
    expect(fundamentalCore.evaluate(scenarios['CSP PASS'])).toEqual(evaluateFundamental(scenarios['CSP PASS']));
  });

  it('C05-01-B importing the plugin does not register it in coreRegistry', () => {
    expect(coreRegistry.has('FUNDAMENTAL')).toBe(false);
    const registry = new CoreRegistry();
    registry.register(fundamentalCore);
    expect(registry.get('FUNDAMENTAL')).toBe(fundamentalCore);
  });

  it('[COR-05]-A/I/J conserva outcome en reglas, lo omite en informativas y usa la política editada', () => {
    const passDto = evaluateFundamental(scenarios['CSP PASS']);
    expect(passDto.evidence.find(e => e.metric === 'FND-02.eps')?.outcome).toBe('PASS');
    expect(passDto.evidence.find(e => e.metric === 'FND-03.debtToEquity')?.outcome).toBe('PASS');
    expect(passDto.evidence.find(e => e.metric === 'FND-04.liquidityZone')?.outcome).toBe('PASS');

    // [COR-05]-I: entradas informativas generadas por record(...) no llevan outcome
    for (const metric of ['FND-01.asOf', 'FND-01.observedAt', 'FND-01.source', 'FND-01.policyId', 'FND-02.revenueGrowthYoY', 'FND-03.peRatio', 'FND-02.outcome']) {
      const entry = passDto.evidence.find(e => e.metric === metric);
      expect(entry, metric).toBeDefined();
      expect('outcome' in entry!, metric).toBe(false);
    }

    const failDto = evaluateFundamental(scenarios['FAIL (negative EPS)']);
    expect(failDto.evidence.find(e => e.metric === 'FND-02.eps')?.outcome).toBe('FAIL');

    const unavailDto = evaluateFundamental(scenarios['UNAVAILABLE (no policy)']);
    expect(unavailDto.evidence.find(e => e.metric === 'FND-03.debtToEquity')?.outcome).toBe('UNAVAILABLE');
    expect(unavailDto.evidence.find(e => e.metric === 'FND-01.maxObservationAgeSeconds')?.outcome).toBe('UNAVAILABLE');

    // [COR-05]-J: con política editada más estricta (maxDebtToEquity: 1.0 < 1.2), D/E pasa a FAIL
    const editedDto = evaluateFundamental(fundamentalFixture({ policy: { maxDebtToEquity: 1.0 } }));
    expect(editedDto.status).toBe('FAIL');
    expect(editedDto.evidence.find(e => e.metric === 'FND-03.debtToEquity')?.outcome).toBe('FAIL');
  });
});
