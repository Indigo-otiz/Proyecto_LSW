// Comparación de paridad entre las vistas públicas de ambos almacenes (misma semántica que la comprobación histórica DCI-08):
// aplana las vistas, nombra cada campo que difiere, exonera SOLO las rutas aprobadas y rompe la paridad si una ruta aprobada no existe.
// Las rutas se normalizan con `[]` en lugar del índice de un arreglo. Las diferencias aprobadas no se pasan a mano al comparador: las
// declara la prueba por motor, con su motivo, según las configuraciones aprobadas de los paquetes de `database/seeds`.
type Any = Record<string, any>;
const walk = (v: unknown, path: string, out: Map<string, unknown>): void => {
  if (Array.isArray(v)) { v.forEach((x, i) => walk(x, `${path}[${i}]`, out)); return; }
  if (v && typeof v === 'object') { for (const k of Object.keys(v as Any).sort()) walk((v as Any)[k], path ? `${path}.${k}` : k, out); return; }
  out.set(path, v);
};
const norm = (p: string): string => p.replaceAll(/\[\d+\]/g, '[]');
const flatten = (v: unknown): Map<string, unknown> => { const m = new Map<string, unknown>(); walk(v, '', m); return m; };

export interface ParityResult { equal: boolean; differences: Array<{ path: string; a: unknown; b: unknown }>; ignored: string[]; unknown: string[] }

export function compareViews(a: unknown, b: unknown, allowed: string[] = []): ParityResult {
  const fa = flatten(a), fb = flatten(b); const differences: ParityResult['differences'] = []; const ignored = new Set<string>();
  const known = new Set([...fa.keys(), ...fb.keys()].map(norm));
  for (const path of new Set([...fa.keys(), ...fb.keys()])) {
    if (fa.get(path) === fb.get(path) && fa.has(path) === fb.has(path)) continue;
    if (allowed.includes(norm(path))) { ignored.add(norm(path)); continue; }
    differences.push({ path: norm(path), a: fa.get(path), b: fb.get(path) });
  }
  const unknown = allowed.filter((p) => !known.has(p));
  return { equal: differences.length === 0 && unknown.length === 0, differences, ignored: [...ignored], unknown };
}

/** Lanza si la paridad falla, nombrando los campos que difieren y las rutas declaradas que no existen. */
export function assertParity(a: unknown, b: unknown, allowed: string[] = []): ParityResult {
  const r = compareViews(a, b, allowed);
  if (r.differences.length) throw new Error(`Paridad rota en: ${[...new Set(r.differences.map((d) => d.path))].join(', ')}`);
  if (r.unknown.length) throw new Error(`Diferencia declarada sobre una ruta que no existe en la vista: ${r.unknown.join(', ')}`);
  return r;
}
