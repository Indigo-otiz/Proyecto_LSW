import { describe, expect, it } from 'vitest';
import { unavailable } from '@sixseven/contracts/common';
import * as strategies from '@sixseven/contracts/strategies';
import { PnlRequestSchema, UnderlyingComboRequestSchema, StrategyDescriptorSchema, StrategyResultSchema } from '@sixseven/contracts/strategies';
import { rawRequest, references, mtm, terminal } from './quant-core/underlyingCombo/fixtures.js';

const covered = references[0]!.spec;

describe('UCS-01/02/03/16: F2 request contract', () => {
  it('UCS-01: accepts a mixed-mode request for each F2 kind and exposes the schema publicly', () => {
    expect(strategies.UnderlyingComboRequestSchema).toBe(UnderlyingComboRequestSchema);
    for (const { spec } of references) {
      const raw = rawRequest({ ...spec, mtm: [{ price: 52 }] });
      expect(UnderlyingComboRequestSchema.safeParse(raw).success).toBe(true);
    }
  });

  it('UCS-02: F1 kinds are rejected by the F2 schema yet remain valid for the general PnlRequest', () => {
    const single = rawRequest({ kind: 'SHORT_CALL', legs: [{ type: 'CALL', side: 'SHORT', strike: 55, premium: 2 }] });
    const { fundingContext, ...general } = single;
    expect(UnderlyingComboRequestSchema.safeParse(single).success).toBe(false);
    expect(PnlRequestSchema.safeParse(general).success).toBe(true);
    expect(fundingContext).toBeDefined();
  });

  it('UCS-03: duplicate ids, a missing fundingContext, pending entries and extra keys are rejected', () => {
    const duplicate = rawRequest(covered); duplicate.scenarios = [terminal(60, 1), mtm(52, 1)];
    const funding = rawRequest(covered); delete funding.fundingContext;
    const pending = rawRequest(covered); pending.composition.legs[0].entryPremiumPerUnit = unavailable('NOT_PROVIDED');
    const extra = { ...rawRequest(covered), margin: 1 };
    for (const raw of [duplicate, funding, pending, extra]) expect(UnderlyingComboRequestSchema.safeParse(raw).success).toBe(false);
  });

  it('UCS-03: explicit zero premium, cost basis and fees are valid', () => {
    const raw = rawRequest({ ...covered, fees: 0 });
    raw.composition.legs[0].entryPremiumPerUnit = { availability: 'AVAILABLE', value: 0, reason: null };
    expect(UnderlyingComboRequestSchema.safeParse(raw).success).toBe(true);
  });

  it('UCS-01-B: general contracts keep accepting their previous shapes', () => {
    const { fundingContext: _funding, ...general } = rawRequest(covered);
    expect(PnlRequestSchema.safeParse(general).success).toBe(true);
    expect(StrategyResultSchema.safeParse({ context: { inputId: rawRequest(covered).inputId, inputRef: { kind: 'STRATEGY_COMPOSITION', id: rawRequest(covered).composition.compositionId },
      instrument: { underlyingSymbol: 'SPY' }, valuationAt: '2026-06-01T00:00:00.000Z', currency: 'USD', contractVersion: '1.0.0',
      calculationProvenance: { kind: 'NONE', reason: 'NOT_IMPLEMENTED' } }, result: unavailable('NOT_IMPLEMENTED') }).success).toBe(true);
  });

  it('UCS-16: the catalog schema accepts both PLANNED and IMPLEMENTED states', () => {
    const base = { kind: 'COLLAR', phase: 'F2', version: '1.0.0', pattern: 'x' };
    expect(StrategyDescriptorSchema.safeParse({ ...base, status: 'PLANNED', financialEvaluation: 'NOT_IMPLEMENTED' }).success).toBe(true);
    expect(StrategyDescriptorSchema.safeParse({ ...base, status: 'IMPLEMENTED', financialEvaluation: 'IMPLEMENTED' }).success).toBe(true);
    expect(StrategyDescriptorSchema.safeParse({ ...base, status: 'DONE', financialEvaluation: 'IMPLEMENTED' }).success).toBe(false);
  });
});
