import { z } from 'zod';
import { PnlRequestSchema } from './pnlRequest.js';
import { FundingContextSchema } from './positions.js';
import { ExpiryPayoffRequestSchema } from './expiryPayoffRequest.js';
import { EuropeanMarkToMarketRequestSchema } from './europeanMarkToMarketRequest.js';

export const UNDERLYING_COMBO_KINDS = ['COVERED_CALL', 'CASH_SECURED_PUT', 'PROTECTIVE_PUT', 'COLLAR'] as const;

/**
 * F2 request: a PnlRequest restricted to the four F2 kinds, mixing terminal and
 * mark-to-market scenarios, plus the separate funding context (never part of P&L).
 */
export const UnderlyingComboRequestSchema = PnlRequestSchema.safeExtend({ fundingContext: FundingContextSchema })
  .superRefine((input, ctx) => {
    const issue = (path: (string | number)[], message: string) => ctx.addIssue({ code: 'custom', path, message });
    if (!(UNDERLYING_COMBO_KINDS as readonly string[]).includes(input.composition.kind))
      issue(['composition', 'kind'], 'F2 requires COVERED_CALL, CASH_SECURED_PUT, PROTECTIVE_PUT or COLLAR');
    const expiry = input.composition.legs[0]?.contract.expirationAt;
    if (!expiry) issue(['composition', 'legs'], 'At least one option leg is required');
    else {
      input.composition.legs.forEach((leg, index) => {
        if (leg.contract.expirationAt !== expiry)
          issue(['composition', 'legs', index, 'contract', 'expirationAt'], 'A common UTC expiration is required');
      });
      if (Date.parse(input.valuationAt) > Date.parse(expiry)) issue(['valuationAt'], 'Valuation cannot follow expiration');
    }
    if (input.fees.currency !== input.composition.currency) issue(['fees', 'currency'], 'Currency mismatch');
    const reserved = input.fundingContext.reservedCash;
    if (reserved.availability === 'AVAILABLE' && reserved.value.currency !== input.composition.currency)
      issue(['fundingContext', 'reservedCash', 'value', 'currency'], 'Currency mismatch');
    const ids = new Set<string>();
    input.scenarios.forEach((scenario, index) => {
      if (ids.has(scenario.scenarioId)) issue(['scenarios', index, 'scenarioId'], 'Duplicate scenarioId');
      ids.add(scenario.scenarioId);
    });
    // Scenario-level rules live in the delegated engines' request schemas; reuse them
    // per mode so the F2 boundary rejects exactly what each engine would reject.
    const base = { inputId: input.inputId, composition: input.composition, valuationAt: input.valuationAt,
      fees: input.fees, contractVersion: input.contractVersion };
    for (const [mode, schema] of [['EXPIRY_PAYOFF', ExpiryPayoffRequestSchema], ['MARK_TO_MARKET', EuropeanMarkToMarketRequestSchema]] as const) {
      const indexes = input.scenarios.flatMap((s, i) => (s.valuationMode === mode ? [i] : []));
      if (!indexes.length) continue;
      const parsed = schema.safeParse({ ...base, scenarios: indexes.map(i => input.scenarios[i]) });
      if (parsed.success) continue;
      for (const found of parsed.error.issues) {
        const [head, local, ...rest] = found.path;
        if (head === 'scenarios' && typeof local === 'number') { if (rest.at(-1) !== 'scenarioId') issue(['scenarios', indexes[local] as number, ...(rest as (string | number)[])], found.message); }
        else if (head !== 'composition' && head !== 'valuationAt' && head !== 'fees') issue(found.path as (string | number)[], found.message);
      }
    }
  });
export type UnderlyingComboRequest = z.infer<typeof UnderlyingComboRequestSchema>;
