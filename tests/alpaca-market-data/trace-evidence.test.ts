import fs from 'node:fs';
import path from 'node:path';
import {spawnSync} from 'node:child_process';
import {it,expect} from 'vitest';
// Each test spawns check-alpaca-traceability.mjs 2-3 times; every run validates ~1500 paths with lstat/realpath (~5.4 s per --prepare).
// Measured 8-12 s on Windows 11/Node 24 (slowest in this suite 12.2 s; slowest evidence test 15.7 s); 120 s leaves ~7.6x margin. Only these tests; no global timeout.
const EVIDENCE_TIMEOUT_MS=120_000;
const script='scripts/check-alpaca-traceability.mjs';
const run=(args:string[])=>spawnSync(process.execPath,[script,...args],{encoding:'utf8'});
const args=(report:string,evidence:string)=>['--report',report,'--evidence',evidence,'--revision','HEAD'];
const setup=()=>fs.mkdirSync('.cache/alpaca-trace-regression',{recursive:true});
const remove=(files:string[])=>{for(const file of files)if(fs.existsSync(file))fs.unlinkSync(file);};
it('S-01 stale PASS reports cannot satisfy explicit checkpoint-bound evidence; default credits counts only',()=>{
 setup();const report='.cache/alpaca-trace-regression/stale-report.json',evidence='.cache/alpaca-trace-regression/stale-evidence.json';
 try{
  const plain=run([]);expect(plain.status).toBe(0);expect(plain.stdout).toContain('Counts/mapping only');expect(plain.stdout).not.toContain('Explicit fresh report');
  expect(run(['--prepare',...args(report,evidence)]).status).toBe(0);
  fs.writeFileSync(report,JSON.stringify({success:true,numFailedTests:0,numFailedTestSuites:0,numPassedTests:0,startTime:0,testResults:[]}));
  const stale=run(args(report,evidence));expect(stale.status).not.toBe(0);expect(stale.stderr).toContain('predates preparation');
 }finally{remove([report,evidence]);}
},EVIDENCE_TIMEOUT_MS);
it('S-01 changed source fingerprint cannot reuse passing report and assertion selectors must exist',()=>{
 setup();const report='.cache/alpaca-trace-regression/changed-report.json',evidence='.cache/alpaca-trace-regression/changed-evidence.json';
 try{
  expect(run(['--prepare',...args(report,evidence)]).status).toBe(0);
  const prepared=JSON.parse(fs.readFileSync(evidence,'utf8'));prepared.sourceFingerprint='invalid-fingerprint';fs.writeFileSync(evidence,JSON.stringify(prepared));
  fs.writeFileSync(report,JSON.stringify({success:true,numFailedTests:0,numFailedTestSuites:0,numPassedTests:0,startTime:Date.now(),testResults:[]}));
  const stale=run(args(report,evidence));expect(stale.status).not.toBe(0);expect(stale.stderr).toContain('Prepared source/report differs');
  const manifest=JSON.parse(fs.readFileSync('tests/alpaca-market-data/traceability.json','utf8'));
  const selectors=manifest.flatMap((r:{assertions?:unknown[]})=>r.assertions??[]);expect(selectors.length).toBe(28);
  for(const row of manifest)for(const assertion of row.assertions??[]){expect(fs.existsSync(assertion.file)).toBe(true);expect(assertion.expectedCount).toBeGreaterThan(0);}
 }finally{remove([report,evidence]);}
},EVIDENCE_TIMEOUT_MS);
