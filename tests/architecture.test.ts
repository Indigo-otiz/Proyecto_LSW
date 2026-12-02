import { describe, it, expect } from 'vitest';
import { inspectGraph, inspectWorkspace } from '../scripts/check-architecture.mjs';
describe('Architecture boundaries', () => {
  it('V-1.4 rejects infrastructure imports and cycles but accepts legal imports', () => {
    expect(inspectGraph([{ file: 'projects/packages/contracts/src/index.ts', imports: ['zod'] }])).toEqual([]);
    expect(inspectGraph([{ file: 'projects/packages/quant-core/src/index.ts', imports: ['express'] }])).not.toEqual([]);
    expect(inspectGraph([{ file: 'projects/rest-api/options_api/src/controllers/a.ts', imports: ['../database/client.js'] }])).not.toEqual([]);
    expect(inspectGraph([{ file: 'a.ts', imports: ['./b.js'] }, { file: 'b.ts', imports: ['./a.js'] }])).not.toEqual([]);
    expect(inspectWorkspace()).toEqual([]);
  });
  it('V-1.4 rejects resolved package internals while preserving public and same-package imports',()=>{
    const file='projects/packages/quant-core/src/index.ts';
    const forbidden=inspectGraph([{file,imports:['../../contracts/src/common/index.js']}]);
    expect(forbidden.some(issue=>issue.includes('internal cross-workspace import'))).toBe(true);
    expect(inspectGraph([{file,imports:['./../src/../../contracts/src/index.js']}])).not.toEqual([]);
    expect(inspectGraph([{file,imports:['@sixseven/contracts','@sixseven/contracts/common']}])).toEqual([]);
    expect(inspectGraph([{file,imports:['@sixseven/contracts/src/common/index.js']}])).not.toEqual([]);
    expect(inspectGraph([{file:'projects/packages/contracts/src/quant/option.ts',imports:['../common/index.js']}])).toEqual([]);
  });
});
