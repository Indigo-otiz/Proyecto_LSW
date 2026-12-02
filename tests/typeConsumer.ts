import type {Availability,PnlRequest,StrategyResult,MarketDataPort,DatabaseConnectionPort,AnalysisDraft,PageResult,BatchResult} from '@sixseven/contracts';
import {priceEuropeanOption,calculateEuropeanOptionGreeks,priceOptionBinomialCrr,type PricingRequest,type PricingResult,type GreeksResult,type BinomialPricingRequest,type BinomialPricingResult} from '@sixseven/quant-core';
import {BinomialPricingRequestSchema} from '@sixseven/contracts/quant';
import type {DomainFailure} from '@sixseven/contracts/common';
import {PricingRequestSchema} from '@sixseven/contracts/quant';
import { calculateEuropeanImpliedVolatility, type ImpliedVolatilityRequest, type ImpliedVolatilityResult } from '@sixseven/quant-core';
import { ImpliedVolatilityRequestSchema } from '@sixseven/contracts/quant';
import { EuropeanMarkToMarketRequestSchema } from '@sixseven/contracts/strategies';
import { EuropeanMarkToMarketScenarioResultSchema } from '@sixseven/contracts/quant';
import { evaluateEuropeanMarkToMarketScenarios, type EuropeanMarkToMarketRequest, type EuropeanMarkToMarketScenarioResult } from '@sixseven/quant-core';
import type {MarketSnapshotRepositoryPort} from '../projects/rest-api/options_api/src/repositories/ports.js';
import {successResponse,type ApiMetadata,type ApiResponse} from '@sixseven/contracts/rest';
type Consumer={pnl:PnlRequest;strategy:StrategyResult;pricing:PricingRequest;price:PricingResult;market:MarketDataPort;connection:DatabaseConnectionPort;draft:AnalysisDraft;page:PageResult<AnalysisDraft>;batch:BatchResult<AnalysisDraft>};
export type PublicConsumer=Consumer;
// Read-only provider consumers compile without native DTOs, endpoints or credentials.
import type {MarketDataRequestContext,MarketInstrumentRegistryPort,MarketDataObservationContextPort,ChainQuery,OptionChain,BrokerOutcome} from '@sixseven/contracts/market-data';
import {createAlpacaMarketDataAdapter} from '../projects/rest-api/options_api/dist/adapters/brokers/alpaca.js';
const disabledMarket:MarketDataPort=createAlpacaMarketDataAdapter();
declare const marketQuery:ChainQuery,marketContext:MarketDataRequestContext;
const marketPage:Promise<BrokerOutcome<OptionChain>>=disabledMarket.getOptionChain(marketQuery,marketContext);
declare const instrumentRegistry:MarketInstrumentRegistryPort,observationPort:MarketDataObservationContextPort;
void [marketPage,instrumentRegistry,observationPort];
// @ts-expect-error Read-only market ports expose no execution capability.
disabledMarket.submitOrder;
// V-BSP-8.1: independent ESM consumer, normalized by the existing public schema.
const pricingFunction:(input:PricingRequest)=>PricingResult|DomainFailure=priceEuropeanOption;
const request=PricingRequestSchema.parse({modelId:'BLACK_SCHOLES',contractVersion:'1.0.0',valuation:{
 inputId:'10000000-0000-4000-8000-000000000001',
 contract:{contractId:'10000000-0000-4000-8000-000000000002',underlyingSymbol:'SPY',optionType:'CALL',exerciseStyle:'EUROPEAN',strike:100,expirationAt:'2027-01-01T00:00:00Z',multiplier:10,currency:'USD'},
 spot:100,valuationAt:'2026-01-01T00:00:00Z',volatilityAnnual:.20,riskFreeRateAnnual:.05,dividendYieldAnnual:0,
}});
const pricingOutcome=pricingFunction(request);
// EMT-01-A: independent consumer of the emitted root ESM API and schemas.
const mtmFunction: (input: EuropeanMarkToMarketRequest) => EuropeanMarkToMarketScenarioResult[] | DomainFailure = evaluateEuropeanMarkToMarketScenarios;
const mtmRequest = EuropeanMarkToMarketRequestSchema.parse({
 inputId: request.valuation.inputId, contractVersion:'1.0.0', valuationAt:'2025-12-31T00:00:00Z', fees:{amount:5,currency:'USD'},
 composition:{compositionId:'10000000-0000-4000-8000-000000000010',kind:'LONG_CALL',definitionVersion:'1.0.0',underlyingSymbol:'SPY',currency:'USD',
  legs:[{legId:'10000000-0000-4000-8000-000000000011',contract:request.valuation.contract,side:'LONG',contractQuantity:3,
   entryPremiumPerUnit:{availability:'AVAILABLE',value:2,reason:null},openedAt:{availability:'UNAVAILABLE',value:null,reason:{code:'NOT_PROVIDED'}}}],
  underlyingPosition:{availability:'UNAVAILABLE',value:null,reason:{code:'NOT_APPLICABLE'}}},
 scenarios:[{scenarioId:'10000000-0000-4000-8000-000000000040',scenarioAt:request.valuation.valuationAt,expirationAt:request.valuation.contract.expirationAt,
  underlyingPrice:100,valuationMode:'MARK_TO_MARKET',assumptions:{availability:'AVAILABLE',value:{volatilityAnnual:.2,riskFreeRateAnnual:.05,dividendYieldAnnual:0,timeToExpiryYears:1},reason:null}}],
});
const mtmOutcome = mtmFunction(mtmRequest);
if (Array.isArray(mtmOutcome)) for (const raw of mtmOutcome) {
 const parsed = EuropeanMarkToMarketScenarioResultSchema.parse(raw);
 if (parsed.result.availability === 'AVAILABLE' && parsed.result.value.netPnl.availability === 'AVAILABLE') {
  const net: number = parsed.result.value.netPnl.value; void net;
 }
} else { const failure: DomainFailure = mtmOutcome; void failure; }
const { volatilityAnnual: _sigma, ...ivValuation } = request.valuation;
const ivFunction: (input: ImpliedVolatilityRequest) => ImpliedVolatilityResult | DomainFailure = calculateEuropeanImpliedVolatility;
const ivRequest = ImpliedVolatilityRequestSchema.parse({ valuation: ivValuation, targetPremiumPerUnit: 10.450583572185566782,
 targetPriceSource: 'INPUT', solverOptions: { priceTolerance: 1e-10, volatilityTolerance: 1e-10, maxIterations: 200 }, contractVersion: '1.0.0' });
