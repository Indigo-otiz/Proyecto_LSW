import type { DomainFailure } from '@sixseven/contracts/common';
import type { EuropeanMarkToMarketScenarioSweepRequest } from '@sixseven/contracts/strategies';
import type { EuropeanMarkToMarketScenarioSweepResult } from '@sixseven/contracts/quant';
import { evaluateEuropeanMarkToMarketScenarios } from '../markToMarket/evaluateEuropeanMarkToMarketScenarios.js';
import { prepareMtm } from './validation.js';
import { sweepResult } from './results.js';

export function evaluateEuropeanMarkToMarketScenarioSweep(input: EuropeanMarkToMarketScenarioSweepRequest): EuropeanMarkToMarketScenarioSweepResult | DomainFailure {
  try {
    const prepared = prepareMtm(input);
    if ('category' in prepared) return prepared;
    const result = evaluateEuropeanMarkToMarketScenarios(prepared.delegated);
    if ('category' in result) return result;
    return sweepResult(prepared.sweep, prepared.delegated.scenarios, result);
  } catch {
    return { category: 'INTERNAL', reasonCode: 'UNEXPECTED' };
  }
}
