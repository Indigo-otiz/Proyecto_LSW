import {it,expect} from 'vitest';
import fs from 'node:fs';
import * as c from '@sixseven/contracts';
import {leg,id} from './fixtures.js';
// V-11.1 runs the architecture inspection: ~6.0 s under load in an independent review (default 5 s). 60 s keeps ~10x margin. Only this test.
const V111_TIMEOUT_MS=60_000;
it('V-11.1 preserves foundation boundaries with F0 math localized to approved modules',async()=>{
 const {inspectWorkspace}=await import('../scripts/check-architecture.mjs');expect(inspectWorkspace()).toEqual([]);
 expect(()=>c.available(null)).toThrow('Valor disponible requerido');
 expect(c.DraftPatchSchema.safeParse({legs:[leg(),leg()]}).success).toBe(false);
 // The current capability-aware guard checks all four workspaces, including
 // pure cores, explicit transports/persistence and environment injection.
 const http=fs.readFileSync('projects/rest-api/options_api/src/adapters/brokers/alpaca/httpTransport.ts','utf8');
 expect(http).toContain("method:'GET'");expect(http).toContain("redirect:'error'");
},V111_TIMEOUT_MS);
