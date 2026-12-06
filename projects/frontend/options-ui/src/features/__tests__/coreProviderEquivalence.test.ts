/**
 * Equivalencia del proveedor sin `coreConfig` (`v2-umbrales-editables-cores`, tarea 1.1): los resultados deben ser
 * idénticos a los grabados desde `main` (173b90d4). La referencia se grabó una vez
 * desde ese commit. `v2-evidencia-resultado-umbral` añade únicamente `outcome`, también en los JSON serializados
 * de OBS; la comparación estructural sin ese campo conserva los valores, umbrales y decisiones de la referencia.
 */
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, expect, it } from 'vitest';
import { baseRequest, d1bCcRequestHourly, d1bCspRequest } from './helpers';
import { strategyPropiaCore } from '@sixseven/quant-core/cores';
import { LocalCoreEvaluationProvider, type CoreEvaluationRequest } from '../confluence/coreProvider';

// El entorno jsdom no expone import.meta.url como file:; vitest se ejecuta desde la raíz del paquete options-ui.
const GOLDEN = resolve(process.cwd(), 'src/features/__tests__/coreProviderEquivalence.golden.json');

type Evidence = { metric: string; outcome?: string; thresholdValue?: unknown };
type Result = { coreId: string; version: string; strategy?: string; limitations: string[]; evidence: Evidence[] };
const ACCEPTANCE = /^EP-10\.willingToOwn(\.issue\.|$)|^EP-12\.issue\.account\.value\.willingToOwn$/;
const ACCEPTANCE_LIMITATION = /willingToOwn|aceptación de asignación CSP no forma parte/;
/** Rev. 7 ([D1-05]): en CC la tendencia pasa de declarada a automática; su evidencia y el estado que de ella depende cambian. */
const CC_TREND = /^(EP-10\.trend$|OBS\.CC\.|EP-12\.technical\.|EP-03\.technical\.|EP-12\.issue\.technical)/;
const CC_TREND_LIMITATION = /^technical/;
/**
 * Únicas diferencias autorizadas respecto de la referencia (sin regenerarla): `v2-integridad-estrategia-propia-cartera`
 * ([EP-16]) sube ESTRATEGIA_PROPIA a 1.1.0 y la aceptación del usuario viaja como observación propia, lo que añade su
 * procedencia (`EP-12.declaration.*`, `EP-03.declaration.ageSeconds`). Rev. 6 ([EP-10]/[EP-11], 1.2.0): la aceptación
 * CSP es condición de la orden, informativa y sin `outcome`; se compara aparte y se excluye en ambos lados. Las reglas
 * financieras, sus valores y los demás cores deben seguir idénticos a la referencia.
 */
function withAuthorizedStrategyChanges(results: Result[]): Result[] {
  return results.map((r) => {
    if (r.coreId !== 'ESTRATEGIA_PROPIA') return r;
    expect(r.version).toBe(strategyPropiaCore.version);
    expect(r.version).toBe('1.3.0');
    if (r.strategy === 'CASH_SECURED_PUT') {
      const acceptance = r.evidence.find((e) => e.metric === 'EP-10.willingToOwn');
      expect(acceptance && 'outcome' in acceptance).toBe(false);
      expect(acceptance?.thresholdValue).toBe('ORDER_CONFIRMATION');
    }
    return withoutAcceptance({ ...r, version: '1.0.0', evidence: r.evidence.filter((e) => !/^EP-(12|03)\.declaration\./.test(e.metric)) });
  }).map(withoutCcTrendTraces);
}
function withoutAcceptance(r: Result): Result {
  const out = { ...r, evidence: r.evidence.filter((e) => !ACCEPTANCE.test(e.metric)), limitations: r.limitations.filter((l) => !ACCEPTANCE_LIMITATION.test(l)) };
  if (r.strategy !== 'COVERED_CALL') return out;
  // Las demás reglas CC (DTE, Delta, OTM, costo, acciones, prima y rendimiento) se siguen comparando con la referencia.
  const { status: _s, score: _sc, confidence: _c, signal: _g, explanation: _e, ...rest } = out as Result & Record<string, unknown>;
  return { ...rest, evidence: out.evidence.filter((e) => !CC_TREND.test(e.metric)), limitations: out.limitations.filter((l) => !CC_TREND_LIMITATION.test(l)) } as Result;
}
/**
 * Rev. 7: la observación de tendencia CC añade, como en CSP, trazas auxiliares `OBS.CC.*` (no votan) a la evidencia de
 * todos los cores, y ESTRATEGIA_PROPIA recibe antes la traza `D1.CLOSED_BARS`. Estado, puntuación y reglas de los demás
 * cores se siguen comparando íntegros.
 */
function withoutCcTrendTraces(r: Result): Result {
  if (r.strategy !== 'COVERED_CALL') return r;
  const own = r.coreId === 'ESTRATEGIA_PROPIA';
  return { ...r, evidence: r.evidence.filter((e) => !/^OBS\.CC\./.test(e.metric) && !(own && e.metric === 'D1.CLOSED_BARS')) };
}
/** La referencia sin la regla de aceptación: el estado puede cambiar solo si esa regla era la única causa. */
function referenceWithoutAcceptance(results: Result[]): Result[] {
  return results.map((r) => withoutCcTrendTraces(r.coreId === 'ESTRATEGIA_PROPIA' ? withoutAcceptance(r) : r));
}

const CASES: Record<string, () => CoreEvaluationRequest> = {
  base: () => baseRequest(),
  'base CC': () => baseRequest({ strategy: 'COVERED_CALL' }),
  'D1-b CSP': () => d1bCspRequest(),
  'D1-b CC': () => d1bCcRequestHourly(), // la referencia se grabó con velas horarias
};

describe('coreProvider sin coreConfig idéntico a la referencia', () => {
  it('reproduce los resultados grabados', async () => {
    const provider = new LocalCoreEvaluationProvider();
    const actual: Record<string, unknown> = {};
    for (const [name, make] of Object.entries(CASES)) {
      actual[name] = withAuthorizedStrategyChanges(JSON.parse(JSON.stringify(await provider.evaluate(make()))) as Result[]);
    }
    const golden = JSON.parse(readFileSync(GOLDEN, 'utf8')) as Record<string, unknown>;
    expect(Object.keys(actual).sort()).toEqual(Object.keys(golden).sort());
    for (const name of Object.keys(CASES)) expect(actual[name], name).toEqual(referenceWithoutAcceptance(golden[name] as Result[]));
  });
});
