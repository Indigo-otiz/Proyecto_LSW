import { evaluateExpiryScenarioSweep, evaluateEuropeanMarkToMarketScenarioSweep } from '@sixseven/quant-core';
import type { ExpiryScenarioSweepRequest, EuropeanMarkToMarketScenarioSweepRequest } from '@sixseven/contracts/strategies';
import type { ExpiryScenarioSweepResult, EuropeanMarkToMarketScenarioSweepResult } from '@sixseven/contracts/quant';
import type { DomainFailure } from '@sixseven/contracts/common';

declare const terminal: ExpiryScenarioSweepRequest;
declare const mark: EuropeanMarkToMarketScenarioSweepRequest;
const a: ExpiryScenarioSweepResult|DomainFailure=evaluateExpiryScenarioSweep({...terminal,axes:[{dimension:'TERMINAL_SPOT',values:[0,120,85]}] as const});
const b: EuropeanMarkToMarketScenarioSweepResult|DomainFailure=evaluateEuropeanMarkToMarketScenarioSweep({...mark,axes:[{dimension:'SPOT',values:[120,85]},{dimension:'VALUATION_TIME',values:['2030-01-01T00:00:00Z']}] as const});
if(!('category' in a)){
  const mode:'EXPIRY'=a.mode,spot:number=a.points[0]!.axisValues[0];void mode;void spot;
}
if(!('category' in b)){
  const mode:'EUROPEAN_MTM'=b.mode;void mode;
  if(b.points[0]!.financialResult.result.availability==='AVAILABLE'){
    const time:string=b.points[0]!.financialResult.result.value.baseValuationAt;void time;
  }
}
// @ts-expect-error MTM cannot use the terminal axis.
evaluateEuropeanMarkToMarketScenarioSweep({...mark,axes:[{dimension:'TERMINAL_SPOT',values:[100]}]});
// @ts-expect-error Expiry cannot use a pricing axis.
evaluateExpiryScenarioSweep({...terminal,axes:[{dimension:'SPOT',values:[100]}]});
// @ts-expect-error 3D is not a permitted tuple shape.
evaluateEuropeanMarkToMarketScenarioSweep({...mark,axes:[{dimension:'SPOT',values:[100]},{dimension:'RATE',values:[0]},{dimension:'VOLATILITY',values:[.2]}]});
// @ts-expect-error Expiry has exactly one axis.
evaluateExpiryScenarioSweep({...terminal,axes:[{dimension:'TERMINAL_SPOT',values:[100]},{dimension:'TERMINAL_SPOT',values:[110]}]});
// @ts-expect-error Request fields are readonly.
terminal.baseScenario.underlyingPrice=123;
// @ts-expect-error Axis values are readonly.
mark.axes[0].values.push(123);
// @ts-expect-error Explicit time values are timestamps, not day counts.
evaluateEuropeanMarkToMarketScenarioSweep({...mark,axes:[{dimension:'VALUATION_TIME',values:[30]}]});
// Duplicate dimensions and exact duplicate values are intentionally checked at runtime.
evaluateEuropeanMarkToMarketScenarioSweep({...mark,axes:[{dimension:'SPOT',values:[100]},{dimension:'SPOT',values:[110]}]});
