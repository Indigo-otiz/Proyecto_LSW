import type { DomainFailure } from '@sixseven/contracts/common';
import type { EuropeanMarkToMarketRequest } from '@sixseven/contracts/strategies';
import type { EuropeanMarkToMarketScenarioResult, EuropeanMarkToMarketScenarioPayload } from '@sixseven/contracts/quant';
import { validateRequest } from './validation.js';
import { optionComponent, underlyingComponent } from './components.js';
import { scenarioResult } from './results.js';

export function evaluateEuropeanMarkToMarketScenarios(input: EuropeanMarkToMarketRequest): EuropeanMarkToMarketScenarioResult[] | DomainFailure {
  try {
    const request = validateRequest(input);
    if ('category' in request) return request;
    const results: EuropeanMarkToMarketScenarioResult[] = [];
    for (const scenario of request.scenarios) {
      const options: EuropeanMarkToMarketScenarioPayload['optionComponents'] = [];
      for (const leg of request.composition.legs) {
        const component = optionComponent(leg, scenario, request.contractVersion);
        if ('category' in component) return component;
        options.push(component);
      }
      results.push(scenarioResult(request, scenario, options, underlyingComponent(request, scenario)));
    }
    return results;
  } catch {
    return { category: 'INTERNAL', reasonCode: 'UNEXPECTED' };
  }
}
