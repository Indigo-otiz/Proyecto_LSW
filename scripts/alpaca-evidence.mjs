import fs from 'node:fs';
import {createHash} from 'node:crypto';
import path from 'node:path';
import {execFileSync} from 'node:child_process';
import {root,repositoryPath,readCachedFile} from './evidence-paths.mjs';
export {root,cachedFile,readCachedFile,writeCachedFile,repositoryPath} from './evidence-paths.mjs';
// Content-bound provenance: the evidence is bound to the content fingerprint of the distributed sources and compiled output. Git and the
// OpenSpec Change are OPTIONAL context: with a repository (.git present) they are used exactly as before; without them (a delivered copy)
// the fingerprint covers the files that exist and no history is required.
export const hasGit=()=>fs.existsSync(path.join(root,'.git'));
export const git=(...args)=>execFileSync('git',args,{cwd:root,encoding:'utf8'}).trim();
export const optionalAlpacaChangeDirectory=()=>fs.existsSync(path.join(root,'openspec','changes'))?resolveAlpacaChangeDirectory():null;
export function resolveAlpacaChangeDirectory(){
 const active='openspec/changes/add-alpaca-market-data-adapter',archive='openspec/changes/archive';
 const candidates=fs.existsSync(repositoryPath(active,{allowMissing:true}))?[active]:[];
 for(const entry of fs.readdirSync(repositoryPath(archive),{withFileTypes:true})){
  if(/^\d{4}-\d{2}-\d{2}-add-alpaca-market-data-adapter$/.test(entry.name)){
   const relative=archive+'/'+entry.name;
   if(!fs.statSync(repositoryPath(relative)).isDirectory())throw new Error('Alpaca archive must be a directory');
   candidates.push(relative);
  }
 }
 if(candidates.length!==1)throw new Error('Expected the active Alpaca Change or exactly one archive');
 return candidates[0];
}
export function sourceFingerprint(){
 const files=[];
 const walk=dir=>{for(const item of fs.readdirSync(repositoryPath(dir),{withFileTypes:true})){
  if(['node_modules','dist','.cache','coverage','tmp'].includes(item.name)||item.name.startsWith('.env')&&item.name!=='.env.example'||/^(?:credentials\.json|service-account.*\.json)$/.test(item.name))continue;
  const relative=dir+'/'+item.name;repositoryPath(relative);
  if(item.isDirectory())walk(relative);else if(/\.(?:ts|mjs|js|json|md)$/.test(item.name)||item.name==='.env.example')files.push(relative);
 }};
 const change=optionalAlpacaChangeDirectory();
 for(const dir of ['projects','tests','scripts',...(change?[change+'/specs']:[])])walk(dir);
 for(const capability of ['alpaca-market-data','market-data-contracts','market-data-normalization','runtime-configuration']){const spec='openspec/specs/'+capability+'/spec.md';if(change||fs.existsSync(path.join(root,spec)))files.push(spec);}
 files.push('package.json','package-lock.json','tsconfig.base.json','vitest.config.ts','README.md');
 const hash=createHash('sha256');for(const file of [...new Set(files)].sort()){hash.update(file+'\0');hash.update(fs.readFileSync(repositoryPath(file)).toString('utf8').replaceAll('\r\n','\n'));hash.update('\0');}return hash.digest('hex');
}
export function compiledFingerprint(){
 const files=[];
 const walk=dir=>{for(const item of fs.readdirSync(repositoryPath(dir),{withFileTypes:true})){const relative=dir+'/'+item.name;repositoryPath(relative);if(item.isDirectory())walk(relative);else if(/\.(?:js|d\.ts)(?:\.map)?$/.test(item.name))files.push(relative);}};
 for(const workspace of ['projects/packages/contracts','projects/packages/quant-core','projects/rest-api/options_api'])walk(workspace+'/dist');
 if(!files.includes('projects/rest-api/options_api/dist/adapters/brokers/alpaca.js'))throw new Error('Build artifacts missing');
 const hash=createHash('sha256');for(const file of files.sort()){hash.update(file+'\0');hash.update(fs.readFileSync(repositoryPath(file)));hash.update('\0');}
 return {sha256:hash.digest('hex'),count:files.length};
}
export function currentBuildEvidence(file,fingerprint){
 const bytes=readCachedFile(file),proof=JSON.parse(bytes);
 if(proof.schemaVersion!==1||proof.buildCommand!=='npm run build'||proof.sourceFingerprint!==fingerprint||!Number.isFinite(proof.startedAtMs)||!Number.isFinite(proof.finishedAtMs)||proof.finishedAtMs<proof.startedAtMs)throw new Error('Build provenance does not match current sources; run node scripts/build-alpaca-evidence.mjs');
 const artifacts=compiledFingerprint();
 if(proof.compiled?.sha256!==artifacts.sha256||proof.compiled?.count!==artifacts.count)throw new Error('Compiled artifacts changed; rebuild and rerun tests');
 return {proof,sha256:createHash('sha256').update(bytes).digest('hex'),compiled:artifacts};
}
