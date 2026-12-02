import fs from 'node:fs';
import path from 'node:path';
import {fileURLToPath} from 'node:url';

// Resolve the worktree once. Evidence paths are compared by components, never
// by a textual prefix. No target content is read to decide containment.
export const root=fs.realpathSync.native(path.resolve(path.dirname(fileURLToPath(import.meta.url)),'..'));
const contained=target=>{const relative=path.relative(root,target);return relative===''||(!path.isAbsolute(relative)&&relative!=='..'&&!relative.startsWith('..'+path.sep));};

export function repositoryPath(relative,{allowMissing=false}={}){
 if(typeof relative!=='string'||path.isAbsolute(relative)||relative.split(/[\\/]/).some(part=>part==='..'||part==='.'||part===''))throw new Error('Evidence path must be repository-relative');
 const parts=relative.split(/[\\/]/);let current=root;
 for(let index=0;index<parts.length;index++){
  const candidate=path.join(current,parts[index]);let stat;
  try{stat=fs.lstatSync(candidate);}catch(error){
   if(error.code!=='ENOENT'||!allowMissing)throw error;
   // The nearest existing ancestor is already canonical, contained and not a
   // link. Missing descendants are resolved relative to that same ancestor.
   const target=path.join(current,...parts.slice(index));
   if(!contained(target))throw new Error('Evidence escapes physical repository root');
   return target;
  }
  const physical=fs.realpathSync.native(candidate);
  if(!contained(physical))throw new Error('Evidence escapes physical repository root');
  // Explicit policy: reject internal links too. This also prevents a cache
  // alias from reading a private .env or changing a fingerprint's provenance.
  if(stat.isSymbolicLink())throw new Error('Evidence cannot follow symlinks or junctions');
  current=physical;
 }
 return current;
}

export function cachedFile(value){
 if(typeof value!=='string'||!/^\.cache\/[A-Za-z0-9/_-]+\.json$/.test(value)||value.includes('..'))throw new Error('Evidence paths must be safe .cache JSON files');
 return repositoryPath(value,{allowMissing:true});
}
export const readCachedFile=value=>fs.readFileSync(repositoryPath(path.relative(root,cachedFile(value))));
export function writeCachedFile(value,bytes){
 let target=cachedFile(value);
 fs.mkdirSync(path.dirname(target),{recursive:true});
 // Recheck after directory creation and immediately before opening. Use the
 // canonical checked path for I/O, then recheck the created file as well.
 target=cachedFile(value);fs.writeFileSync(target,bytes);
 if(repositoryPath(value)!==target)throw new Error('Evidence location changed during creation');
 return target;
}
