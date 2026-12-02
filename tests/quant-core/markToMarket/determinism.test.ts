import { it, expect } from 'vitest';
import { readFileSync, readdirSync } from 'node:fs';
import { evaluateEuropeanMarkToMarketScenarios as evaluate } from '@sixseven/quant-core';
import { EuropeanMarkToMarketScenarioResultSchema } from '@sixseven/contracts/quant';
import { makeRequest, collar, id } from './fixtures.js';
function freeze<T>(value:T):T { if(value&&typeof value==='object'){Object.values(value).forEach(freeze);Object.freeze(value);}return value; }
it('EMT-02-C EMT-15-A frozen valid, invalid and partial inputs repeat without mutation or reordering',()=>{
  for(const mode of ['valid','partial','invalid']){
    const r=collar();r.scenarios.push({...structuredClone(r.scenarios[0]),scenarioId:id(41)});r.composition.legs.reverse();
    if(mode==='partial')r.composition.legs[0].contract.exerciseStyle='AMERICAN';if(mode==='invalid')r.composition.legs=[];
    const before=structuredClone(r);freeze(r);const first=evaluate(r);expect(evaluate(r)).toEqual(first);expect(r).toEqual(before);
    if(Array.isArray(first)){expect(first).toHaveLength(2);first.forEach((out,i)=>{expect(EuropeanMarkToMarketScenarioResultSchema.safeParse(out).success).toBe(true);if(out.result.availability==='AVAILABLE'){expect(out.result.value.scenario.scenarioId).toBe(r.scenarios[i].scenarioId);expect(out.result.value.optionComponents.map(l=>l.legId)).toEqual(r.composition.legs.map(l=>l.legId));}});}
    else expect(first).toEqual({category:'VALIDATION',reasonCode:'INVALID_INPUT'});
  }
});
it('EMT-15-B imports use only contracts, the pricing API and local responsibilities',()=>{
  const path='projects/packages/quant-core/src/scenarios/markToMarket';
  const sources=readdirSync(path).map(name=>readFileSync(`${path}/${name}`,'utf8')).join('\n');
  expect(sources).not.toMatch(/Date\.now|new Date\(\)|process\.|Math\.random|fetch\(|node:|blackScholes|normalCdf|greeks\/|iv\//);
  const imports=[...sources.matchAll(/from ['"]([^'"]+)/g)].map(m=>m[1]);
  expect(imports.every(x=>x.startsWith('@sixseven/contracts')||x.startsWith('./')||x==='../../pricing/priceEuropeanOption.js')).toBe(true);
});
