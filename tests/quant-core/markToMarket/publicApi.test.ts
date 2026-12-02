import { it, expect } from 'vitest';
import * as core from '@sixseven/quant-core';
import { EuropeanMarkToMarketRequestSchema } from '@sixseven/contracts/strategies';
import { EuropeanMarkToMarketScenarioResultSchema } from '@sixseven/contracts/quant';
import { STRATEGY_CATALOG } from '@sixseven/contracts/strategies';
import { makeRequest } from './fixtures.js';

it('EMT-01-A EMT-16-A root API is public, private helpers remain private and support is scoped', async () => {
  expect(typeof (core as Record<string, unknown>).evaluateEuropeanMarkToMarketScenarios).toBe('function');
  const results = core.evaluateEuropeanMarkToMarketScenarios(EuropeanMarkToMarketRequestSchema.parse(makeRequest()));
  expect(Array.isArray(results)).toBe(true);
  if (!Array.isArray(results)) throw Error('fixture');
  results.forEach(result => expect(EuropeanMarkToMarketScenarioResultSchema.safeParse(result).success).toBe(true));
  expect(core.QUANT_CORE_CAPABILITIES).toMatchObject({europeanMarkToMarketScenarios:'IMPLEMENTED',pnl:'NOT_IMPLEMENTED',binomial:'IMPLEMENTED'});
  expect(core.QUANT_CORE_CAPABILITIES).toHaveProperty('expiryPayoffScenarios', 'IMPLEMENTED');
  expect(Object.isFrozen(core.QUANT_CORE_CAPABILITIES)).toBe(true);
  expect(STRATEGY_CATALOG.filter(x => x.phase === 'F1').every(x => x.status === 'IMPLEMENTED')).toBe(true);
  const privatePath = '@sixseven/quant-core/scenarios/markToMarket/components';
  await expect(import(privatePath)).rejects.toThrow();
});
