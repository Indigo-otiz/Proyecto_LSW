import { it, expect } from 'vitest';
import path from 'node:path';
import ts from 'typescript';

it('review emitted public types expose projections and inferred analysis, without named C03 exports', () => {
  const file = path.resolve('.cache/observations-public-consumer.ts');
  const source = `
    import {observeCspSupport, observeFundamentalEligibility, observeCcTrend} from '@sixseven/quant-core';
    import type {CoreEvaluationContext} from '@sixseven/contracts';
    // @ts-expect-error D1-a does not publish the C03 evaluator.
    import {analyzeTechnical} from '@sixseven/quant-core';
    // @ts-expect-error C03 type remains local; infer it from the observation result.
    import type {TechnicalAnalysis} from '@sixseven/quant-core';
    // @ts-expect-error No named C03 level export.
    import type {TechnicalLevel} from '@sixseven/quant-core';
    // @ts-expect-error No named C03 policy export.
    import type {TechnicalPolicy} from '@sixseven/quant-core';
    // @ts-expect-error No named C03 bar export.
    import type {ClosedBar} from '@sixseven/quant-core';
    declare const context: CoreEvaluationContext;
    const support = observeCspSupport(context, 345600);
    if (support.analysis) {
      const price: number | undefined = support.analysis.selection.support?.price;
      const coreId: string = support.analysis.result.coreId;
    }
    // @ts-expect-error An invalid identity cannot produce a fabricated analysis.
    support.analysis.result;
    async function consumer() {
      const fundamental = await observeFundamentalEligibility(context, 345600);
      if (fundamental.result) { const id: string = fundamental.result.coreId; }
      // @ts-expect-error No C05 result is fabricated on invalid identity.
      fundamental.result.coreId;
      const trend = observeCcTrend(context, undefined, 345600);
      const state: 'AVAILABLE' | 'UNAVAILABLE' = trend.observation.availability;
    }
  `;
  const options: ts.CompilerOptions = { noEmit: true, strict: true, target: ts.ScriptTarget.ES2022,
    module: ts.ModuleKind.NodeNext, moduleResolution: ts.ModuleResolutionKind.NodeNext };
  const host = ts.createCompilerHost(options);
  const original = host.getSourceFile.bind(host);
  host.getSourceFile = (name, languageVersion, onError, shouldCreateNewSourceFile) => path.resolve(name) === file
    ? ts.createSourceFile(file, source, ts.ScriptTarget.ES2022, true)
    : original(name, languageVersion, onError, shouldCreateNewSourceFile);
  const program = ts.createProgram([file], options, host);
  const diagnostics = ts.getPreEmitDiagnostics(program);
  expect(diagnostics.map(d => ts.flattenDiagnosticMessageText(d.messageText, '\n'))).toEqual([]);
}, 30000);
