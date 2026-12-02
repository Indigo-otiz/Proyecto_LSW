import type { DomainFailure } from '@sixseven/contracts/common';
import type { ExpiryScenarioSweepRequest } from '@sixseven/contracts/strategies';
import type { ExpiryScenarioSweepResult } from '@sixseven/contracts/quant';
import { evaluateExpiryPayoffScenarios } from '../../expiry/evaluateExpiryPayoffScenarios.js';
import { prepareExpiry } from './validation.js';
import { sweepResult } from './results.js';

export function evaluateExpiryScenarioSweep(input: ExpiryScenarioSweepRequest): ExpiryScenarioSweepResult | DomainFailure {
  try {
    const prepared = prepareExpiry(input);
    if ('category' in prepared) return prepared;
    const result = evaluateExpiryPayoffScenarios(prepared.delegated);
    if ('category' in result) return result;
    return sweepResult(prepared.sweep, prepared.delegated.scenarios, result);
  } catch {
    return { category: 'INTERNAL', reasonCode: 'UNEXPECTED' };
  }
}
