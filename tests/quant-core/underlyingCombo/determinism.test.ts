import fs from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { QUANT_CORE_CAPABILITIES, evaluateUnderlyingComboStrategy } from '@sixseven/quant-core';
import { STRATEGY_CATALOG, StrategyResultSchema } from '@sixseven/contracts/strategies';
import { request, references, rawRequest, type Spec } from './fixtures.js';

function freeze<T>(input: T): T {
  if (input && typeof input === 'object') { Object.values(input).forEach(freeze); Object.freeze(input); }
  return input;
}

describe('UCS-15/16: purity, determinism and scoped support', () => {
  it.each(references.map(r => [r.name, r.spec] as const))('UCS-15-A: frozen input %s is repeatable and untouched', (_name, spec) => {
    const input = request({ ...spec, mtm: [{ price: 52 }] } as Spec);
    const before = structuredClone(input);
    freeze(input);
    const first = evaluateUnderlyingComboStrategy(input), second = evaluateUnderlyingComboStrategy(input);
    expect(first).toEqual(second);
    expect(input).toEqual(before);
    expect(StrategyResultSchema.safeParse(first).success).toBe(true);
  });

  it('UCS-15-A: raw (unparsed) frozen input is also not mutated', () => {
    const raw = freeze(rawRequest(references[3]!.spec));
    const before = structuredClone(raw);
    expect(evaluateUnderlyingComboStrategy(raw as never)).toEqual(evaluateUnderlyingComboStrategy(raw as never));
    expect(raw).toEqual(before);
  });

  it('UCS-16-A: the descriptor and catalog preserve F2 support alongside F1', () => {
    expect(QUANT_CORE_CAPABILITIES).toMatchObject({ underlyingComboStrategies: 'IMPLEMENTED', pnl: 'NOT_IMPLEMENTED', binomial: 'IMPLEMENTED',
      pricing: 'IMPLEMENTED', greeks: 'IMPLEMENTED', impliedVolatility: 'IMPLEMENTED' });
    const f2 = STRATEGY_CATALOG.filter(x => x.phase === 'F2'), f1 = STRATEGY_CATALOG.filter(x => x.phase === 'F1');
    expect(f2.map(x => x.kind).sort()).toEqual(['CASH_SECURED_PUT', 'COLLAR', 'COVERED_CALL', 'PROTECTIVE_PUT']);
    expect(f2.every(x => x.status === 'IMPLEMENTED' && x.financialEvaluation === 'IMPLEMENTED')).toBe(true);
    expect(f1).toHaveLength(4);
    expect(f1.every(x => x.status === 'IMPLEMENTED' && x.financialEvaluation === 'IMPLEMENTED')).toBe(true);
  });

  it('UCS-15-B: F2 sources import only public engine functions and contracts, never Greeks, IV, F1, Market Data or internals', () => {
    const dir = 'projects/packages/quant-core/src/strategies/underlyingCombo';
    const specifiers = fs.readdirSync(dir).flatMap(file => [...fs.readFileSync(path.join(dir, file), 'utf8').matchAll(/from '([^']+)'/g)].map(m => m[1]!));
    const allowedLocal = /^\.\/|^\.\.\/\.\.\/expiry\/evaluateExpiryPayoffScenarios\.js$|^\.\.\/\.\.\/scenarios\/markToMarket\/evaluateEuropeanMarkToMarketScenarios\.js$/;
    for (const specifier of specifiers) {
      if (specifier.startsWith('.')) expect(specifier, specifier).toMatch(allowedLocal);
      else expect(specifier, specifier).toMatch(/^@sixseven\/contracts(\/(common|quant|strategies))?$/);
    }
    expect(specifiers.join(' ')).not.toMatch(/greeks|iv\/|pricing|market-data|binomial|single/i);
  });
});
