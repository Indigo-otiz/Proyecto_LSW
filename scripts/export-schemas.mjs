import fs from 'node:fs';
import path from 'node:path';
import {fileURLToPath} from 'node:url';
import {z} from 'zod';
import * as c from '@sixseven/contracts';
const root=path.resolve(path.dirname(fileURLToPath(import.meta.url)),'..');
export const SCHEMA_REGISTRY={OptionContract:c.OptionContractSchema,ValuationInput:c.ValuationInputSchema,PricingRequest:c.PricingRequestSchema,PricingResult:c.PricingResultSchema,GreeksResult:c.GreeksResultSchema,ImpliedVolatilityRequest:c.ImpliedVolatilityRequestSchema,ImpliedVolatilityResult:c.ImpliedVolatilityResultSchema,ScenarioResult:c.ScenarioResultSchema,PnlRequest:c.PnlRequestSchema,PnlResult:c.PnlResultSchema,AnalysisDraft:c.AnalysisDraftSchema,Readiness:c.ReadinessResultSchema,StrategyResult:c.StrategyResultSchema,OptionChain:c.OptionChainSchema,MarketMetadata:c.MarketMetadataSchema,StrategyDefinition:c.StrategyDefinitionSchema,MarketSnapshot:c.MarketSnapshotSchema,AnalysisResult:c.AnalysisResultModelSchema,OperationFlow:c.OperationFlowSchema,PageRequest:c.PageRequestSchema,BatchEnvelope:c.BatchEnvelopeSchema,PublicError:c.PublicErrorSchema,ApiMetadata:c.ApiMetadataSchema};
export function exportSchemas(){return Object.fromEntries(Object.entries(SCHEMA_REGISTRY).map(([name,schema])=>[name,z.toJSONSchema(schema,{io:'input',target:'draft-2020-12',unrepresentable:'throw'})]));}
if(process.argv[1]&&path.resolve(process.argv[1])===fileURLToPath(import.meta.url)){
 const destination=path.join(root,'docs/api/schemas.json');
 fs.writeFileSync(destination,JSON.stringify(exportSchemas(),null,2)+'\n');
 console.log('Exported structural schemas; runtime invariants remain required.');
}
