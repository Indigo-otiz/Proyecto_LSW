import { CONTRACT_VERSION, type DomainFailure } from '@sixseven/contracts/common';
import { PricingRequestSchema, type PricingRequest } from '@sixseven/contracts/quant';

const safePath = (path: readonly PropertyKey[]): (string | number)[] => path.filter((part): part is string | number =>
  typeof part === 'string' ? /^[A-Za-z_][A-Za-z0-9_-]{0,63}$/.test(part)
    : typeof part === 'number' && Number.isSafeInteger(part) && part >= 0);
const detail = (path: (string | number)[], code: string) => ({ path, code, message: 'Campo inválido.' });

/** Internal boundary: reuse the approved schema/UTC/ACT365F transform. */
export function validatePricingRequest(input: unknown): PricingRequest | DomainFailure {
  const parsed = PricingRequestSchema.safeParse(input);
  if (!parsed.success) return {
    category: 'VALIDATION', reasonCode: 'INVALID_INPUT',
    details: parsed.error.issues.map(issue => detail(safePath(issue.path),
      issue.code === 'invalid_type' ? 'INVALID_TYPE'
        : issue.code === 'unrecognized_keys' ? 'UNRECOGNIZED_FIELD'
          : issue.code === 'custom' ? 'INVALID_STRUCTURE' : 'INVALID_VALUE')),
  };
  if (parsed.data.contractVersion !== CONTRACT_VERSION) return {
    category: 'VALIDATION', reasonCode: 'UNSUPPORTED_CONTRACT_VERSION',
    details: [detail(['contractVersion'], 'INVALID_VALUE')],
  };
  // Model-local restriction: the shared schema still permits spot=0.
  if (parsed.data.valuation.spot <= 0) return {
    category: 'VALIDATION', reasonCode: 'INVALID_INPUT',
    details: [detail(['valuation', 'spot'], 'INVALID_VALUE')],
  };
  return parsed.data;
}
