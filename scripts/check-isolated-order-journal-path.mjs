#!/usr/bin/env node
// OJP-13 / tarea 4.3: el camino aislado del journal (rutas, grafo de inyección y ejecución) no alcanza `saveOrderIntent` ni
// `listOrderIntents` del gestor heredado, directa ni indirectamente. Recorre las importaciones desde una raíz de composición.
// No exige que el código ni las rutas heredadas desaparezcan de la rama: solo inspecciona lo alcanzable desde la raíz dada.
// Uso: node scripts/check-isolated-order-journal-path.mjs <archivo-raíz.ts> [...]   (código de salida 1 si hay violaciones)
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import ts from 'typescript';

const REPO_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
export const FORBIDDEN_MODULE = /(^|[\\/])persistence[\\/]dualDatabaseManager(\.[cm]?[jt]s)?$/;
export const FORBIDDEN_IDENTIFIERS = ['saveOrderIntent', 'listOrderIntents'];

function specifiersOf(source, sf) {
  const out = [];
  const visit = (n) => {
    if ((ts.isImportDeclaration(n) || ts.isExportDeclaration(n)) && n.moduleSpecifier && ts.isStringLiteral(n.moduleSpecifier)) out.push(n.moduleSpecifier.text);
    if (ts.isCallExpression(n) && n.arguments.length >= 1 && ts.isStringLiteralLike(n.arguments[0])) {
      if (n.expression.kind === ts.SyntaxKind.ImportKeyword || (ts.isIdentifier(n.expression) && n.expression.text === 'require')) out.push(n.arguments[0].text);
    }
    if (ts.isImportEqualsDeclaration(n) && ts.isExternalModuleReference(n.moduleReference) && ts.isStringLiteral(n.moduleReference.expression)) out.push(n.moduleReference.expression.text);
    ts.forEachChild(n, visit);
  };
  visit(sf);
  return out;
}

function identifiersOf(sf, names) {
  const hits = new Set();
  const visit = (n) => {
    if (ts.isIdentifier(n) && names.includes(n.text)) hits.add(n.text);
    if (ts.isStringLiteralLike(n) && names.includes(n.text)) hits.add(n.text);
    ts.forEachChild(n, visit);
  };
  visit(sf);
  return [...hits];
}

function resolveRelative(fromFile, spec) {
  const base = path.resolve(path.dirname(fromFile), spec);
  const stem = base.replace(/\.[cm]?js$/, '');
  const candidates = [base, `${stem}.ts`, `${stem}.mts`, `${base}.ts`, path.join(base, 'index.ts')];
  return candidates.find((c) => fs.existsSync(c) && fs.statSync(c).isFile()) ?? null;
}

/** @returns {{ files: string[], violations: Array<{ file: string, kind: string, detail: string, via: string[] }> }} */
export function inspectIsolatedPath(entries, { root = REPO_ROOT } = {}) {
  const rel = (f) => path.relative(root, f).split(path.sep).join('/');
  const seen = new Map(); // archivo -> cadena de importación hasta él
  const queue = [];
  const violations = [];
  for (const e of [].concat(entries)) {
    const abs = path.resolve(root, e);
    if (!fs.existsSync(abs)) { violations.push({ file: rel(abs), kind: 'unresolved', detail: 'raíz inexistente', via: [] }); continue; }
    seen.set(abs, [rel(abs)]); queue.push(abs);
  }
  while (queue.length > 0) {
    const file = queue.shift();
    const via = seen.get(file);
    if (FORBIDDEN_MODULE.test(file)) { violations.push({ file: rel(file), kind: 'import', detail: 'alcanza el gestor heredado', via }); continue; }
    const text = fs.readFileSync(file, 'utf8');
    const sf = ts.createSourceFile(file, text, ts.ScriptTarget.Latest, true);
    for (const id of identifiersOf(sf, FORBIDDEN_IDENTIFIERS)) violations.push({ file: rel(file), kind: 'identifier', detail: id, via });
    for (const spec of specifiersOf(text, sf)) {
      if (!spec.startsWith('.')) { if (FORBIDDEN_MODULE.test(spec)) violations.push({ file: rel(file), kind: 'import', detail: spec, via }); continue; } // paquetes: fuera del alcance
      const target = resolveRelative(file, spec);
      if (!target) { violations.push({ file: rel(file), kind: 'unresolved', detail: spec, via }); continue; } // fallo cerrado: lo que no se resuelve no se da por limpio
      if (!seen.has(target)) { seen.set(target, [...via, rel(target)]); queue.push(target); }
    }
  }
  return { files: [...seen.keys()].map(rel).sort(), violations };
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const entries = process.argv.slice(2);
  if (entries.length === 0) { console.error('Uso: node scripts/check-isolated-order-journal-path.mjs <archivo-raíz.ts> [...]'); process.exit(2); }
  const { files, violations } = inspectIsolatedPath(entries);
  if (violations.length === 0) { console.log(`Camino aislado: PASS (${files.length} archivos alcanzables, sin gestor heredado ni saveOrderIntent/listOrderIntents).`); process.exit(0); }
  for (const v of violations) console.error(`VIOLACIÓN [${v.kind}] ${v.file}: ${v.detail}\n    vía: ${v.via.join(' -> ')}`);
  process.exit(1);
}
