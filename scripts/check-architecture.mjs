import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import ts from 'typescript';

export const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
export const boundaries=JSON.parse(fs.readFileSync(path.join(root,'scripts/validation-boundaries.json'),'utf8'));
const norm = (p) => p.replaceAll('\\', '/');
const workspaceDefinitions = boundaries.workspaces.map((dir) => ({
  dir, manifest: JSON.parse(fs.readFileSync(path.join(root, dir, 'package.json'), 'utf8'))
}));
const canonical = (file) => norm(path.relative(root, path.resolve(root, file)));
const ownerOf = (file) => workspaceDefinitions.find((w) => file === w.dir || file.startsWith(w.dir + '/'));
function publicTarget(workspace, specifier) {
  const subpath = specifier === workspace.manifest.name ? '.' : '.' + specifier.slice(workspace.manifest.name.length);
  const entries = workspace.manifest.exports ?? {};
  let entry = entries[subpath], replacement;
  if (!entry) for (const [pattern, value] of Object.entries(entries)) {
    const star = pattern.indexOf('*');
    if (star >= 0 && subpath.startsWith(pattern.slice(0, star)) && subpath.endsWith(pattern.slice(star + 1))) {
      replacement = subpath.slice(star, subpath.length - (pattern.length - star - 1));entry = value;break;
    }
  }
  let target = typeof entry === 'string' ? entry : entry?.import ?? entry?.default;
  if (typeof target !== 'string') return undefined;
  if (replacement !== undefined) target = target.replaceAll('*', replacement);
  const source = canonical(path.join(workspace.dir, target)).replace('/dist/', '/src/').replace(/\.js$/, '.ts');
  return fs.existsSync(path.join(root, source)) ? source : undefined;
}
export function inspectGraph(nodes) {
  const issues = [];
  const byFile = new Map(nodes.map((n) => [canonical(n.file), n]));
  const edges = new Map();
  for (const node of nodes) {
    const file = canonical(node.file);
    const imports = node.imports ?? [];
    const outgoing = [];
    for (const specifier of imports) {
      const workspace = workspaceDefinitions.find((w) => specifier === w.manifest.name || specifier.startsWith(w.manifest.name + '/'));
      if (specifier.includes('Viejo') || specifier.includes('rest-api') && file.includes('/packages/')) issues.push(`${file}: dependency outside its boundary`);
      if (file.includes('/contracts/') && !specifier.startsWith('.') && specifier !== 'zod') issues.push(`${file}: contracts external dependency ${specifier}`);
      if (file.includes('/quant-core/') && !specifier.startsWith('.') && workspace?.manifest.name !== '@sixseven/contracts') issues.push(`${file}: quant dependency ${specifier}`);
      if (/\/(routes|controllers)\//.test(file) && /database|persistence|repositories|models|adapters|quant-core/.test(specifier)) issues.push(`${file}: transport depends on infrastructure/calculation`);
      if (file.includes('/routes/') && specifier.includes('services')) issues.push(`${file}: route skips controller`);
      if (file.includes('/contracts/src/quant/') && specifier.includes('strategies')) issues.push(`${file}: quant-to-strategies cycle boundary`);
      if (file.includes('/contracts/src/common/') && specifier.startsWith('..')) issues.push(`${file}: common must be independent`);
      let target;
      if (specifier.startsWith('.') || path.isAbsolute(specifier)) {
        target = canonical(path.isAbsolute(specifier) ? specifier : path.join(path.dirname(file), specifier)).replace(/\.js$/, '.ts');
        const sourceOwner = ownerOf(file), targetOwner = ownerOf(target);
        if (sourceOwner && targetOwner && sourceOwner !== targetOwner) issues.push(`${file}: internal cross-workspace import ${target}; use public exports`);
      } else if (workspace) {
        target = publicTarget(workspace, specifier);
        if (!target) issues.push(`${file}: workspace subpath is not a usable public export: ${specifier}`);
      }
      if (target && byFile.has(target)) outgoing.push(target);
    }
    if (/\/(contracts|quant-core)\//.test(file) && /\bprocess\s*\.\s*env|\bDate\s*\.\s*now|\bMath\s*\.\s*random|\bfetch\s*\(/.test(node.code ?? '')) issues.push(`${file}: impure operation`);
    issues.push(...inspectOperations(file,node.code??''));
    edges.set(file, outgoing);
  }
  const active = new Set(), visited = new Set();
  function visit(file) {
    if (active.has(file)) { issues.push(`cycle: ${file}`); return; }
    if (visited.has(file)) return;
    active.add(file);
    for (const target of edges.get(file) ?? []) visit(target);
    active.delete(file); visited.add(file);
  }
  for (const file of edges.keys()) visit(file);
  return issues;
}
function list(dir) {
  return fs.readdirSync(dir, { withFileTypes: true }).flatMap((e) => e.isDirectory() ? list(path.join(dir, e.name)) : /\.tsx?$/.test(e.name) ? [path.join(dir, e.name)] : []);
}
export function inspectOperations(sourceFile,code){
 const file=canonical(sourceFile),issues=[];
 const ast=ts.createSourceFile(file,code,ts.ScriptTarget.Latest,true,file.endsWith('.tsx')?ts.ScriptKind.TSX:ts.ScriptKind.TS);
 const pure=/^projects\/packages\/(contracts|quant-core)\/src\//.test(file);
 const approvedMath=boundaries.quantMathModules.includes(file)||/^projects\/packages\/quant-core\/src\/cores\/.+\.ts$/.test(file);
 function member(n){
  if(ts.isPropertyAccessExpression(n))return {object:n.expression.getText(ast),key:n.name.text};
  if(ts.isElementAccessExpression(n)&&n.argumentExpression&&ts.isStringLiteral(n.argumentExpression))return {object:n.expression.getText(ast),key:n.argumentExpression.text};
 }
 function visit(n){
  const property=member(n);
  if(property?.key==='env'&&['process','globalThis.process'].includes(property.object)&&file!=='projects/rest-api/options_api/src/config/envLoader.ts')issues.push(`${file}: environment read outside loader`);
  if(ts.isCallExpression(n)){
   const call=member(n.expression),name=ts.isIdentifier(n.expression)?n.expression.text:call?.key;
   if(['fetch','fetchFn','fetcher'].includes(name)&&!boundaries.httpModules.includes(file))issues.push(`${file}: HTTP outside approved transport/service`);
   if(call?.object==='Math'&&['exp','log','log10','sqrt'].includes(call.key)&&!approvedMath)issues.push(`${file}: mathematics outside approved Quant Core module`);
   if(pure&&(call?.object==='Date'&&call.key==='now'||call?.object==='Math'&&call.key==='random'))issues.push(`${file}: implicit clock/random in pure package`);
  }
  if(ts.isNewExpression(n)){
   const name=n.expression.getText(ast).split('.').at(-1);
   if(name==='WebSocket')issues.push(`${file}: WebSocket construction not approved`);
   if(['MongoClient','Pool'].includes(name)&&!boundaries.databaseClientModules.includes(file))issues.push(`${file}: client construction outside persistence`);
   if(pure&&name==='Date'&&(!n.arguments||n.arguments.length===0))issues.push(`${file}: implicit clock in pure package`);
  }
  ts.forEachChild(n,visit);
 }
 visit(ast);return issues;
}
export function inspectSource(file,code){
 const ast=ts.createSourceFile(file,code,ts.ScriptTarget.Latest,true),imports=[];
 function visit(n){
  if((ts.isImportDeclaration(n)||ts.isExportDeclaration(n))&&n.moduleSpecifier&&ts.isStringLiteral(n.moduleSpecifier))imports.push(n.moduleSpecifier.text);
  if(ts.isCallExpression(n)&&n.expression.kind===ts.SyntaxKind.ImportKeyword&&n.arguments[0]&&ts.isStringLiteral(n.arguments[0]))imports.push(n.arguments[0].text);
  ts.forEachChild(n,visit);
 }
 visit(ast);return inspectGraph([{file,code,imports}]);
}
export function inspectManifests(manifests){
 const issues=[];
 const sorted=x=>JSON.stringify(Object.fromEntries(Object.entries(x??{}).sort(([a],[b])=>a.localeCompare(b))));
 if(JSON.stringify(manifests['.']?.workspaces)!==JSON.stringify(boundaries.workspaces))issues.push('root: workspaces differ from approved inventory');
 for(const [dir,approved]of Object.entries(boundaries.manifests)){
  const manifest=manifests[dir];
  // The integrated private UI has no own engines; installation/build run from
  // this monorepo's pinned root. Only that approved workspace can inherit them.
  const engines=manifest?.engines??(approved.inheritRootEngines?manifests['.']?.engines:undefined);
  if(!manifest||manifest.type!=='module'||engines?.node!=='>=24.0.0 <25'||engines?.npm!=='>=11.0.0 <12')issues.push(`${dir}: ESM/runtime contract`);
  for(const field of ['dependencies','devDependencies'])if(sorted(manifest?.[field])!==sorted(approved[field]))issues.push(`${dir}: unapproved ${field}`);
 }
 return issues;
}
export function inspectPublicExports(namespace){
 const actual=Object.keys(namespace).sort(),expected=[...boundaries.quantCoreExports].sort();
 return JSON.stringify(actual)===JSON.stringify(expected)?[]:[`Quant Core exports differ: added=${actual.filter(x=>!expected.includes(x)).join(',')} missing=${expected.filter(x=>!actual.includes(x)).join(',')}`];
}
export function inspectWorkspace() {
  const sources = boundaries.workspaces.flatMap((dir) => list(path.join(root, dir,'src')));
  const graphIssues=inspectGraph(sources.map((file) => {
    const code = fs.readFileSync(file, 'utf8');
    const ast = ts.createSourceFile(file, code, ts.ScriptTarget.Latest, true);
    const imports = [];
    function visit(n) {
      if ((ts.isImportDeclaration(n) || ts.isExportDeclaration(n)) && n.moduleSpecifier && ts.isStringLiteral(n.moduleSpecifier)) imports.push(n.moduleSpecifier.text);
      if (ts.isCallExpression(n) && n.expression.kind === ts.SyntaxKind.ImportKeyword && n.arguments[0] && ts.isStringLiteral(n.arguments[0])) imports.push(n.arguments[0].text);
      ts.forEachChild(n, visit);
    }
    visit(ast);
    return { file: norm(path.relative(root, file)), imports, code };
  }));
  const manifests=Object.fromEntries(Object.keys(boundaries.manifests).map(dir=>[dir,JSON.parse(fs.readFileSync(path.join(root,dir,'package.json'),'utf8'))]));
  return [...graphIssues,...inspectManifests(manifests)];
}
if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const issues = inspectWorkspace();
  if (issues.length) { console.error(issues.join('\n')); process.exitCode = 1; }
  else console.log('Architecture imports/cycles: PASS. Inline responsibility review remains required.');
}
