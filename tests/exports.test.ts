import {it,expect} from 'vitest';
import {spawnSync} from 'node:child_process';
import * as c from '@sixseven/contracts';
// V-8.1 compiles an independent consumer with tsc and runs the architecture inspection: measured 5.1-7.3 s (limit 5 s was marginal).
// 60 s leaves ~8x margin. Only V-8.1; V-8.2 and V-8.3 keep the default limit.
const V81_TIMEOUT_MS=60_000;
it('V-8.3 exports structural JSON without permissive fallback and retains runtime cross-checks',async()=>{
 const {exportSchemas}=await import('../scripts/export-schemas.mjs');
 const schemas=exportSchemas();
 expect(Object.keys(schemas).length).toBeGreaterThan(20);
 expect(schemas.OptionContract.additionalProperties).toBe(false);
 expect(schemas.PricingResult).toHaveProperty('properties.context');
 expect(c.ValuationInputSchema.safeParse({inputId:'10000000-0000-4000-8000-000000000001',contract:{contractId:'10000000-0000-4000-8000-000000000002',underlyingSymbol:'SPY',optionType:'CALL',exerciseStyle:'EUROPEAN',strike:100,expirationAt:'2027-01-01T00:00:00Z',multiplier:100,currency:'USD'},spot:100,valuationAt:'2026-01-01T00:00:00Z',timeToExpiryYears:2,volatilityAnnual:.2,riskFreeRateAnnual:.05,dividendYieldAnnual:0}).success).toBe(false);
});
it('V-8.2 validates documented common/result examples and public subpaths',async()=>{
 const fs=await import('node:fs');const examples=JSON.parse(fs.readFileSync('docs/api/contract-examples.json','utf8'));
 expect(c.availabilitySchema(c.FiniteNumberSchema).safeParse(examples.availability).success).toBe(true);
 expect(c.AvailableBoundSchema.safeParse(examples.bound).success).toBe(true);
 expect(c.pageResultSchema(c.MoneySchema).safeParse(examples.page).success).toBe(true);
 expect(c.PricingResultSchema.safeParse(examples.pricingResult).success).toBe(true);
 expect(examples.pricingResult.context.calculationProvenance.kind).toBe('NONE');
});
it('V-8.1 exposes complete public ESM contracts and compiles an independent typed consumer',async()=>{
 const core=await import('@sixseven/quant-core');
 expect(core.QUANT_CORE_CAPABILITIES.pnl).toBe('NOT_IMPLEMENTED');
 for(const name of ['PnlRequestSchema','StrategyResultSchema','OptionChainSchema','OperationFlowSchema','ApiMetadataSchema','normalizeUnderlyingQuote','normalizeOptionContract','normalizeOptionChain','BacktestRequestSchema','BacktestResultSchema','BacktestContractsQuerySchema','BacktestContractsResponseSchema','BacktestAutoRequestSchema','BacktestAutoResultSchema','pickBacktestReason'])expect(name in c).toBe(true);
 const out=spawnSync(process.execPath,['node_modules/typescript/bin/tsc','-p','tests/tsconfig.consumer.json'],{encoding:'utf8'});
 expect(out.stdout+out.stderr).toBe('');expect(out.status).toBe(0);
 const {inspectWorkspace}=await import('../scripts/check-architecture.mjs');expect(inspectWorkspace()).toEqual([]);
},V81_TIMEOUT_MS);