const ivOutcome = ivFunction(ivRequest);
if ('category' in ivOutcome) { const failure: DomainFailure = ivOutcome; void failure; }
else if (ivOutcome.result.availability === 'AVAILABLE') { const sigma: number = ivOutcome.result.value.volatilityAnnual; void sigma; }
if('category' in pricingOutcome){const failure:DomainFailure=pricingOutcome;void failure;}
else{const result:PricingResult=pricingOutcome;void result;}
// V-BSG-8.1: the additive Greek function consumes the same normalized request.
const greeksFunction:(input:PricingRequest)=>GreeksResult|DomainFailure=calculateEuropeanOptionGreeks;
const greeksOutcome=greeksFunction(request);
if('category' in greeksOutcome){const failure:DomainFailure=greeksOutcome;void failure;}
else if(greeksOutcome.result.availability==='AVAILABLE'){
 const greek=greeksOutcome.result.value.delta;
 if(greek.availability==='AVAILABLE'){const delta:number=greek.value;void delta;}
 else{const absent:null=greek.value;void absent;}
}
// @ts-expect-error Raw input without derived T is not the normalized PricingRequest.
const missingDerivedTime:PricingRequest={...request,valuation:{inputId:request.valuation.inputId,contract:request.valuation.contract,spot:100,valuationAt:request.valuation.valuationAt,volatilityAnnual:.20,riskFreeRateAnnual:.05,dividendYieldAnnual:0}};
// @ts-expect-error CDF stays private to the Quant Core package.
import type {normalCdf} from '@sixseven/quant-core';
// @ts-expect-error PDF and log-density also stay private.
import type {normalPdf} from '@sixseven/quant-core';
// @ts-expect-error Weighted-tail helpers are never public API.
import type {normalLogCdf} from '@sixseven/quant-core';
// @ts-expect-error AVAILABLE cannot carry null.
const badAvailability:Availability<number>={availability:'AVAILABLE',value:null,reason:null};
declare const snapshotPort:MarketSnapshotRepositoryPort;
// @ts-expect-error Immutable histories have no patch port.
snapshotPort.patch;
declare const metadata:ApiMetadata;
// @ts-expect-error Successful payloads cannot be null.
successResponse(null,metadata);
// @ts-expect-error Successful payloads cannot be undefined.
successResponse(undefined,metadata);
// @ts-expect-error Success branches cannot carry null even if T includes null.
const badResponse:ApiResponse<string|null>={data:null,metadata,error:null};
// MN-12: market-data normalization is public through the existing subpath and the package root.
import {normalizeOptionChain,normalizeOptionContract,normalizeUnderlyingQuote,type ChainNormalizationOutcome,type NormalizationOutcome,type NormalizationRejection} from '@sixseven/contracts/market-data';
import {normalizeOptionChain as rootNormalizeChain} from '@sixseven/contracts';
import type {NormalizedOption,UnderlyingQuote} from '@sixseven/contracts/market-data';
const normalizeChain:(raw:unknown)=>ChainNormalizationOutcome=normalizeOptionChain;
const normalizeOption:(raw:unknown)=>NormalizationOutcome<NormalizedOption>=normalizeOptionContract;
const normalizeQuote:(raw:unknown)=>NormalizationOutcome<UnderlyingQuote>=normalizeUnderlyingQuote;
const rootChain:typeof normalizeChain=rootNormalizeChain;
const rejectionIssues=(r:NormalizationRejection)=>r.issues.map(i=>i.code);
void [normalizeOption,normalizeQuote,rootChain,rejectionIssues];
export {};

