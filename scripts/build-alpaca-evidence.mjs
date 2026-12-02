import fs from 'node:fs';
import {spawnSync} from 'node:child_process';
import {root,sourceFingerprint,compiledFingerprint,cachedFile,writeCachedFile,repositoryPath,hasGit,git} from './alpaca-evidence.mjs';
cachedFile('.cache/alpaca-build-provenance.json');
const fingerprint=sourceFingerprint(),startedAtMs=Date.now();
// Fixed build command only; no user-controlled shell text or credentials.
const build=process.platform==='win32'?spawnSync('cmd.exe',['/d','/s','/c','npm run build'],{cwd:root,stdio:'inherit'}):spawnSync('npm',['run','build'],{cwd:root,stdio:'inherit'});
if(build.status!==0)throw new Error('Build did not succeed; no provenance recorded');
if(sourceFingerprint()!==fingerprint)throw new Error('Sources changed during compilation; no provenance recorded');
const proof={schemaVersion:1,buildCommand:'npm run build',baseRevision:hasGit()?git('rev-parse','HEAD'):'CONTENT-ONLY',sourceFingerprint:fingerprint,startedAtMs,finishedAtMs:Date.now(),nodeVersion:process.version,typescriptVersion:JSON.parse(fs.readFileSync(repositoryPath('node_modules/typescript/package.json'),'utf8')).version,compiled:compiledFingerprint()};
writeCachedFile('.cache/alpaca-build-provenance.json',JSON.stringify(proof,null,2)+'\n');
console.log('Build provenance recorded: current sources and compiled JS/declarations/maps. No test evidence claimed.');
