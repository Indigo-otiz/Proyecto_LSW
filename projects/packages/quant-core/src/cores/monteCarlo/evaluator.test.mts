import { availabilitySchema, CoreResultDTOSchema, DomainFailureSchema } from '@sixseven/contracts';
import { describe, expect, it } from 'vitest';
import { evaluateMonteCarlo, evaluateMonteCarloDetailed } from './evaluator.js';
import { fixture, setHorizon } from './fixtures.mjs';

describe('MC-10/11/12 resultado y disponibilidad', () => {
  it.each(['CASH_SECURED_PUT', 'COVERED_CALL'] as const)('DTO válido y evidencia%s', strategy => {
    const input = fixture(strategy);
    const result = evaluateMonteCarloDetailed(input);
    expect(CoreResultDTOSchema.safeParse(result.coreResult).success).toBe(true);
    expect(availabilitySchema(DomainFailureSchema.shape.details.unwrap()).safeParse(result.simulation).success).toBe(true);
    expect(result.simulation.availability).toBe('AVAILABLE');
    expect(result.coreResult.freshnessSeconds).toBe(1);
    expect(result.coreResult.coreId).toBe('MONTE_CARLO');
    expect(result.coreResult.source).toBe('LocalEngine');
    expect(result.coreResult.evidence).toEqual(expect.arrayContaining([
      expect.objectContaining({ metric: 'MC.seed', observedValue: 42 }),
      expect.objectContaining({ metric: 'MC.market.ageSeconds', observedValue: 0 }),
      expect.objectContaining({ metric: 'MC.ccBasis', observedValue: 'SNAPSHOT_SPOT' }),
      expect.objectContaining({ metric: 'MC.price.p50' }),
      expect.objectContaining({ metric: 'MC.pnl.p95' }),
    ]));
    if (result.simulation.availability === 'AVAILABLE') {
      expect(result.coreResult.score).toBe(result.simulation.value.probabilityOfProfit);
      expect(result.simulation.value.pnl.histogram.reduce((sum, b) => sum + b.count, 0)).toBe(10000);
      expect(result.simulation.value.pathCount).toBe(10000);
    }
  });
  it('umbral igual es PASS/SELL y superar PoP es FAIL/HOLD', () => {
    const input = fixture();
    const first = evaluateMonteCarlo(input);
    input.monteCarloInput.policy.minPoP = first.score;
    expect(evaluateMonteCarlo(input)).toMatchObject({ status: 'PASS', signal: 'SELL', confidence: 1, score: first.score });
    input.monteCarloInput.policy.minPoP = first.score + 0.00001;
    expect(evaluateMonteCarlo(input)).toMatchObject({ status: 'FAIL', signal: 'HOLD', confidence: 1, score: first.score });
  });
  it('ausencia IV no se presenta como PoP0 real', () => {
    const input = fixture();
    Object.assign(input.monteCarloInput, { volatility:
      { availability: 'UNAVAILABLE', value: null, reason: { code: 'NOT_PROVIDED' } } });
    const result = evaluateMonteCarloDetailed(input);
    expect(result.simulation).toEqual({ availability: 'UNAVAILABLE', value: null, reason: { code: 'NOT_PROVIDED' } });
    expect(result.coreResult).toMatchObject({ status: 'UNAVAILABLE', signal: 'NONE', score: 0, confidence: 0 });
    expect(result.coreResult.evidence).toContainEqual(expect.objectContaining({
      metric: 'MC.probabilityOfProfit', observedValue: 'UNAVAILABLE' }));
  });
  it('mantiene referencias conocidas aunque falte otro campo obligatorio', () => {
    const input = fixture();
    Object.assign(input.monteCarloInput, { seed: undefined });
    const result = evaluateMonteCarlo(input);
    expect(result.status).toBe('UNAVAILABLE');
    expect(result.evidence).toContainEqual(expect.objectContaining({ metric: 'MC.inputId', observedValue: 'input-1' }));
    expect(new Set(result.evidence.map(x => x.metric)).size).toBe(result.evidence.length);
  });
  it('stale no simula ni siquiera con parámetros que desbordarían', () => {
    const input = fixture();
    input.monteCarloInput.drift.value.annualRate = 1e300;
    input.monteCarloInput.market.value.observedAt = '2026-11-08T11:00:00Z';
    const result = evaluateMonteCarloDetailed(input);
    expect(result.coreResult).toMatchObject({ status: 'DEGRADED', signal: 'NONE', score: 0, confidence: 0 });
    expect(result.simulation).toEqual({ availability: 'UNAVAILABLE', value: null, reason: { code: 'STALE_DATA' } });
    expect(result.coreResult.evidence.some(x => x.observedValue === 'NUMERIC_ERROR')).toBe(false);
  });
  it('conserva ausencia declarada aunque la razón de origen sea STALE_DATA', () => {
    const input = fixture();
    Object.assign(input.monteCarloInput, { volatility:
      { availability: 'UNAVAILABLE', value: null, reason: { code: 'STALE_DATA' } } });
    const result = evaluateMonteCarloDetailed(input);
    expect(result.coreResult).toMatchObject({ status: 'UNAVAILABLE', signal: 'NONE', confidence: 0 });
    expect(result.simulation).toEqual({ availability: 'UNAVAILABLE', value: null, reason: { code: 'STALE_DATA' } });
  });
  it.each(['overflow', 'underflow', 'sigma', 'pnl'] as const)('fallo numérico%s invalida resumen completo', kind => {
    const input = fixture();
    if (kind === 'sigma') input.monteCarloInput.volatility.value.annualIV = 1e300;
    else if (kind === 'pnl') {
      setHorizon(input, 0);
      input.monteCarloInput.market.value.premiumPerUnit = 1e308;
      input.monteCarloInput.contractQuantity = Number.MAX_SAFE_INTEGER;
      input.monteCarloInput.contractMultiplier = 1;
    } else input.monteCarloInput.drift.value.annualRate = kind === 'overflow' ? 1e300 : -1e300;
    const { simulation, coreResult } = evaluateMonteCarloDetailed(input);
    expect(simulation).toEqual({ availability: 'UNAVAILABLE', value: null, reason: { code: 'INVALID_DATA' } });
    expect(coreResult).toMatchObject({ status: 'UNAVAILABLE', score: 0, confidence: 0, signal: 'NONE' });
    expect(coreResult.evidence).toContainEqual(expect.objectContaining({ observedValue: 'NUMERIC_ERROR' }));
    expect(coreResult.evidence.some(x => x.metric === 'MC.pnl.p50')).toBe(false);
    expect(JSON.stringify(coreResult)).not.toMatch(/NaN|Infinity/);
  });
  it('CC K<breakeven calcula PoP0, no ausencia', () => {
    const input = fixture('COVERED_CALL');
    input.monteCarloInput.market.value.strike = 90;
    const result = evaluateMonteCarloDetailed(input);
    expect(result.simulation.availability).toBe('AVAILABLE');
    expect(result.coreResult).toMatchObject({ status: 'FAIL', signal: 'HOLD', score: 0, confidence: 1 });
    expect(result.coreResult.evidence).toContainEqual(expect.objectContaining({
      metric: 'MC.samplingStandardError', observedValue: 0 }));
    expect(result.coreResult.limitations.join(' ')).toContain('no garantiza probabilidad verdadera0/1');
  });
  it('CSP prima neta negativa calcula PoP0 incluso con ST>breakeven', () => {
    const input = fixture();
    input.monteCarloInput.market.value.premiumPerUnit = 1;
    input.monteCarloInput.totalFees = 200;
    input.monteCarloInput.volatility.value.annualIV = 0;
    input.monteCarloInput.drift.value.annualRate = 5;
    expect(evaluateMonteCarlo(input)).toMatchObject({ score: 0, confidence: 1, status: 'FAIL' });
  });
  it('equilibrio en T0 se cuenta en10000 realizaciones', () => {
    const input = fixture();
    setHorizon(input, 0);
    input.monteCarloInput.market.value.strike = 100;
    input.monteCarloInput.market.value.premiumPerUnit = 0;
    const result = evaluateMonteCarloDetailed(input);
    expect(result.coreResult).toMatchObject({ score: 1, confidence: 1, status: 'PASS' });
    if (result.simulation.availability !== 'AVAILABLE') throw new Error('Debe calcular');
    expect(result.simulation.value.pnl.nonNegativeCount).toBe(10000);
    expect(result.simulation.value.pnl.histogram).toEqual([
      { lower: 0, upper: 0, upperInclusive: true, count: 10000 }]);
  });
  it.each(['COVERED_CALL', 'CASH_SECURED_PUT'] as const)('equilibrio determinista%s con T>0 conserva PoP1', strategy => {
    const input = fixture(strategy);
    input.monteCarloInput.market.value.spot = 99;
    input.monteCarloInput.market.value.strike = 99;
    input.monteCarloInput.market.value.premiumPerUnit = 0;
    input.monteCarloInput.volatility.value.annualIV = 0;
    input.monteCarloInput.drift.value.annualRate = 0;
    expect(evaluateMonteCarlo(input)).toMatchObject({ status: 'PASS', score: 1, confidence: 1 });
  });
  it('PoP<=breakeven no positivo es1 cuando el pago lo permite', () => {
    const input = fixture();
    input.monteCarloInput.market.value.strike = 1;
    input.monteCarloInput.market.value.premiumPerUnit = 2;
    expect(evaluateMonteCarlo(input).score).toBe(1);
  });
  it('no mezcla edades con evaluatedAt-asOf', () => {
    const input = fixture();
    input.evaluatedAt = '2026-11-09T12:00:00Z';
    input.monteCarloInput.market.value.observedAt = '2026-11-08T11:59:00Z';
    const { coreResult } = evaluateMonteCarloDetailed(input);
    expect(coreResult.freshnessSeconds).toBe(86400);
    expect(coreResult.evidence).toContainEqual(expect.objectContaining({
      metric: 'MC.market.ageSeconds', observedValue: 60 }));
  });
  it('offsets equivalentes conservan DTO y estadísticas completos', () => {
    const original = fixture();
    const shifted = fixture();
    shifted.asOf = '2026-11-08T06:00:00-06:00';
    shifted.evaluatedAt = '2026-11-08T06:00:01-06:00';
    shifted.monteCarloInput.expirationAt = '2026-12-08T06:00:00-06:00';
    for (const observation of [shifted.monteCarloInput.market.value, shifted.monteCarloInput.volatility.value]) {
      observation.observedAt = shifted.asOf;
      observation.expirationAt = shifted.monteCarloInput.expirationAt;
    }
    shifted.monteCarloInput.drift.value.observedAt = shifted.asOf;
    expect(evaluateMonteCarloDetailed(shifted)).toEqual(evaluateMonteCarloDetailed(original));
  });

  it('[COR-05]-G/H/I publica outcome en PoP y antigüedades de observaciones, y lo omite en informativas', () => {
    const passDto = evaluateMonteCarlo(fixture());
    expect(passDto.status).toBe('PASS');
    expect(passDto.evidence.find(x => x.metric === 'MC.probabilityOfProfit')?.outcome).toBe('PASS');
    expect(passDto.evidence.find(x => x.metric === 'MC.market.ageSeconds')?.outcome).toBe('PASS');
    expect(passDto.evidence.find(x => x.metric === 'MC.volatility.ageSeconds')?.outcome).toBe('PASS');
    expect(passDto.evidence.find(x => x.metric === 'MC.drift.ageSeconds')?.outcome).toBe('PASS');
    expect(passDto.evidence.find(x => x.metric === 'MC.maximumObservedAgeSeconds')?.outcome).toBe('PASS');
    for (const metric of ['MC.inputId', 'MC.seed', 'MC.pnl.mean', 'MC.ccBasis']) {
      const entry = passDto.evidence.find(x => x.metric === metric);
      expect(entry, metric).toBeDefined();
      expect('outcome' in entry!, metric).toBe(false);
    }

    const failInput = fixture();
    failInput.monteCarloInput.policy.minPoP = passDto.score + 0.01;
    const failDto = evaluateMonteCarlo(failInput);
    expect(failDto.evidence.find(x => x.metric === 'MC.probabilityOfProfit')?.outcome).toBe('FAIL');

    const unavailInput = fixture();
    Object.assign(unavailInput.monteCarloInput, {
      volatility: { availability: 'UNAVAILABLE', value: null, reason: { code: 'NOT_PROVIDED' } },
    });
    const unavailDto = evaluateMonteCarlo(unavailInput);
    expect(unavailDto.evidence.find(x => x.metric === 'MC.probabilityOfProfit')?.outcome).toBe('UNAVAILABLE');

    const staleInput = fixture();
    staleInput.monteCarloInput.market.value.observedAt = '2026-11-08T11:00:00Z';
    const staleDto = evaluateMonteCarlo(staleInput);
    expect(staleDto.evidence.find(x => x.metric === 'MC.market.ageSeconds')?.outcome).toBe('FAIL');
    expect(staleDto.evidence.find(x => x.metric === 'MC.maximumObservedAgeSeconds')?.outcome).toBe('FAIL');
    expect(staleDto.evidence.find(x => x.metric === 'MC.probabilityOfProfit')?.outcome).toBe('UNAVAILABLE');
  });
});