// Terminal scenario contracts and implementation are usable only through public exports.
import { ExpiryPayoffRequestSchema, type ExpiryPayoffRequest } from '@sixseven/contracts/strategies';
import { ExpiryScenarioResultSchema, type ExpiryScenarioResult } from '@sixseven/contracts/quant';
import { evaluateExpiryPayoffScenarios } from '@sixseven/quant-core';
declare const expiryInput:ExpiryPayoffRequest;
const normalizedExpiry:ExpiryPayoffRequest=ExpiryPayoffRequestSchema.parse(expiryInput);
const expiryOutcome:ExpiryScenarioResult[]|DomainFailure=evaluateExpiryPayoffScenarios(normalizedExpiry);
if(Array.isArray(expiryOutcome))for(const scenario of expiryOutcome){
  ExpiryScenarioResultSchema.parse(scenario);
  if(scenario.result.availability==='AVAILABLE'){
    const payload=scenario.result.value;
    if(payload.netPnl.availability==='AVAILABLE'){const net:number=payload.netPnl.value;void net;}
    for(const component of payload.components)if(component.kind==='OPTION'){
      const multiplier:number=component.multiplier;void multiplier;
      // @ts-expect-error Terminal output has grossPnl, never an ambiguous pnl field.
      component.pnl;
    }
  }
}

// SLS-01: Single Leg contracts are usable through public exports.
import { SingleLegRequestSchema, type SingleLegRequest } from '@sixseven/contracts/strategies';
declare const singleLegInput: SingleLegRequest;
const normalizedSingleLeg: SingleLegRequest = SingleLegRequestSchema.parse(singleLegInput);
void normalizedSingleLeg;
import { evaluateSingleLegStrategy } from '@sixseven/quant-core';
const singleLegFunction: (input: SingleLegRequest) => StrategyResult | DomainFailure = evaluateSingleLegStrategy;
const singleLegOutcome = singleLegFunction(normalizedSingleLeg);
if ('category' in singleLegOutcome) { const failure: DomainFailure = singleLegOutcome; void failure; }
else if (singleLegOutcome.result.availability === 'AVAILABLE') {
  const metrics = singleLegOutcome.result.value.metrics;
  if (metrics.maxLoss.availability === 'AVAILABLE' && metrics.maxLoss.value.kind === 'FINITE') {
    const limit: number = metrics.maxLoss.value.value; void limit;
  }
}
// @ts-expect-error F2 is excluded from the SingleLegRequest type.
normalizedSingleLeg.composition.kind = 'COLLAR';
// F2 evaluator: schema, function and result are usable only through public exports.
import { UnderlyingComboRequestSchema, type UnderlyingComboRequest } from '@sixseven/contracts/strategies';
import { evaluateUnderlyingComboStrategy } from '@sixseven/quant-core';
declare const comboInput:UnderlyingComboRequest;
const normalizedCombo:UnderlyingComboRequest=UnderlyingComboRequestSchema.parse(comboInput);
const comboOutcome:StrategyResult|DomainFailure=evaluateUnderlyingComboStrategy(normalizedCombo);
if(!('category' in comboOutcome)){
  void comboOutcome.context.calculationProvenance;
  if(comboOutcome.result.availability==='AVAILABLE'){
    const maxProfit=comboOutcome.result.value.metrics.maxProfit;
    if(maxProfit.availability==='AVAILABLE'&&maxProfit.value.kind==='FINITE'){const finiteProfit:number=maxProfit.value.value;void finiteProfit;}
    // @ts-expect-error reservedCash lives in fundingContext, never in a separate P&L field.
    comboOutcome.result.value.reservedCash;
  }
}

