import fs from 'node:fs';
import path from 'node:path';
import {createHash} from 'node:crypto';
import {root,sourceFingerprint,cachedFile,currentBuildEvidence,repositoryPath,readCachedFile,writeCachedFile,optionalAlpacaChangeDirectory,hasGit,git} from './alpaca-evidence.mjs';
// With the OpenSpec Change present (original repository) every scenario and task is checked against it. Without it (a delivered copy) the manifest is
// checked against itself and the existing tests; the evidence below stays bound to the content fingerprint and needs no Git history.
const change=optionalAlpacaChangeDirectory();
const capabilities=['alpaca-market-data','market-data-contracts','market-data-normalization','runtime-configuration'];
const expected=[];const requirements=new Set();
if(change)for(const capability of capabilities){const text=fs.readFileSync(repositoryPath(change+'/specs/'+capability+'/spec.md'),'utf8');let requirement;for(const line of text.split(/\r?\n/)){const r=/^### Requirement: \[([^\]]+)\]/.exec(line);if(r){requirement=r[1];requirements.add(requirement);}const s=/^#### Scenario: (.+)/.exec(line);if(s)expected.push({requirement,scenario:s[1]});}}
const manifest=JSON.parse(fs.readFileSync(repositoryPath('tests/alpaca-market-data/traceability.json'),'utf8'));
const tasksText=change?fs.readFileSync(repositoryPath(change+'/tasks.md'),'utf8'):'';const tasks=[...tasksText.matchAll(/^- \[([ x])\] (\d+\.\d+) /gm)];
const taskIds=new Set(tasks.map(x=>x[2]));
const key=x=>x.requirement+'|'+x.scenario;const found=new Map();
for(const entry of manifest){
 if(found.has(key(entry)))throw new Error('Duplicate scenario mapping');found.set(key(entry),entry);
 if(!entry.tasks?.length||(change&&entry.tasks.some(t=>!taskIds.has(t))))throw new Error('Invalid task mapping');
 if(!entry.tests?.length||entry.tests.some(t=>!t.startsWith('tests/')||!t.endsWith('.test.ts')||!fs.existsSync(repositoryPath(t))))throw new Error('Invalid test mapping');
 for(const assertion of entry.assertions??[])if(!entry.tests.includes(assertion.file)||typeof assertion.prefix!=='string'||!assertion.prefix.length||!Number.isSafeInteger(assertion.expectedCount)||assertion.expectedCount<1)throw new Error('Invalid assertion selector');
}
if(!change){for(const entry of manifest){requirements.add(entry.requirement);expected.push({requirement:entry.requirement,scenario:entry.scenario});}}
if(requirements.size!==30||expected.length!==73||(change&&tasks.length!==24)||found.size!==73||expected.some(e=>!found.has(key(e))))throw new Error('Traceability counts or scenarios differ from approved plan');
const options={};const args=process.argv.slice(2);
for(let i=0;i<args.length;i++){const arg=args[i];if(arg==='--prepare')options.prepare=true;else if(['--report','--evidence','--revision','--build-evidence'].includes(arg)&&args[i+1])options[arg.slice(2)]=args[++i];else throw new Error('Unknown or incomplete traceability option');}
// Without a repository the revision is the fixed content-only marker: the checkpoint is the source fingerprint, not a commit.
const revisionOf=revision=>{if(hasGit())return git('rev-parse',revision);if(revision!=='HEAD')throw new Error('Without Git history only --revision HEAD (content-bound checkpoint) is supported');return 'CONTENT-ONLY';};
const ancestor=(base,revision)=>{if(hasGit())git('merge-base','--is-ancestor',base,revision);};
const dirty=()=>hasGit()?git('status','--porcelain').length>0:null;
if(options.prepare||options.report||options.evidence||options.revision){
 if(!options.report||!options.evidence||!options.revision)throw new Error('Specify --report, --evidence and --revision together');
 cachedFile(options.report);cachedFile(options.evidence);const revision=revisionOf(options.revision);
 if(revision!==revisionOf('HEAD'))throw new Error('Selected revision must be current HEAD');
 const fingerprint=sourceFingerprint();
 if(options.prepare){
  const buildFile=options['build-evidence']??'.cache/alpaca-build-provenance.json',build=currentBuildEvidence(buildFile,fingerprint);
  ancestor(build.proof.baseRevision,revision);
  const prepared={baseRevision:revision,sourceFingerprint:fingerprint,compiledFingerprint:build.compiled,buildEvidence:buildFile,buildEvidenceSha256:build.sha256,preparedAtMs:Date.now(),report:options.report,worktreeDirty:dirty()};
  writeCachedFile(options.evidence,JSON.stringify(prepared,null,2)+'\n');
  console.log('Prepared explicit source fingerprint and test-report target. No test evidence claimed.');
 }else{
  const prepared=JSON.parse(readCachedFile(options.evidence));
  if(prepared.report!==options.report||prepared.sourceFingerprint!==fingerprint)throw new Error('Prepared source/report differs; prepare and rerun tests');
  const buildFile=options['build-evidence']??prepared.buildEvidence??'.cache/alpaca-build-provenance.json',build=currentBuildEvidence(buildFile,fingerprint);
  if(buildFile!==prepared.buildEvidence||build.sha256!==prepared.buildEvidenceSha256||build.compiled.sha256!==prepared.compiledFingerprint?.sha256||build.compiled.count!==prepared.compiledFingerprint?.count)throw new Error('Prepared build provenance differs; prepare and rerun tests');
  ancestor(prepared.baseRevision,revision);
  const reportBytes=readCachedFile(options.report),report=JSON.parse(reportBytes);
  if(report.success!==true||report.numFailedTests!==0||report.numFailedTestSuites!==0||!Number.isFinite(report.startTime)||report.startTime<prepared.preparedAtMs)throw new Error('Report is failed or predates preparation');
  const passedFiles=new Map(report.testResults.filter(r=>r.status==='passed').map(r=>[path.relative(root,r.name).replaceAll('\\','/'),r]));
  let selectors=0;
  for(const entry of manifest){
   if(!entry.tests.some(t=>passedFiles.has(t)))throw new Error('Mapped file lacks passing evidence');
   for(const selector of entry.assertions??[]){
    const file=passedFiles.get(selector.file);
    const matched=file?.assertionResults.filter(a=>a.status==='passed'&&a.fullName.startsWith(selector.prefix))??[];
    if(matched.length!==selector.expectedCount)throw new Error('Assertion count differs for '+selector.prefix);
    selectors++;
   }
  }
  writeCachedFile(options.evidence,JSON.stringify({...prepared,validatedRevision:revision,validatedAtMs:Date.now(),validatedWorktreeDirty:dirty(),assertionSelectors:selectors,testCount:report.numPassedTests,reportSha256:createHash('sha256').update(reportBytes).digest('hex')},null,2)+'\n');
  console.log('Explicit fresh report and '+selectors+' assertion selectors PASS; checkpoint/source fingerprint recorded.');
 }
}else console.log('Counts/mapping only: no cached test report selected or credited.');
console.log(change?'Alpaca traceability PASS: '+requirements.size+' requirements / '+expected.length+' scenarios / '+tasks.length+' tasks ('+tasks.filter(t=>t[1]==='x').length+' complete).':'Alpaca traceability PASS (sin OpenSpec): '+requirements.size+' requirements / '+expected.length+' scenarios mapped to existing tests.');
console.log('Evidence does not replace independent verify or prove live access.');
