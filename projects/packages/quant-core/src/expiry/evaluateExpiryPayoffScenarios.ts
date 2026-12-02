import { CONTRACT_VERSION, type DomainFailure } from '@sixseven/contracts/common';
import { ExpiryPayoffRequestSchema, type ExpiryPayoffRequest } from '@sixseven/contracts/strategies';
import { ExpiryScenarioResultSchema, type ExpiryScenarioResult } from '@sixseven/contracts/quant';
import { optionComponent, underlyingComponent } from './components.js';
import { scenarioResult } from './results.js';

/** Evaluate explicit terminal scenarios without pricing models or external state. */
export function evaluateExpiryPayoffScenarios(input: ExpiryPayoffRequest): ExpiryScenarioResult[] | DomainFailure {
  try {
    const parsed = ExpiryPayoffRequestSchema.safeParse(input);
    if (!parsed.success) return { category: 'VALIDATION', reasonCode: 'INVALID_INPUT',
      details: { issues: parsed.error.issues.map(issue => ({ path: issue.path, code: issue.code })) } };
    const request = parsed.data;
    if (request.contractVersion !== CONTRACT_VERSION)
      return { category: 'VALIDATION', reasonCode: 'UNSUPPORTED_CONTRACT_VERSION' };
    return request.scenarios.map(scenario => {
      const components = request.composition.legs.map(leg => optionComponent(leg, scenario.underlyingPrice));
      if (request.composition.underlyingPosition.availability === 'AVAILABLE')
        components.push(underlyingComponent(request.composition.underlyingPosition.value, scenario.underlyingPrice));
      return ExpiryScenarioResultSchema.parse(scenarioResult(request, scenario, components));
    });
  } catch {
    return { category: 'INTERNAL', reasonCode: 'UNEXPECTED' };
  }
}
