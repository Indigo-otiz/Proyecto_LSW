import { CONTRACT_VERSION, type DomainFailure } from '@sixseven/contracts/common';
import { ExpiryScenarioSweepRequestSchema, EuropeanMarkToMarketScenarioSweepRequestSchema,
  ExpiryPayoffRequestSchema, EuropeanMarkToMarketRequestSchema } from '@sixseven/contracts/strategies';
import { generateScenarios } from './generation.js';

const invalid = (): DomainFailure => ({ category: 'VALIDATION', reasonCode: 'INVALID_INPUT' });
export function prepareExpiry(input: unknown) {
  const parsed = ExpiryScenarioSweepRequestSchema.safeParse(input);
  if (!parsed.success) return invalid();
  const { mode: _mode, axes: _axes, baseScenario: _base, ...fields } = parsed.data;
  const delegated = ExpiryPayoffRequestSchema.safeParse({ ...fields, scenarios: generateScenarios(parsed.data) });
  if (!delegated.success) return invalid();
  if (delegated.data.contractVersion !== CONTRACT_VERSION) return { category: 'VALIDATION', reasonCode: 'UNSUPPORTED_CONTRACT_VERSION' } as DomainFailure;
  return { sweep: parsed.data, delegated: delegated.data };
}
export function prepareMtm(input: unknown) {
  const parsed = EuropeanMarkToMarketScenarioSweepRequestSchema.safeParse(input);
  if (!parsed.success) return invalid();
  const { mode: _mode, axes: _axes, baseScenario: _base, ...fields } = parsed.data;
  const delegated = EuropeanMarkToMarketRequestSchema.safeParse({ ...fields, scenarios: generateScenarios(parsed.data) });
  if (!delegated.success) return invalid();
  if (delegated.data.contractVersion !== CONTRACT_VERSION) return { category: 'VALIDATION', reasonCode: 'UNSUPPORTED_CONTRACT_VERSION' } as DomainFailure;
  return { sweep: parsed.data, delegated: delegated.data };
}
