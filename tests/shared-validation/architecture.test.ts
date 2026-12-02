import {it,expect} from 'vitest';
import fs from 'node:fs';
import {inspectSource,inspectGraph,inspectManifests,inspectPublicExports,boundaries} from '../../scripts/check-architecture.mjs';
import * as core from '@sixseven/quant-core';
it.each([
 "import {x} from '../../persistence/client.js';",
 "export {x} from '../../persistence/client.js';",
 "const module=await import('../../persistence/client.js');",
])('rejects static/reexport/dynamic persistence in controllers: %s',code=>{
 expect(inspectSource('projects/rest-api/options_api/src/controllers/f2a/synthetic.ts',code)).toContain('projects/rest-api/options_api/src/controllers/f2a/synthetic.ts: transport depends on infrastructure/calculation');
 expect(inspectSource('projects/rest-api/options_api/src/routes/f2a/synthetic.ts',code).length).toBeGreaterThan(0);
});
it.each(['fetch("https://synthetic.invalid")','globalThis.fetch("https://synthetic.invalid")','process["env"].KEY','new Date()','Math.random()','new WebSocket("synthetic")'])('rejects pure package I/O/environment/clock: %s',code=>{
 expect(inspectSource('projects/packages/quant-core/src/cores/synthetic/evaluator.ts',code).length).toBeGreaterThan(0);
});
it('keeps math in approved pure cores and explicit HTTP modules, not arbitrary API services',()=>{
 expect(inspectSource('projects/packages/quant-core/src/cores/synthetic/evaluator.ts','const x=Math.sqrt(4);')).toEqual([]);
 expect(inspectSource('projects/rest-api/options_api/src/services/synthetic.ts','const x=Math.sqrt(4);').join(' ')).toContain('mathematics outside');
 expect(inspectSource('projects/rest-api/options_api/src/services/synthetic.ts','fetch("https://synthetic.invalid");').join(' ')).toContain('HTTP outside');
 expect(inspectSource('projects/rest-api/options_api/src/adapters/brokers/alpaca/httpTransport.ts','fetch("https://synthetic.invalid");')).toEqual([]);
 expect(inspectSource('projects/rest-api/options_api/src/services/synthetic.ts','new MongoClient("synthetic");').join(' ')).toContain('client construction outside');
});
it('rejects cross-workspace internals and public subpaths that do not exist',()=>{
 expect(inspectGraph([{file:'projects/frontend/options-ui/src/synthetic.ts',imports:['../../../packages/quant-core/src/index.js']}]).join(' ')).toContain('internal cross-workspace import');
 expect(inspectGraph([{file:'projects/packages/quant-core/src/synthetic.ts',imports:['@sixseven/contracts/src/index.js']}]).join(' ')).toContain('not a usable public export');
});
it('rejects extra dependencies and runtime overrides while preserving approved root inheritance',()=>{
 const manifests=Object.fromEntries(Object.keys(boundaries.manifests).map(dir=>[dir,JSON.parse(fs.readFileSync(dir+'/package.json','utf8'))]));
 expect(inspectManifests(manifests)).toEqual([]);
 const extra=structuredClone(manifests);extra['projects/rest-api/options_api'].dependencies.axios='*';
 expect(inspectManifests(extra)).toContain('projects/rest-api/options_api: unapproved dependencies');
 const impure=structuredClone(manifests);impure['projects/packages/contracts'].dependencies.mongodb='*';
 expect(inspectManifests(impure)).toContain('projects/packages/contracts: unapproved dependencies');
 const runtime=structuredClone(manifests);runtime['.'].engines.node='>=20';expect(inspectManifests(runtime).length).toBeGreaterThan(0);
 const ui=structuredClone(manifests);ui['projects/frontend/options-ui'].engines={node:'>=20',npm:'>=11.0.0 <12'};expect(inspectManifests(ui)).toContain('projects/frontend/options-ui: ESM/runtime contract');
});
it('rejects added or missing public exports using the actual compiled namespace',()=>{
 expect(inspectPublicExports(core)).toEqual([]);
 expect(inspectPublicExports({...core,unapprovedExport:1})[0]).toContain('added=unapprovedExport');
 const {CoreRegistry:_registry,...withoutRegistry}=core;
 expect(inspectPublicExports(withoutRegistry)[0]).toContain('missing=CoreRegistry');
});
it('does not let a database exception authorize an unapproved WebSocket',()=>{
 expect(inspectSource('projects/rest-api/options_api/src/persistence/dualDatabaseManager.ts','new WebSocket("synthetic");').join(' ')).toContain('WebSocket construction not approved');
});
