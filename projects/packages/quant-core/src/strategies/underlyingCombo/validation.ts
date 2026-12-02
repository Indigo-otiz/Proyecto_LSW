import { CONTRACT_VERSION, type DomainFailure } from '@sixseven/contracts/common';
import { UnderlyingComboRequestSchema, type UnderlyingComboRequest } from '@sixseven/contracts/strategies';

/** Full revalidation at the boundary; a failure is global and never partial. */
export function validateRequest(input: unknown): UnderlyingComboRequest | DomainFailure {
  const parsed = UnderlyingComboRequestSchema.safeParse(input);
  if (!parsed.success) return { category: 'VALIDATION', reasonCode: 'INVALID_INPUT',
    details: { issues: parsed.error.issues.map(issue => ({ path: issue.path, code: issue.code })) } };
  if (parsed.data.contractVersion !== CONTRACT_VERSION) return { category: 'VALIDATION', reasonCode: 'UNSUPPORTED_CONTRACT_VERSION' };
  return parsed.data;
}
