export type { OptionContract, ValuationInput, PricingRequest, PricingResult, BinomialPricingRequest, BinomialPricingResult, GreeksResult, ImpliedVolatilityRequest, ImpliedVolatilityResult, PnlResult, ScenarioResult } from '@sixseven/contracts/quant';
export { priceOptionBinomialCrr } from './pricing/binomial/priceOptionBinomialCrr.js';
export const QUANT_CORE_CAPABILITIES = Object.freeze({ pricing:'IMPLEMENTED', greeks:'IMPLEMENTED', impliedVolatility:'IMPLEMENTED', binomial:'IMPLEMENTED', pnl:'NOT_IMPLEMENTED', expiryPayoffScenarios:'IMPLEMENTED', europeanMarkToMarketScenarios:'IMPLEMENTED', underlyingComboStrategies:'IMPLEMENTED', singleLegStrategies:'IMPLEMENTED', europeanScenarioSweeps:'IMPLEMENTED' } as const);
export type {PnlRequest,StrategyResult,StrategyComposition} from '@sixseven/contracts/strategies';
export { priceEuropeanOption } from './pricing/priceEuropeanOption.js';
export { calculateEuropeanOptionGreeks } from './greeks/calculateEuropeanOptionGreeks.js';
export { calculateEuropeanImpliedVolatility } from './iv/calculateEuropeanImpliedVolatility.js';
export { evaluateExpiryPayoffScenarios } from './expiry/evaluateExpiryPayoffScenarios.js';
export type { ExpiryPayoffRequest } from '@sixseven/contracts/strategies';
export type { ExpiryScenarioResult, ExpiryScenarioPayload, ExpiryComponent } from '@sixseven/contracts/quant';

export { evaluateEuropeanMarkToMarketScenarios } from './scenarios/markToMarket/evaluateEuropeanMarkToMarketScenarios.js';
export type { EuropeanMarkToMarketRequest } from '@sixseven/contracts/strategies';
export type { EuropeanMarkToMarketScenarioResult, EuropeanMarkToMarketScenarioPayload } from '@sixseven/contracts/quant';
export { MAX_GENERATED_SCENARIOS } from '@sixseven/contracts/quant';
export type { ExpiryScenarioSweepResult, EuropeanMarkToMarketScenarioSweepResult } from '@sixseven/contracts/quant';
export type { ExpiryScenarioSweepRequest, EuropeanMarkToMarketScenarioSweepRequest } from '@sixseven/contracts/strategies';
export { evaluateExpiryScenarioSweep } from './scenarios/sweeps/evaluateExpiryScenarioSweep.js';
export { evaluateEuropeanMarkToMarketScenarioSweep } from './scenarios/sweeps/evaluateEuropeanMarkToMarketScenarioSweep.js';

export { evaluateSingleLegStrategy } from './strategies/singleLeg/evaluateSingleLegStrategy.js';
export type { SingleLegRequest } from '@sixseven/contracts/strategies';
export { evaluateUnderlyingComboStrategy } from './strategies/underlyingCombo/evaluateUnderlyingComboStrategy.js';
export type { UnderlyingComboRequest } from '@sixseven/contracts/strategies';

export {
  ACADEMIC_POLICY_C05,
  ACADEMIC_POLICY_C05_ID,
  ACADEMIC_POLICY_C05_VERSION,
  CoreRegistry,
  coreRegistry,
  calculateConfluenceScore,
  fundamentalCore,
  indicadoresPlugin,
  institucionalCore,
  monteCarloPlugin,
  noticiasPlugin,
  observeCcTrend,
  observeCspSupport,
  observeFundamentalEligibility,
  strategyPropiaCore,
  technicalCore,
  INDICADORES_DEFAULT_PARAMETERS,
  USER_MODIFIED_POLICY_SUFFIX,
  dominantIndicadoresHistoryParameter,
  requiredIndicadoresBars,
  validateFundamentalPolicy,
  validateIndicadoresParameters,
  validateInstitutionalPolicy,
} from './cores/index.js';
export type * from './cores/index.js';


export { simulateHistoricalPosition, listEntryContracts, runAutomaticBacktest, requiredWarmupSessions, checkUnderlyingCoverage, isMonthlyExpiration } from './backtesting/index.js';
export type { HistoricalDataset, UnderlyingBar, OptionContractInfo, OptionBar, CoverageInput, CoverageIssue, AutomaticRunOptions } from './backtesting/index.js';
