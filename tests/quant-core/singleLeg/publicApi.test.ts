import { expect, it } from 'vitest';
import * as core from '@sixseven/quant-core';
import * as contracts from '@sixseven/contracts';
import { StrategyDescriptorSchema, STRATEGY_CATALOG } from '@sixseven/contracts/strategies';
import { makeSingleLegRequest } from './fixtures.js';

it('SLS-01-A/14-A: emitted public API and additive schema expose F1', () => {
  expect(core.QUANT_CORE_CAPABILITIES.singleLegStrategies).toBe('IMPLEMENTED');
  expect(core.QUANT_CORE_CAPABILITIES.underlyingComboStrategies).toBe('IMPLEMENTED');
  expect(core.QUANT_CORE_CAPABILITIES.pnl).toBe('NOT_IMPLEMENTED');
  expect(core.QUANT_CORE_CAPABILITIES.binomial).toBe('IMPLEMENTED');
  expect(typeof core.evaluateSingleLegStrategy).toBe('function');
  const request = contracts.SingleLegRequestSchema.parse(makeSingleLegRequest());
  const outcome = core.evaluateSingleLegStrategy(request);
  expect(contracts.StrategyResultSchema.safeParse(outcome).success).toBe(true);
  const f1 = STRATEGY_CATALOG.filter(x => x.phase === 'F1');
  expect(f1.map(x => x.kind).sort()).toEqual(['LONG_CALL', 'LONG_PUT', 'SHORT_CALL', 'SHORT_PUT']);
  expect(f1.every(x => x.status === 'IMPLEMENTED' && x.financialEvaluation === 'IMPLEMENTED')).toBe(true);
  expect(STRATEGY_CATALOG.filter(x => x.phase === 'F2').every(x =>
    x.status === 'IMPLEMENTED' && x.financialEvaluation === 'IMPLEMENTED')).toBe(true);
});

it('SLS-14: catalog accepts planned/implemented consistently without changing financial schemas', () => {
  const base = { kind: 'LONG_CALL', phase: 'F1', version: '1.0.0', pattern: 'CALL LONG' };
  expect(StrategyDescriptorSchema.safeParse({ ...base, status: 'PLANNED', financialEvaluation: 'NOT_IMPLEMENTED' }).success).toBe(true);
  expect(StrategyDescriptorSchema.safeParse({ ...base, status: 'IMPLEMENTED', financialEvaluation: 'IMPLEMENTED' }).success).toBe(true);
  expect(StrategyDescriptorSchema.safeParse({ ...base, status: 'IMPLEMENTED', financialEvaluation: 'NOT_IMPLEMENTED' }).success).toBe(false);
});
