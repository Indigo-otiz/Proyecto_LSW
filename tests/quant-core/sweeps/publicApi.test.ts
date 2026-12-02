import { expect, it } from 'vitest';
import fs from 'node:fs';
import * as core from '@sixseven/quant-core';
import * as contracts from '@sixseven/contracts';
import { inspectWorkspace } from '../../../scripts/check-architecture.mjs';
import { expiry, mtm, success } from './fixtures.js';

it('ESS-01-A ESS-01-B ESS-21-B emitted public APIs and descriptor add only specific European sweep support',async()=>{
  expect(core.MAX_GENERATED_SCENARIOS).toBe(2500);expect(contracts.MAX_GENERATED_SCENARIOS).toBe(core.MAX_GENERATED_SCENARIOS);
  expect(core.QUANT_CORE_CAPABILITIES.europeanScenarioSweeps).toBe('IMPLEMENTED');
  expect(core.QUANT_CORE_CAPABILITIES).toMatchObject({pricing:'IMPLEMENTED',expiryPayoffScenarios:'IMPLEMENTED',europeanMarkToMarketScenarios:'IMPLEMENTED',singleLegStrategies:'IMPLEMENTED',underlyingComboStrategies:'IMPLEMENTED',pnl:'NOT_IMPLEMENTED',binomial:'IMPLEMENTED'});
  expect(Object.isFrozen(core.QUANT_CORE_CAPABILITIES)).toBe(true);
  expect(success(core.evaluateExpiryScenarioSweep(expiry())).points).toHaveLength(4);
  expect(success(core.evaluateEuropeanMarkToMarketScenarioSweep(mtm())).points).toHaveLength(3);
  expect(core).not.toHaveProperty('generateScenarios');expect(contracts).not.toHaveProperty('sweepCardinality');
  for(const module of ['@sixseven/quant-core/scenarios/sweeps/generation','@sixseven/contracts/quant/scenarioSweepAxes']){
    await expect(import(module)).rejects.toThrow();
  }
});
it('ESS-20-B ESS-21-A imports/delegation and loops preserve pure financial boundary without duplication',()=>{
  expect(inspectWorkspace()).toEqual([]);
  const folder='projects/packages/quant-core/src/scenarios/sweeps';
  const files=fs.readdirSync(folder).filter(f=>f.endsWith('.ts'));
  for(const file of files){
    const text=fs.readFileSync(folder+'/'+file,'utf8');
    const imports=[...text.matchAll(/from\s+['"]([^'"]+)['"]/g)].map(m=>m[1]);
    expect(imports.every(s=>s.startsWith('.')||s.startsWith('@sixseven/contracts/'))).toBe(true);
    expect(text).not.toMatch(/\bfetch\s*\(|\bprocess\s*\.\s*env|\bDate\s*\.\s*now|\bMath\s*\.\s*random|\brandomUUID\b|\bconsole\s*\.|\bnew\s+Date\s*\(\s*\)/);
    expect(imports.join(' ')).not.toMatch(/(?:^|[\s/])(?:node:|https?:|fs(?:$|[\s/])|brokers?(?:$|[\s/])|market-data|pricing|singleLeg|underlyingCombo|binomial|alpaca)/i);
    expect(text).not.toMatch(/priceEuropeanOption|normalCdf|computeMetrics|calculateSingleLegMetrics|intrinsicUnit|grossPnl|netPnl/);
  }
  expect(fs.readFileSync(folder+'/evaluateExpiryScenarioSweep.ts','utf8')).toContain("from '../../expiry/evaluateExpiryPayoffScenarios.js'");
  expect(fs.readFileSync(folder+'/evaluateEuropeanMarkToMarketScenarioSweep.ts','utf8')).toContain("from '../markToMarket/evaluateEuropeanMarkToMarketScenarios.js'");
  const gen=fs.readFileSync(folder+'/generation.ts','utf8');
  expect(gen).toContain('i * secondLength + j');expect(gen).toContain('result.push(scenario)');
  expect(gen).not.toMatch(/\.sort\s*\(|\.filter\s*\(|\bMap\s*\(|\bfetch\s*\(/);
});
