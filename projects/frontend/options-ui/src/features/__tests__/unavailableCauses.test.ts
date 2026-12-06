import { describe, expect, it } from 'vitest';
import { unavailableCauses } from '../screener/unavailableCauses';

const ev = (metric: string, observedValue: string | number, thresholdValue: string | number, interpretation: string, outcome?: 'PASS' | 'FAIL') =>
  ({ metric, observedValue, thresholdValue, interpretation, ...(outcome ? { outcome } : {}) });

describe('unavailableCauses', () => {
  it('extrae entradas inválidas y reglas ya incumplidas solo de la evidencia', () => {
    const r = unavailableCauses({
      status: 'UNAVAILABLE',
      evidence: [
        ev('EP-12.issue.account.cash', 'OPEN_ORDER_COMMITMENTS_NOT_NORMALIZED', 'required valid input', 'Hay órdenes abiertas sin normalizar'),
        ev('EP-10.majorSupport', 335, 'support', 'Strike bajo el soporte', 'FAIL'),
        ev('EP-04.dte', 40, '[30,45]', 'ok', 'PASS'),
      ],
    });
    expect(r.causes).toEqual(['account.cash: Hay órdenes abiertas sin normalizar (OPEN_ORDER_COMMITMENTS_NOT_NORMALIZED)']);
    expect(r.alreadyFailed).toEqual(['EP-10.majorSupport: observado 335, umbral support']);
  });
  it('no inventa causas: con otro estado o sin evidencia devuelve vacío', () => {
    expect(unavailableCauses({ status: 'PASS', evidence: [ev('EP-12.issue.x', 'A', 'b', 'c')] })).toEqual({ causes: [], alreadyFailed: [] });
    // FAIL concluyente: declara la evidencia faltante pero no repite las reglas incumplidas (ya son el resultado).
    expect(unavailableCauses({ status: 'FAIL', evidence: [ev('EP-12.issue.account', 'A', 'b', 'c'), ev('EP-10.x', 1, 2, 'FAIL', 'FAIL')] }).alreadyFailed).toEqual([]);
    expect(unavailableCauses({ status: 'UNAVAILABLE', evidence: [] })).toEqual({ causes: [], alreadyFailed: [] });
  });
});
