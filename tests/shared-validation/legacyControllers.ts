import fs from 'node:fs';
import path from 'node:path';
import {pathToFileURL} from 'node:url';
import ts from 'typescript';

// Characterize the actual pre-refactor controllers, not a second handwritten implementation. Their infrastructure is replaced by a
// synthetic port in tests. The sources are byte-for-byte snapshots of the blobs of commit c7e7ef2b (fixtures/*.legacy.ts.txt): no Git history is
// needed at run time; legacySnapshot.test.ts (original repository only) proves the snapshots are identical to those blobs.
export async function legacyController(name:string){
 const source=fs.readFileSync(path.resolve('tests/shared-validation/fixtures',name+'.legacy.ts.txt'),'utf8');
 const compiled=ts.transpileModule(source,{compilerOptions:{target:ts.ScriptTarget.ES2022,module:ts.ModuleKind.ESNext}}).outputText;
 const distDirectory=path.resolve('projects/rest-api/options_api/dist/controllers/f2a');
 const relocated=compiled.replace(/(from\s*|import\s*\()(['"])(\.[^'"]+)\2/g,(_match,prefix,quote,specifier)=>prefix+quote+pathToFileURL(path.resolve(distDirectory,specifier)).href+quote);
 const directory=path.resolve('.cache/shared-validation/legacy');fs.mkdirSync(directory,{recursive:true});
 const target=path.join(directory,name+'.mjs');fs.writeFileSync(target,relocated);
 return import(/* @vite-ignore */ pathToFileURL(target).href);
}
