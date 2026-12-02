import { it, expect } from 'vitest';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { execFileSync } from 'node:child_process';
import ts from 'typescript';

const cores=fileURLToPath(new URL('../../../../projects/packages/quant-core/src/cores/',import.meta.url));
const entries=['strategyPropia/index.ts','strategyPropia/evaluator.ts'];
/** Includes type imports, reexports and literal dynamic import/require paths. */
function assertIsolated(entry:string, changed?:{file:string;text:string}) {
  const seen=new Set<string>();
  function walk(file:string) {
    file=path.resolve(file);
    if(!file.startsWith(path.join(cores,'strategyPropia')+path.sep)&&file!==path.join(cores,'types.ts'))
      throw Error('Forbidden C02 dependency: '+file);
    if(seen.has(file))return;seen.add(file);
    const text=changed?.file===file?changed.text:fs.readFileSync(file,'utf8');
    const ast=ts.createSourceFile(file,text,ts.ScriptTarget.Latest,true);
    function visit(n:ts.Node) {
      let specifier:ts.Node|undefined;
      if(ts.isImportDeclaration(n)||ts.isExportDeclaration(n))specifier=n.moduleSpecifier;
      if(ts.isCallExpression(n)&&(n.expression.kind===ts.SyntaxKind.ImportKeyword
        ||ts.isIdentifier(n.expression)&&n.expression.text==='require'))specifier=n.arguments[0];
      if(ts.isImportTypeNode(n)&&ts.isLiteralTypeNode(n.argument))specifier=n.argument.literal;
      if(specifier&&ts.isStringLiteral(specifier)){
        const s=specifier.text;
        if(s.startsWith('.'))walk(path.resolve(path.dirname(file),s.replace(/\.js$/,'.ts')));
        else if(s!=='@sixseven/contracts')throw Error('Forbidden C02 external dependency: '+s);
      }
      ts.forEachChild(n,visit);
    }
    visit(ast);
  }
  walk(path.join(cores,entry));return seen;
}
it('R-I / EP-10/14 both local entry graphs are isolated, including type imports',()=>{
  for(const entry of entries)expect(assertIsolated(entry).size).toBeGreaterThan(2);
});
it.each(['observations','tecnico','fundamental','indicadores'])('R-I negative control catches direct/transitive %s dependency', other=>{
  for(const entry of entries){
    const file=path.join(cores,entry);
    expect(()=>assertIsolated(entry,{file,text:fs.readFileSync(file,'utf8')+
      '\nexport * from "../'+other+'/index.js";'})).toThrow('Forbidden C02 dependency');
    const rules=path.join(cores,'strategyPropia/rules.ts');
    expect(()=>assertIsolated(entry,{file:rules,text:fs.readFileSync(rules,'utf8')+
      '\nimport type { X } from "../'+other+'/index.js";'})).toThrow('Forbidden C02 dependency');
  }
});
it('R-I built local plugin imports with other domains blocked; loader negative control rejects them',()=>{
  // Actual package output lives two levels above src/cores.
  const built=path.resolve(cores,'../../dist/cores');
  const script=(target:string)=>`
    import {registerHooks} from 'node:module';
    registerHooks({resolve(s,c,next){
      const r=next(s,c);
      if(/\\/cores\\/(observations|tecnico|fundamental|indicadores)\\//.test(r.url))throw Error('BLOCKED_DOMAIN');
      return r;
    }});
    const plugin=await import(${JSON.stringify(pathToFileURL(path.join(built,target)).href)});
    if(!plugin.strategyPropiaCore)throw Error('Missing local plugin');
  `;
  expect(execFileSync(process.execPath,['--input-type=module','-e',script('strategyPropia/index.js')],{encoding:'utf8'})).toBe('');
  for(const other of ['observations','tecnico','fundamental','indicadores']){
    try{
      execFileSync(process.execPath,['--input-type=module','-e',script(other+'/index.js')],{stdio:'pipe'});
      expect.fail('Domain loader should reject '+other);
    }catch(error){
      expect(String((error as {stderr:Buffer}).stderr)).toContain('BLOCKED_DOMAIN');
    }
  }
});
