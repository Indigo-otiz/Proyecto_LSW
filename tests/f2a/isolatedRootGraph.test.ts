import { describe, expect, it } from 'vitest';
import { execFileSync, spawnSync } from 'node:child_process';
// @ts-expect-error: script de C (solo lectura), módulo ESM sin tipos
import { inspectIsolatedPath } from '../../scripts/check-isolated-order-journal-path.mjs';

// OJP-13 / ISO-01 (v2-s3-journal-aislado): el grafo REAL de producción del modo aislado no alcanza el gestor heredado.
// El script es de C y no se modifica; aquí solo se ejecuta contra la raíz de D, con controles negativos para no ser vacuo.
const SRC = 'projects/rest-api/options_api/src';
const ROOT = `${SRC}/services/f2a/isolated/isolatedOrdersRoot.ts`;
type Violation = { file: string; kind: string; detail: string; via: string[] };

describe('OJP-13: raíz real del modo aislado', () => {
  it('0 violaciones y 0 importaciones sin resolver desde isolatedOrdersRoot.ts', () => {
    const { files, violations } = inspectIsolatedPath([ROOT]) as { files: string[]; violations: Violation[] };
    expect(violations, JSON.stringify(violations, null, 1)).toEqual([]);
    expect(violations.filter((v) => v.kind === 'unresolved')).toHaveLength(0);
    // no vacuo: el recorrido alcanza el núcleo, las reglas puras, el controlador, el adaptador del journal y los servicios
    for (const f of ['services/f2a/orderIntentCore.ts', 'services/f2a/cashRules.ts', 'services/f2a/orderExecutionService.ts', 'controllers/f2a/orderIntentController.ts', 'journal/orderIntentRepositoryAdapter.ts', 'services/f2a/isolated/failClosedCashPort.ts'])
      expect(files, f).toContain(`${SRC}/${f}`);
    expect(files.filter((f) => /persistence\//.test(f))).toEqual([]);
    expect(files).not.toContain(`${SRC}/services/f2a/orderIntentService.ts`);
    expect(files).not.toContain(`${SRC}/services/f2a/cashService.ts`);
    expect(files).not.toContain(`${SRC}/bootstrapV2.ts`);
  });

  it('el CLI de C sobre la misma raíz termina en 0', () => {
    const out = execFileSync(process.execPath, ['scripts/check-isolated-order-journal-path.mjs', ROOT], { encoding: 'utf8' });
    expect(out).toMatch(/PASS/);
  });

  it('controles negativos: los módulos heredados SÍ alcanzan el gestor (el verificador no es vacuo)', () => {
    for (const legacy of ['services/f2a/orderIntentService.ts', 'services/f2a/cashService.ts', 'bootstrapV2.ts']) {
      const { violations } = inspectIsolatedPath([`${SRC}/${legacy}`]) as { violations: Violation[] };
      expect(violations.length, legacy).toBeGreaterThan(0);
    }
    const run = spawnSync(process.execPath, ['scripts/check-isolated-order-journal-path.mjs', `${SRC}/services/f2a/orderIntentService.ts`], { encoding: 'utf8' });
    expect(run.status).toBe(1);
  });

  it('el núcleo y el servicio de ejecución, por separado, tampoco alcanzan el gestor', () => {
    for (const f of ['services/f2a/orderIntentCore.ts', 'services/f2a/orderExecutionService.ts', 'services/f2a/cashRules.ts', 'controllers/f2a/orderIntentController.ts']) {
      const { violations } = inspectIsolatedPath([`${SRC}/${f}`]) as { violations: Violation[] };
      expect(violations, f).toEqual([]);
    }
  });
});
