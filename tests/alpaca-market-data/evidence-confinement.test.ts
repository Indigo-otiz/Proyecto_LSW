import fs from 'node:fs';
import path from 'node:path';
import {spawnSync} from 'node:child_process';
import {it,expect,vi} from 'vitest';
// Private tooling; no product exports or configured credentials involved.
import {root,repositoryPath,cachedFile,readCachedFile,writeCachedFile,sourceFingerprint,compiledFingerprint,currentBuildEvidence} from '../../scripts/alpaca-evidence.mjs';
// The two slowest AMD-17 tests (CLI junction rejection spawns a child process; stale provenance validates the full source walk): 7.7-7.9 s under load in an
// independent review, 1.8-3.4 s on the implementer machine (default 5 s). 60 s keeps >=7x margin. Only these two; the other AMD-17 tests keep the default limit.
const CONFINEMENT_TIMEOUT_MS=60_000;

const scratch=()=>fs.mkdtempSync(path.join(root,'.cache','w3-regression-'));
const relative=(file:string)=>path.relative(root,file).replaceAll('\\','/');
const linkDirectory=(target:string,link:string)=>fs.symlinkSync(target,link,process.platform==='win32'?'junction':'dir');
const unlinkDirectory=(link:string)=>process.platform==='win32'?fs.rmdirSync(link):fs.unlinkSync(link);
// Each cleanup lists only owned leaves/empty directories; never follows or
// recursively deletes a reparse target. External fixtures contain no files.
const external=()=>fs.mkdtempSync(path.join(path.dirname(root),path.basename(root)+'-other-'));
it('W3-01/AMD-17 normal cache evidence and missing descendants use the same canonical path',()=>{
 const dir=scratch(),file=path.join(dir,'nested','proof.json'),name=relative(file);
 try{expect(cachedFile(name)).toBe(file);expect(writeCachedFile(name,'{"synthetic":true}')).toBe(fs.realpathSync.native(file));expect(JSON.parse(readCachedFile(name).toString())).toEqual({synthetic:true});}
 finally{if(fs.existsSync(file))fs.unlinkSync(file);if(fs.existsSync(path.dirname(file)))fs.rmdirSync(path.dirname(file));fs.rmdirSync(dir);}
});
it.each(['../outside.json','.cache/../outside.json','.cache/inside/../../outside.json'])('W3-01/AMD-17 lexical traversal %s is rejected',file=>{expect(()=>cachedFile(file)).toThrow();});
it('W3-01/AMD-17 absolute external and component-prefix sibling paths are rejected',()=>{
 const outside=external();try{expect(()=>cachedFile(path.join(outside,'proof.json'))).toThrow();expect(()=>repositoryPath(path.join(outside,'proof.json'),{allowMissing:true})).toThrow();}finally{fs.rmdirSync(outside);}
});
it('W3-01/AMD-17 external junction is rejected before any evidence contents are read or created',()=>{
 const dir=scratch(),outside=external(),link=path.join(dir,'linked');linkDirectory(outside,link);
 const name=relative(path.join(link,'proof.json')),read=vi.spyOn(fs,'readFileSync');
 try{expect(()=>readCachedFile(name)).toThrow('physical repository root');expect(read).not.toHaveBeenCalled();expect(()=>writeCachedFile(name,'{}')).toThrow('physical repository root');expect(fs.readdirSync(outside)).toEqual([]);}
 finally{read.mockRestore();unlinkDirectory(link);fs.rmdirSync(dir);fs.rmdirSync(outside);}
});
it('W3-01/AMD-17 internal junction has explicit fail-closed policy even when contained',()=>{
 const dir=scratch(),target=path.join(dir,'target'),link=path.join(dir,'linked');fs.mkdirSync(target);linkDirectory(target,link);
 try{expect(()=>cachedFile(relative(path.join(link,'proof.json')))).toThrow('symlinks or junctions');expect(()=>writeCachedFile(relative(path.join(link,'nested','proof.json')),'{}')).toThrow('symlinks or junctions');expect(fs.readdirSync(target)).toEqual([]);}
 finally{unlinkDirectory(link);fs.rmdirSync(target);fs.rmdirSync(dir);}
});
it('W3-01/AMD-17 existing file alias is rejected before read (Windows junction / POSIX file symlink)',()=>{
 const dir=scratch(),targetDir=path.join(dir,'target'),target=path.join(targetDir,'proof.json'),link=path.join(dir,process.platform==='win32'?'linked':'linked.json');fs.mkdirSync(targetDir);fs.writeFileSync(target,'{}');
 if(process.platform==='win32')linkDirectory(targetDir,link);else fs.symlinkSync(target,link);
 const read=vi.spyOn(fs,'readFileSync');
 try{expect(()=>readCachedFile(relative(process.platform==='win32'?path.join(link,'proof.json'):link))).toThrow('symlinks or junctions');expect(read).not.toHaveBeenCalled();}
 finally{read.mockRestore();if(process.platform==='win32')unlinkDirectory(link);else fs.unlinkSync(link);fs.unlinkSync(target);fs.rmdirSync(targetDir);fs.rmdirSync(dir);}
});
it('W3-01/AMD-17 compiled artifacts cannot traverse an external junction before hashing content',()=>{
 const outside=external(),link=path.join(root,'projects/rest-api/options_api/dist/w3-external');linkDirectory(outside,link);
 try{expect(()=>compiledFingerprint()).toThrow('physical repository root');expect(fs.readdirSync(outside)).toEqual([]);}
 finally{unlinkDirectory(link);fs.rmdirSync(outside);}
});
it('W3-01/AMD-17 a compiled dist root junction is rejected before directory traversal',()=>{
 const dir=scratch(),outside=external();
 // Canonical source/destination verified inside this worktree before moving
 // only our ignored build directory. Restore it unconditionally; no deletion
 // of compiled contents or traversal of the external (empty) fixture.
 const dist=repositoryPath('projects/rest-api/options_api/dist'),backup=repositoryPath(relative(path.join(dir,'dist')),{allowMissing:true});
 fs.renameSync(dist,backup);let linked=false;
 try{linkDirectory(outside,dist);linked=true;expect(()=>compiledFingerprint()).toThrow('physical repository root');expect(fs.readdirSync(outside)).toEqual([]);}
 finally{if(linked)unlinkDirectory(dist);fs.renameSync(backup,dist);fs.rmdirSync(dir);fs.rmdirSync(outside);}
});
it('W3-01/AMD-17 evidence directory roots and source walks cannot follow external junctions',()=>{
 const outside=external(),source=path.join(root,'scripts/w3-external');linkDirectory(outside,source);
 try{expect(()=>repositoryPath('scripts/w3-external')).toThrow('physical repository root');expect(()=>sourceFingerprint()).toThrow('physical repository root');expect(fs.readdirSync(outside)).toEqual([]);}
 finally{unlinkDirectory(source);fs.rmdirSync(outside);}
});
it('W3-01/AMD-17 CLI rejects the original external build-evidence junction before reading a proof',()=>{
 const dir=scratch(),outside=external(),link=path.join(dir,'linked');linkDirectory(outside,link);
 try{
  const result=spawnSync(process.execPath,['scripts/check-alpaca-traceability.mjs','--prepare','--report',relative(path.join(dir,'report.json')),'--evidence',relative(path.join(dir,'evidence.json')),'--revision','HEAD','--build-evidence',relative(path.join(link,'proof.json'))],{encoding:'utf8'});
  expect(result.status).not.toBe(0);expect(result.stderr).toContain('physical repository root');expect(fs.existsSync(path.join(dir,'evidence.json'))).toBe(false);expect(fs.readdirSync(outside)).toEqual([]);
 }finally{unlinkDirectory(link);fs.rmdirSync(dir);fs.rmdirSync(outside);}
},CONFINEMENT_TIMEOUT_MS);
it('W3-01/AMD-17 physically confined evidence still rejects stale source provenance',()=>{
 const dir=scratch(),file=path.join(dir,'stale.json');
 try{writeCachedFile(relative(file),JSON.stringify({schemaVersion:1,buildCommand:'npm run build',sourceFingerprint:'stale',startedAtMs:1,finishedAtMs:2}));expect(()=>currentBuildEvidence(relative(file),sourceFingerprint())).toThrow('Build provenance does not match current sources');}
 finally{fs.unlinkSync(file);fs.rmdirSync(dir);}
},CONFINEMENT_TIMEOUT_MS);