// ESS-01-A: additive, separate sweep contracts, readonly requests, emitted ESM types.
import { ExpiryScenarioSweepRequestSchema, EuropeanMarkToMarketScenarioSweepRequestSchema,
  type ExpiryScenarioSweepRequest, type EuropeanMarkToMarketScenarioSweepRequest } from '@sixseven/contracts/strategies';
import { ExpiryScenarioSweepResultSchema, EuropeanMarkToMarketScenarioSweepResultSchema,
  type ExpiryScenarioSweepResult, type EuropeanMarkToMarketScenarioSweepResult, type EuropeanMtmAxis } from '@sixseven/contracts/quant';
import { evaluateExpiryScenarioSweep, evaluateEuropeanMarkToMarketScenarioSweep, MAX_GENERATED_SCENARIOS } from '@sixseven/quant-core';
declare const expirySweepInput: ExpiryScenarioSweepRequest;
declare const mtmSweepInput: EuropeanMarkToMarketScenarioSweepRequest;
const normalizedExpirySweep = ExpiryScenarioSweepRequestSchema.parse(expirySweepInput);
const normalizedMtmSweep = EuropeanMarkToMarketScenarioSweepRequestSchema.parse(mtmSweepInput);
const expirySweepOutcome: ExpiryScenarioSweepResult | DomainFailure = evaluateExpiryScenarioSweep(normalizedExpirySweep);
const mtmSweepOutcome: EuropeanMarkToMarketScenarioSweepResult | DomainFailure = evaluateEuropeanMarkToMarketScenarioSweep(normalizedMtmSweep);
if (!('category' in expirySweepOutcome)) {
  ExpiryScenarioSweepResultSchema.parse(expirySweepOutcome);
  const terminalSpot: number = expirySweepOutcome.points[0]!.axisValues[0]; void terminalSpot;
}
if (!('category' in mtmSweepOutcome)) {
  EuropeanMarkToMarketScenarioSweepResultSchema.parse(mtmSweepOutcome);
  const spotOrInstant: number | string = mtmSweepOutcome.points[0]!.axisValues[0]; void spotOrInstant;
}
const readonlyAxes = [{ dimension: 'SPOT', values: [80,100,120] }] as const;
evaluateEuropeanMarkToMarketScenarioSweep({ ...mtmSweepInput, axes: readonlyAxes });
const limit: 2500 = MAX_GENERATED_SCENARIOS; void limit;
// @ts-expect-error Expiry cannot accept a MTM mode.
const invalidSweepMode: ExpiryScenarioSweepRequest = { ...expirySweepInput, mode: 'EUROPEAN_MTM' };
// @ts-expect-error Expiry has one terminal axis, not volatility.
const invalidExpiryAxis: ExpiryScenarioSweepRequest = { ...expirySweepInput, axes: [{ dimension: 'VOLATILITY', values: [.2] }] };
// @ts-expect-error Explicit time values are strings, never numeric offsets.
const invalidTimeAxis: EuropeanMtmAxis = { dimension: 'VALUATION_TIME', values: [1] };
// @ts-expect-error Numeric axes cannot contain timestamp strings.
const invalidSpotAxis: EuropeanMtmAxis = { dimension: 'SPOT', values: ['2026-01-01T00:00:00Z'] };
// @ts-expect-error MTM base has available explicit assumptions.
const invalidMtmBase: EuropeanMarkToMarketScenarioSweepRequest = { ...mtmSweepInput, baseScenario: { ...mtmSweepInput.baseScenario, assumptions: { availability:'UNAVAILABLE',value:null,reason:{code:'NOT_PROVIDED'} } } };
// @ts-expect-error Cardinality/generation helpers are internal, not public Quant Core APIs.
import type { generateScenarios } from '@sixseven/quant-core';
// @ts-expect-error Contracts keep their cardinality helper out of public barrels.
import type { sweepCardinality } from '@sixseven/contracts/quant';

