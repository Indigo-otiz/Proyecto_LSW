import { CORE_IDS } from '../../../projects/frontend/options-ui/src/features/confluence/confluenceTypes';
import { baseRequest, bundleFixture, ASOF } from '../../../projects/frontend/options-ui/src/features/__tests__/helpers';

export const DEMO = Object.freeze({ label: 'SINTETICOS / PROVEEDORES SIMULADOS / NO OPERAR', synthetic: true, simulatedProviders: true, tradingEnabled: false, asOf: ASOF });
export { CORE_IDS, baseRequest, bundleFixture, ASOF };
export const selections = Array.from({ length: 127 }, (_, i) => {
  const enabled = CORE_IDS.filter((_, bit) => ((i + 1) & (1 << bit)) !== 0);
  return { label: enabled.join('+'), enabled };
});
export const uiSelections = [
  ...CORE_IDS.map(id => ({ label: id, enabled: [id] })),
  { label: 'TECNICO+INDICADORES', enabled: ['TECNICO', 'INDICADORES'] as typeof CORE_IDS[number][] },
  { label: 'LOS_SIETE', enabled: [...CORE_IDS] },
];
