import { available, unavailable, type DomainFailure } from '@sixseven/contracts/common';
import { ExpiryScenarioSweepRequestSchema, EuropeanMarkToMarketScenarioSweepRequestSchema,
  type StrategyComposition, type PnlRequest } from '@sixseven/contracts/strategies';
import type { EuropeanMtmAxis } from '@sixseven/contracts/quant';
import { makeRequest } from '../markToMarket/fixtures.js';

export const kinds = ['LONG_CALL','LONG_PUT','SHORT_CALL','SHORT_PUT','COVERED_CALL','CASH_SECURED_PUT','PROTECTIVE_PUT','COLLAR'] as const;
export const manualIds = [
  '00000000-0000-8000-8000-000000000000','00000000-0000-8000-8000-000000000001',
  '00000000-0000-8000-8000-000000000002','00000000-0000-8000-8000-000000000003',
  '00000000-0000-8000-8000-000000000004','00000000-0000-8000-8000-000000000005',
] as const;
export function mtm(kind: StrategyComposition['kind'] = 'LONG_CALL', axes: readonly EuropeanMtmAxis[] = [{ dimension:'SPOT', values:[120,80,100] }]) {
  const { scenarios, ...fields } = makeRequest(kind);
  const { scenarioId: _id, ...baseScenario } = scenarios[0];
  return EuropeanMarkToMarketScenarioSweepRequestSchema.parse({ ...fields, mode:'EUROPEAN_MTM', baseScenario, axes });
}
export function expiry(kind: StrategyComposition['kind'] = 'LONG_CALL', values: readonly number[] = [0,80,100,120]) {
  const r = makeRequest(kind);
  const { scenarios, ...fields } = r;
  const { scenarioId: _id, ...baseScenario } = scenarios[0];
  return ExpiryScenarioSweepRequestSchema.parse({ ...fields, mode:'EXPIRY',
    baseScenario:{ ...baseScenario, scenarioAt:baseScenario.expirationAt, valuationMode:'EXPIRY_PAYOFF', assumptions:unavailable('NOT_APPLICABLE') },
    axes:[{ dimension:'TERMINAL_SPOT', values }] });
}
export function fields(r: ReturnType<typeof mtm> | ReturnType<typeof expiry>) {
  return { inputId:r.inputId, composition:r.composition, valuationAt:r.valuationAt, fees:r.fees, contractVersion:r.contractVersion };
}
export type ManualChange = { spot?:number; sigma?:number; at?:string; years?:number; r?:number; q?:number };
// Independent explicit points: reads no axes, calls no production generator, uses literal fixture ids.
export function manualMtm(r: ReturnType<typeof mtm>, changes: readonly ManualChange[]): PnlRequest['scenarios'] {
  return changes.map((change, i) => ({ ...r.baseScenario, scenarioId:manualIds[i]!,
    scenarioAt:change.at ?? r.baseScenario.scenarioAt, underlyingPrice:change.spot ?? r.baseScenario.underlyingPrice,
    assumptions:available({ ...r.baseScenario.assumptions.value,
      volatilityAnnual:change.sigma ?? r.baseScenario.assumptions.value.volatilityAnnual,
      riskFreeRateAnnual:change.r ?? r.baseScenario.assumptions.value.riskFreeRateAnnual,
      dividendYieldAnnual:change.q ?? r.baseScenario.assumptions.value.dividendYieldAnnual,
      timeToExpiryYears:change.years ?? r.baseScenario.assumptions.value.timeToExpiryYears }) }));
}
export function manualExpiry(r: ReturnType<typeof expiry>, spots: readonly number[]): PnlRequest['scenarios'] {
  return spots.map((spot, i) => ({ ...r.baseScenario, scenarioId:manualIds[i]!, underlyingPrice:spot }));
}
export function success<T>(output:T|DomainFailure): T {
  if (output && typeof output==='object' && 'category' in output) throw Error('Unexpected fixture DomainFailure');
  return output as T;
}
export function changed(path: string, value: unknown, base: unknown = mtm()): unknown {
  const clone = structuredClone(base) as Record<string, unknown>, parts = path.split('.');
  let target = clone;
  for (const key of parts.slice(0,-1)) target = target[key] as Record<string,unknown>;
  target[parts.at(-1)!] = value;
  return clone;
}
export function freeze<T>(input:T):T {
  if (input && typeof input==='object') { Object.values(input).forEach(freeze);Object.freeze(input); }
  return input;
}
export const oneDimensional = [
  { name:'SPOT', axis:{dimension:'SPOT',values:[120,80,100]}, changes:[{spot:120},{spot:80},{spot:100}] },
  { name:'VOLATILITY', axis:{dimension:'VOLATILITY',values:[.4,.2]}, changes:[{sigma:.4},{sigma:.2}] },
  { name:'VALUATION_TIME', axis:{dimension:'VALUATION_TIME',values:['2027-01-01T00:00:00Z','2026-01-01T00:00:00Z']}, changes:[{at:'2027-01-01T00:00:00.000Z',years:0},{at:'2026-01-01T00:00:00.000Z',years:1}] },
  { name:'RATE', axis:{dimension:'RATE',values:[.02,-.01,0]}, changes:[{r:.02},{r:-.01},{r:0}] },
  { name:'DIVIDEND_YIELD', axis:{dimension:'DIVIDEND_YIELD',values:[.02,0]}, changes:[{q:.02},{q:0}] },
] satisfies {name:string;axis:EuropeanMtmAxis;changes:ManualChange[]}[];
export const grids = [
  { name:'SPOT x VOLATILITY', axes:[{dimension:'SPOT',values:[90,100]},{dimension:'VOLATILITY',values:[.2,.3,.4]}],
    changes:[{spot:90,sigma:.2},{spot:90,sigma:.3},{spot:90,sigma:.4},{spot:100,sigma:.2},{spot:100,sigma:.3},{spot:100,sigma:.4}],
    shape:[2,3], coordinates:[[0,0],[0,1],[0,2],[1,0],[1,1],[1,2]] },
  { name:'SPOT x VALUATION_TIME', axes:[{dimension:'SPOT',values:[90,100]},{dimension:'VALUATION_TIME',values:['2026-01-01T00:00:00Z','2027-01-01T00:00:00Z']}],
    changes:[{spot:90,at:'2026-01-01T00:00:00.000Z',years:1},{spot:90,at:'2027-01-01T00:00:00.000Z',years:0},{spot:100,at:'2026-01-01T00:00:00.000Z',years:1},{spot:100,at:'2027-01-01T00:00:00.000Z',years:0}],
    shape:[2,2], coordinates:[[0,0],[0,1],[1,0],[1,1]] },
  { name:'RATE x DIVIDEND_YIELD', axes:[{dimension:'RATE',values:[-.01,.05]},{dimension:'DIVIDEND_YIELD',values:[0,.02]}],
    changes:[{r:-.01,q:0},{r:-.01,q:.02},{r:.05,q:0},{r:.05,q:.02}],
    shape:[2,2], coordinates:[[0,0],[0,1],[1,0],[1,1]] },
] satisfies {name:string;axes:EuropeanMtmAxis[];changes:ManualChange[];shape:number[];coordinates:number[][]}[];