// BCR-01 / QC-12: independent typed consumer of priceOptionBinomialCrr.
const binomialRequest: BinomialPricingRequest = BinomialPricingRequestSchema.parse({
  modelId: 'BINOMIAL_CRR', contractVersion: '1.0.0', steps: 100,
  valuation: {
    inputId: '10000000-0000-4000-8000-000000000001',
    contract: { contractId: '10000000-0000-4000-8000-000000000002', underlyingSymbol: 'SPY', optionType: 'CALL', exerciseStyle: 'AMERICAN', strike: 100, expirationAt: '2027-01-01T00:00:00Z', multiplier: 10, currency: 'USD' },
    spot: 100, valuationAt: '2026-01-01T00:00:00Z', volatilityAnnual: 0.20, riskFreeRateAnnual: 0.05, dividendYieldAnnual: 0,
  },
});
const binomialFunction: (input: BinomialPricingRequest) => BinomialPricingResult | import('@sixseven/contracts/common').DomainFailure = priceOptionBinomialCrr;
const binomialOutcome = binomialFunction(binomialRequest);
if ('category' in binomialOutcome) { void binomialOutcome.reasonCode; }
else if (binomialOutcome.result.availability === 'AVAILABLE') {
  const price: number = binomialOutcome.result.value.pricePerUnit;
  const steps: number = binomialOutcome.result.value.assumptions.effectiveSteps;
  void [price, steps];
}

// Exact README example: compile it as part of the independent consumer.
export function expirySweep(raw: unknown) {
  return evaluateExpiryScenarioSweep(ExpiryScenarioSweepRequestSchema.parse(raw));
}
export function europeanSweep(raw: unknown) {
  return evaluateEuropeanMarkToMarketScenarioSweep(EuropeanMarkToMarketScenarioSweepRequestSchema.parse(raw));
}
// historical-backtesting (v2-backtesting-historico): contratos públicos de simulación histórica.
import {BacktestRequestSchema,BacktestAutoRequestSchema,type BacktestRequest,type BacktestResult,type BacktestAutoRequest,type BacktestAutoResult,type BacktestContractsResponse} from '@sixseven/contracts';
const backtestRequest:BacktestRequest=BacktestRequestSchema.parse({symbol:'AAPL',strategy:'COVERED_CALL',entryDate:'2026-07-01',expiration:'2026-08-21',strike:230});
const backtestAuto:BacktestAutoRequest=BacktestAutoRequestSchema.parse({symbol:'AAPL',strategy:'CASH_SECURED_PUT',start:'2025-01-01',end:'2025-12-31'});
declare const backtestResult:BacktestResult,backtestAutoResult:BacktestAutoResult,backtestContracts:BacktestContractsResponse;
void [backtestRequest,backtestAuto,backtestResult,backtestAutoResult,backtestContracts];
import {simulateHistoricalPosition,listEntryContracts,runAutomaticBacktest,type HistoricalDataset} from '@sixseven/quant-core';
declare const backtestDataset:HistoricalDataset;
const backtestSingle:BacktestResult=simulateHistoricalPosition(backtestRequest,backtestDataset);
const backtestList:BacktestContractsResponse=listEntryContracts({symbol:'AAPL',strategy:'COVERED_CALL',entryDate:'2026-07-01'},backtestDataset);
const backtestRun:Promise<BacktestAutoResult>=runAutomaticBacktest(backtestAuto,backtestDataset);
void [backtestSingle,backtestList,backtestRun];
