import { it, expect, vi } from 'vitest';
import { CoreEvidenceSchema, type CoreEvaluationContext } from '@sixseven/contracts';
import * as domain from '../../../../projects/packages/quant-core/src/cores/index.js';
import * as technical from '../../../../projects/packages/quant-core/src/cores/tecnico/index.js';
import { technicalFixture, fundamentalContext, strategyFixture, value } from './fixtures.js';

const invalidIdentities: [string, Record<string, unknown>][] = [
  ['empty symbol', { symbol: '' }], ['blank symbol', { symbol: '  ' }],
  ['missing asOf', { asOf: undefined }], ['invalid asOf', { asOf: 'yesterday' }],
  ['missing evaluatedAt', { evaluatedAt: undefined }], ['invalid strategy', { strategy: 'UNKNOWN' }],
  ['empty timeframe', { timeframe: '' }], ['reversed cutoff', { evaluatedAt: '2026-10-25T00:00:00Z' }],
];
for (const kind of ['support', 'fundamental', 'trend'] as const) {
  it.each(invalidIdentities)('review identity '+kind+' %s returns INVALID_DATA with trace, never throws', async (_name, patch) => {
    const base = kind === 'support' ? technicalFixture()
      : kind === 'fundamental' ? fundamentalContext() : strategyFixture(true);
    const context = { ...base, ...patch } as CoreEvaluationContext;
    const projected = kind === 'support' ? domain.observeCspSupport(context, 345600)
      : kind === 'fundamental' ? await domain.observeFundamentalEligibility(context, 345600)
      : domain.observeCcTrend(context, undefined, 345600);
    expect(projected.observation).toMatchObject({ availability: 'UNAVAILABLE', reason: { code: 'INVALID_DATA' } });
    expect(projected.trace.length).toBeGreaterThan(0);
    for (const evidence of projected.trace) expect(CoreEvidenceSchema.safeParse(evidence).success).toBe(true);
    if (kind === 'support') expect(projected).toHaveProperty('analysis', null);
    if (kind === 'fundamental') expect(projected).toHaveProperty('result', null);
  });
}
it.each(['1D', '5Min', undefined])('review unsupported technical timeframe %s never escapes C03 identity errors', timeframe => {
  const projected = domain.observeCspSupport({ ...technicalFixture(), timeframe } as CoreEvaluationContext, 345600);
  expect(projected.observation).toMatchObject({ availability: 'UNAVAILABLE', reason: { code: 'INVALID_DATA' } });
  expect(projected.trace.length).toBeGreaterThan(0);
});
it('review missing last eligible closed bar has an explicit unavailable guard', () => {
  const context = technicalFixture();
  const complete = technical.analyzeTechnical(context);
  // Fault injection at the public C03 boundary; no C03 algorithm/fixture edited.
  value(context.technicalInput.history).bars = [];
  const spy = vi.spyOn(technical, 'analyzeTechnical').mockReturnValue(complete);
  try {
    const projected = domain.observeCspSupport(context, 345600);
    expect(projected.observation).toMatchObject({ availability: 'UNAVAILABLE', reason: { code: 'DEPENDENCY_UNAVAILABLE' } });
    expect(projected.trace.length).toBeGreaterThan(0);
  } finally { spy.mockRestore(); }
});
