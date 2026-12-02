import fs from 'node:fs';
import {spawnSync} from 'node:child_process';
import {it,expect} from 'vitest';
// Each test spawns check-alpaca-traceability.mjs 2-3 times; every run validates ~1500 paths with lstat/realpath (~5.4 s per --prepare).
// Measured 10-16 s on Windows 11/Node 24 (slowest 15.7 s); 120 s leaves ~7.6x margin. Only these tests; no global timeout.
const EVIDENCE_TIMEOUT_MS=120_000;
const report='.cache/alpaca-build-regression/report.json',evidence='.cache/alpaca-build-regression/evidence.json',proof='.cache/alpaca-build-regression/proof.json';
const args=(prepare=false)=>[...(prepare?['--prepare']:[]),'--report',report,'--evidence',evidence,'--revision','HEAD','--build-evidence',proof];
const run=(prepare=false)=>spawnSync(process.execPath,['scripts/check-alpaca-traceability.mjs',...args(prepare)],{encoding:'utf8'});
const load=()=>JSON.parse(fs.readFileSync('.cache/alpaca-build-provenance.json','utf8'));
const clean=()=>{for(const file of [report,evidence,proof])if(fs.existsSync(file))fs.unlinkSync(file);};
it('S2-01 current compiled artifacts and sources must match a successful build before preparation',()=>{
 fs.mkdirSync('.cache/alpaca-build-regression',{recursive:true});
 try{
  const recorded=load();fs.writeFileSync(proof,JSON.stringify(recorded));expect(run(true).status).toBe(0);
  fs.writeFileSync(proof,JSON.stringify({...recorded,sourceFingerprint:'changed-source'}));const stale=run(true);expect(stale.status).not.toBe(0);expect(stale.stderr).toContain('Build provenance does not match current sources');
  fs.writeFileSync(proof,JSON.stringify({...recorded,compiled:{...recorded.compiled,sha256:'changed-artifact'}}));const changed=run(true);expect(changed.status).not.toBe(0);expect(changed.stderr).toContain('Compiled artifacts changed');
 }finally{clean();}
},EVIDENCE_TIMEOUT_MS);
it('S2-01 changes to actual compiled output are rejected before crediting a passing report',()=>{
 fs.mkdirSync('.cache/alpaca-build-regression',{recursive:true});const artifact='projects/rest-api/options_api/dist/adapters/brokers/alpaca.js',original=fs.readFileSync(artifact);
 try{
  fs.writeFileSync(proof,JSON.stringify(load()));expect(run(true).status).toBe(0);
  fs.writeFileSync(report,JSON.stringify({success:true,numFailedTests:0,numFailedTestSuites:0,startTime:Date.now(),testResults:[]}));
  // Own temporary comment only; restored even when an assertion fails. No
  // implementation/source edit, no network, no compiler behaviour changed.
  fs.appendFileSync(artifact,'\n// synthetic build-evidence mutation\n');
  const changed=run();expect(changed.status).not.toBe(0);expect(changed.stderr).toContain('Compiled artifacts changed');
 }finally{fs.writeFileSync(artifact,original);clean();}
},EVIDENCE_TIMEOUT_MS);
