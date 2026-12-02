import { SECONDS_PER_ACT365_YEAR, type EuropeanMtmAxis } from '@sixseven/contracts/quant';
import type { ExpiryScenarioSweepRequestSchema, EuropeanMarkToMarketScenarioSweepRequestSchema, ExpiryPayoffRequest } from '@sixseven/contracts/strategies';

type Expiry = ReturnType<typeof ExpiryScenarioSweepRequestSchema.parse>;
type Mtm = ReturnType<typeof EuropeanMarkToMarketScenarioSweepRequestSchema.parse>;
export type ParsedSweep = Expiry | Mtm;
export type GeneratedScenario = ExpiryPayoffRequest['scenarios'][number];
export function generateScenarios(request: ParsedSweep): GeneratedScenario[] {
  const result: GeneratedScenario[] = [];
  const secondLength = request.axes.length === 1 ? 1 : request.axes[1].values.length;
  for (let i = 0; i < request.axes[0].values.length; i++) {
    for (let j = 0; j < secondLength; j++) {
      const index = i * secondLength + j;
      const base = request.baseScenario;
      const scenario = { ...base, scenarioId: '00000000-0000-8000-8000-' + index.toString(16).padStart(12, '0'),
        assumptions: base.assumptions.availability === 'AVAILABLE'
          ? { ...base.assumptions, value: { ...base.assumptions.value } } : { ...base.assumptions, reason: { ...base.assumptions.reason } } };
      request.axes.forEach((axis, a) => {
        const value = axis.values[a === 0 ? i : j]!;
        switch (axis.dimension) {
          case 'TERMINAL_SPOT': case 'SPOT': scenario.underlyingPrice = value as number; break;
          case 'VALUATION_TIME':
            scenario.scenarioAt = value as string;
            if (scenario.assumptions.availability === 'AVAILABLE')
              scenario.assumptions.value.timeToExpiryYears = (Date.parse(scenario.expirationAt) - Date.parse(scenario.scenarioAt)) / 1000 / SECONDS_PER_ACT365_YEAR;
            break;
          default:
            if (scenario.assumptions.availability === 'AVAILABLE') {
              const fields = { VOLATILITY: 'volatilityAnnual', RATE: 'riskFreeRateAnnual', DIVIDEND_YIELD: 'dividendYieldAnnual' } as const;
              scenario.assumptions.value[fields[axis.dimension as Exclude<EuropeanMtmAxis['dimension'], 'SPOT' | 'VALUATION_TIME'>]] = value as number;
            }
        }
      });
      result.push(scenario);
    }
  }
  return result;
}
