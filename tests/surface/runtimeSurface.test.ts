// S1 (RV-16): la superficie pública EN EJECUCIÓN (rutas HTTP del router real y exports de los módulos compilados) coincide con el fixture
// versionado, derivado UNA vez de la base congelada 67da0c88 (no de esta copia). Requiere los compilados (npm run build / build-alpaca-evidence).
import { describe, expect, it } from 'vitest';
import fs from 'node:fs';
// @ts-expect-error módulo .mjs sin tipos
import { DEFAULT_FIXTURE, collectRuntimeSurface, diffSurface } from '../../scripts/surface/runtime-surface.mjs';

type Surface = { format: number; routes: string[]; exports: Record<string, string[]> };
const fixture: Surface = JSON.parse(fs.readFileSync(DEFAULT_FIXTURE, 'utf8'));
const clone = (s: Surface): Surface => JSON.parse(JSON.stringify(s));

describe('S1: superficie en ejecución', () => {
  it('el fixture procede de la base congelada y no está vacío', () => {
    expect(fixture.format).toBe(1);
    expect(fixture.routes.length).toBeGreaterThan(50);
    expect(Object.keys(fixture.exports).length).toBeGreaterThan(300);
    expect(fixture.routes).toContain('GET /api/v1/health');
  });

  it('las rutas y los exports del compilado coinciden con el fixture', async () => {
    const actual: Surface = await collectRuntimeSurface();
    expect(diffSurface(fixture, actual)).toEqual([]);
    expect(actual.routes).toEqual(fixture.routes);
  }, 120000);

  it('control negativo: una ruta añadida o retirada se detecta nombrándola', async () => {
    const actual: Surface = await collectRuntimeSurface();
    const withExtra = clone(actual); withExtra.routes.push('GET /api/v2/ruta-nueva');
    expect(diffSurface(fixture, withExtra)).toEqual(['ruta añadida: GET /api/v2/ruta-nueva']);
    const removed = clone(actual); const gone = removed.routes.pop()!;
    expect(diffSurface(fixture, removed)).toEqual([`ruta retirada: ${gone}`]);
  }, 120000);

  it('control negativo: un export o un módulo añadido o retirado se detecta nombrándolo', async () => {
    const actual: Surface = await collectRuntimeSurface();
    const [mod, names] = Object.entries(actual.exports).find(([, n]) => n.length > 0)!;
    const added = clone(actual); added.exports[mod].push('exportNuevo');
    expect(diffSurface(fixture, added)).toEqual([`export de ${mod} añadido: exportNuevo`]);
    const removed = clone(actual); removed.exports[mod] = names.slice(1);
    expect(diffSurface(fixture, removed)).toEqual([`export de ${mod} retirado: ${names[0]}`]);
    const newModule = clone(actual); newModule.exports['projects/x/dist/nuevo.js'] = [];
    expect(diffSurface(fixture, newModule)).toEqual(['módulo añadido: projects/x/dist/nuevo.js']);
    const droppedModule = clone(actual); delete droppedModule.exports[mod];
    expect(diffSurface(fixture, droppedModule)).toEqual([`módulo retirado: ${mod}`]);
  }, 120000);
});
