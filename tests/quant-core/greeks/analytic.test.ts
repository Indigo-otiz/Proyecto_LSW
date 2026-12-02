import { it } from 'vitest';
import { calculateEuropeanOptionGreeks } from '../../../projects/packages/quant-core/src/greeks/calculateEuropeanOptionGreeks.js';
import { greekReferences, metricNames, requestFor } from './fixtures.js';
import { computed, metricValue, expectClose, toleranceFor } from './assertions.js';

const taskFor = { delta: '4.1', gamma: '4.2', thetaPerDay: '4.3', vegaPerPercentagePoint: '4.4', rhoPerPercentagePoint: '4.5' } as const;
const cases = greekReferences.flatMap(row => metricNames.map(key => ({ ...row, key, task: taskFor[key] })));
it.each(cases)('V-BSG-$task independent $id $type $key', row => {
  const payload = computed(calculateEuropeanOptionGreeks(requestFor(row, row.type)));
  expectClose(metricValue(payload, row.key), row.expected[row.key], toleranceFor(row.id, row.type, row.key));
});
