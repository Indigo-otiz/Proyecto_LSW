// Tarea 4.3 / OJP-13: comprobación estática del camino aislado. Positivo con la raíz de pruebas de C; negativos con la raíz real
// del grafo heredado (bootstrapV2, OrderIntentService) y con grafos sintéticos que alcanzan el gestor de forma indirecta.
import { afterAll, describe, expect, it } from 'vitest';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
// @ts-expect-error módulo .mjs sin tipos
import { inspectIsolatedPath } from '../../scripts/check-isolated-order-journal-path.mjs';

type Result = { files: string[]; violations: Array<{ file: string; kind: string; detail: string; via: string[] }> };
const run = (entry: string | string[], root?: string): Result => inspectIsolatedPath(entry, root ? { root } : undefined);

describe('camino aislado de C (raíz de composición de pruebas)', () => {
  it('no alcanza el gestor heredado ni saveOrderIntent/listOrderIntents', () => {
    const r = run('tests/journal/isolatedCompositionRoot.ts');
    expect(r.violations).toEqual([]);
    expect(r.files).toEqual(expect.arrayContaining([
      'tests/journal/isolatedCompositionRoot.ts',
      'projects/rest-api/options_api/src/journal/orderIntentRepositoryAdapter.ts',
      'projects/rest-api/options_api/src/journal/postgresOrderJournal.ts',
      'projects/rest-api/options_api/src/journal/mongoOrderJournal.ts',
    ]));
    expect(r.files.some((f) => /dualDatabaseManager|bootstrapV2|orderIntentService|orderExecutionService/.test(f))).toBe(false);
  });
  it('el índice del journal tampoco lo alcanza', () => {
    expect(run('projects/rest-api/options_api/src/journal/index.ts').violations).toEqual([]);
  });
});

describe('el grafo heredado SÍ lo alcanza (la comprobación detecta lo real)', () => {
  it('bootstrapV2.ts alcanza el gestor y saveOrderIntent/listOrderIntents', () => {
    const r = run('projects/rest-api/options_api/src/bootstrapV2.ts');
    expect(r.violations.some((v) => v.kind === 'import' && /gestor heredado/.test(v.detail))).toBe(true);
    expect(r.violations.some((v) => v.kind === 'identifier' && ['saveOrderIntent', 'listOrderIntents'].includes(v.detail))).toBe(true);
  });
  it('orderIntentService.ts referencia saveOrderIntent: un servicio de D con esa llamada no es camino aislado', () => {
    const r = run('projects/rest-api/options_api/src/services/f2a/orderIntentService.ts');
    expect(r.violations.some((v) => v.detail === 'saveOrderIntent')).toBe(true);
  });
});

describe('grafos sintéticos', () => {
  const dir = mkdtempSync(join(tmpdir(), 'journal-path-'));
  const w = (rel: string, body: string) => { const f = join(dir, rel); mkdirSync(join(f, '..'), { recursive: true }); writeFileSync(f, body); };
  afterAll(() => rmSync(dir, { recursive: true, force: true }));

  it('detecta el gestor alcanzado de forma INDIRECTA (tres saltos) y muestra la cadena', () => {
    w('persistence/dualDatabaseManager.ts', 'export class DualDatabaseManager { saveOrderIntent() {} }');
    w('a/root.ts', "import { b } from './b.js'; export const r = b;");
    w('a/b.ts', "import { c } from '../c/c.js'; export const b = c;");
    w('c/c.ts', "import { DualDatabaseManager } from '../persistence/dualDatabaseManager.js'; export const c = DualDatabaseManager;");
    const r = run('a/root.ts', dir);
    expect(r.violations.some((v) => v.kind === 'import')).toBe(true);
    expect(r.violations.find((v) => v.kind === 'import')?.via).toEqual(['a/root.ts', 'a/b.ts', 'c/c.ts', 'persistence/dualDatabaseManager.ts']);
  });
  it('detecta una referencia a saveOrderIntent sin importar el gestor (por cualquier objeto)', () => {
    w('d/root.ts', "import { x } from './x.js'; export const r = x;");
    w('d/x.ts', 'export const x = (m: any) => m.getInstance().listOrderIntents();');
    const r = run('d/root.ts', dir);
    expect(r.violations).toEqual([expect.objectContaining({ kind: 'identifier', detail: 'listOrderIntents', file: 'd/x.ts' })]);
  });
  it('detecta importaciones dinámicas, reexportaciones y require', () => {
    w('e/root.ts', "export * from './re.js'; export const lazy = () => import('./lazy.js');");
    w('e/re.ts', "const m = require('../persistence/dualDatabaseManager'); export default m;");
    w('e/lazy.ts', "export const saveOrderIntent = 1;");
    const kinds = run('e/root.ts', dir).violations.map((v) => `${v.kind}:${v.file}`).sort();
    expect(kinds).toEqual(['identifier:e/lazy.ts', 'import:persistence/dualDatabaseManager.ts']);
  });
  it('una importación relativa que no se resuelve es violación (falla cerrado)', () => {
    w('f/root.ts', "import './no-existe.js';");
    expect(run('f/root.ts', dir).violations).toEqual([expect.objectContaining({ kind: 'unresolved', detail: './no-existe.js' })]);
  });
  it('una raíz inexistente es violación y un grafo limpio no tiene ninguna', () => {
    expect(run('no/existe.ts', dir).violations).toHaveLength(1);
    w('g/root.ts', "import { v } from './v.js'; export const r = v;");
    w('g/v.ts', 'export const v = 1;');
    expect(run('g/root.ts', dir).violations).toEqual([]);
  });
  it('no confunde un identificador parecido ni sigue paquetes externos', () => {
    w('h/root.ts', "import { z } from 'zod'; export const saveOrderIntentOld = z; export const listOrderIntentsX = 1;");
    expect(run('h/root.ts', dir).violations).toEqual([]);
  });
});
