import { CONTRACT_VERSION, type DomainFailure } from '@sixseven/contracts/common';
import { SingleLegRequestSchema, type SingleLegRequest } from '@sixseven/contracts/strategies';

export function validateSingleLegRequest(input: unknown): SingleLegRequest | DomainFailure {
  const parsed = SingleLegRequestSchema.safeParse(input);
  if (!parsed.success) {
    return {
      category: 'VALIDATION',
      reasonCode: 'INVALID_INPUT',
      details: { issues: parsed.error.issues.map(i => ({ path: i.path, code: i.code })) },
    };
  }
  if (parsed.data.contractVersion !== CONTRACT_VERSION) {
    return { category: 'VALIDATION', reasonCode: 'UNSUPPORTED_CONTRACT_VERSION' };
  }
  return parsed.data;
}
