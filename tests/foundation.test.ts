import { it, expect } from 'vitest';
import fs from 'node:fs';
import {createHash} from 'node:crypto';
it('V-1.1 manifests preserve four approved ESM workspaces and installed runtime ranges',()=>{
 const root=JSON.parse(fs.readFileSync('package.json','utf8'));expect(root.workspaces).toEqual(['projects/packages/contracts','projects/packages/quant-core','projects/rest-api/options_api','projects/frontend/options-ui']);
 for(const dir of root.workspaces){const manifest=JSON.parse(fs.readFileSync(dir+'/package.json','utf8'));expect(manifest.type).toBe('module');expect((manifest.engines??root.engines).node).toBe('>=24.0.0 <25');expect((manifest.engines??root.engines).npm).toBe('>=11.0.0 <12');}
});
it('V-1.2 source entries preserve the foundation and expose implemented pricing and Greeks',async()=>{
 for(const dir of ['projects/packages/contracts','projects/packages/quant-core','projects/rest-api/options_api'])expect(fs.existsSync(dir+'/src/index.ts')).toBe(true);
 const core=await import('@sixseven/quant-core');expect(core.QUANT_CORE_CAPABILITIES).toEqual({pricing:'IMPLEMENTED',greeks:'IMPLEMENTED',impliedVolatility:'IMPLEMENTED',binomial:'IMPLEMENTED',pnl:'NOT_IMPLEMENTED',expiryPayoffScenarios:'IMPLEMENTED', europeanMarkToMarketScenarios:'IMPLEMENTED', underlyingComboStrategies:'IMPLEMENTED', singleLegStrategies:'IMPLEMENTED', europeanScenarioSweeps:'IMPLEMENTED'});
});
it('V-1.3 lockfile and manifests preserve approved dependencies in their layers',async()=>{
 const lock=JSON.parse(fs.readFileSync('package-lock.json','utf8'));expect(lock.lockfileVersion).toBe(3);
 for(const name of ['typescript','vitest','express','dotenv','zod','supertest'])expect(lock.packages['node_modules/'+name]).toBeTruthy();
 const {inspectManifests,boundaries}=await import('../scripts/check-architecture.mjs');
 const manifests=Object.fromEntries(Object.keys(boundaries.manifests).map(dir=>[dir,JSON.parse(fs.readFileSync(dir+'/package.json','utf8'))]));
 expect(inspectManifests(manifests)).toEqual([]);
 // Preserve the exact approved resolution graph. Root React type declarations
 // are resolved through the UI workspace in this integrated lock snapshot.
 expect(createHash('sha256').update(fs.readFileSync('package-lock.json','utf8').replaceAll('\r\n','\n')).digest('hex')).toBe('a3fff5ebdee9d21c3638b9cc0355d32bb69f5bba345c08356c4bfc8da4579dad');
});
it('V-11.2 technical A-H mapping links actual files while marking operational connections pending',()=>{
 const text=fs.readFileSync('README.md','utf8');
 // La comprobación de enlaces y demás reglas de la documentación distribuida vive en tests/docs/documentation.test.ts.
 for(const label of ['A APIs','B Estructura','C Modelos','D Conexiones','E Servicios','F Controladores','G Rutas','H App/Index'])expect(text).toContain(label);
 expect(text).toContain('ninguna conexión real');expect(text).toContain('no es el documento académico final');
});
it('V-1.5 documents actual workspaces, commands, scope and traceability', () => {
  const text = fs.readFileSync('README.md', 'utf8');
  const manifest = JSON.parse(fs.readFileSync('package.json', 'utf8'));
  for (const ws of manifest.workspaces) expect(fs.existsSync(`${ws}/package.json`)).toBe(true);
  for (const cmd of ['build', 'typecheck', 'test', 'check:architecture']) expect(manifest.scripts[cmd]).toBeTruthy();
  expect(text).toContain('F0+F1+F2'); expect(text).toContain('F0+F2 Parte A');
  expect(text).toContain('Trazabilidad A–H'); expect(text).toContain('NOT_IMPLEMENTED');
});
