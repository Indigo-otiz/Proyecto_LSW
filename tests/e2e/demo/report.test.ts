import { expect, it } from 'vitest';
// @ts-expect-error script .mjs sin tipos
import { summarize } from '../../../scripts/demo-v2.mjs';
it('el reporte conserva FAIL/SKIP/TODO y no transforma un exit fallido en éxito', () => {
  const cases = ['passed', 'failed', 'pending', 'todo'].map(status => ({ name: 'SYNTHETIC_CASE', status }));
  expect(summarize(0, cases)).toMatchObject({ passed: 1, failed: 1, skipped: 1, todo: 1, ok: false });
  expect(summarize(1, [{ name: 'SYNTHETIC_CASE', status: 'passed' }]).ok).toBe(false);
  expect(summarize(0, [{ name: 'SYNTHETIC_CASE', status: 'unknown' }]).ok).toBe(false);
  expect(summarize(0, [{ name: '[LIMITACION ACTUAL H1]', status: 'passed' }])).toMatchObject({ limitationPasses: 1, regressionPasses: 0, passed: 1 });
  expect(summarize(0, [{ name: '[REGRESION #103 H1/H2] x', status: 'passed' }, { name: '[REGRESION #103 H3] y', status: 'pending' }])).toMatchObject({ regressionPasses: 1, limitationPasses: 0, skipped: 1 });
});
