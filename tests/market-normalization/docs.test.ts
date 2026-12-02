import {it,expect} from 'vitest';
import fs from 'node:fs';
import * as m from '@sixseven/contracts/market-data';
const readme=fs.readFileSync('projects/packages/contracts/README.md','utf8');
const section=readme.slice(readme.indexOf('## Normalización de datos de mercado'));
const example=()=>{const match=/```json\n([\s\S]*?)\n```/.exec(section);if(!match?.[1])throw new Error('README example missing');return JSON.parse(match[1]) as Record<string,unknown>;};
it('documents a README example that validates and normalizes as described',()=>{
const r=m.normalizeOptionChain(example());
if(r.status!=='SUCCESS')throw new Error('README example must normalize: '+JSON.stringify(r.error));
expect([r.received,r.accepted,r.rejected]).toEqual([1,1,0]);
const option=r.data.contracts[0]!;
expect(option.volatilityAnnual.value).toBe(0.25);
expect(option.greeks.value!.vegaPerPercentagePoint.value).toBe(0.4);
expect(option.greeks.value!.thetaPerDay.value).toBe(-0.1);
expect(option.quote.marketPremiumPerUnit.value).toMatchObject({premiumPerUnit:1.5,selection:'MID'});
expect(option.quote.marketMetadata.freshness).toBe('FRESH');
expect(option.greeks.value!.gamma.reason?.code).toBe('NOT_PROVIDED');
});
it('lists every supported unit, issue code and failure reason in the README',()=>{
for(const unit of ['FRACTION','PERCENT','PER_UNIT_SPOT','PER_CURRENCY','PER_ABSOLUTE_IV','PER_PERCENTAGE_POINT','PER_ABSOLUTE_RATE','PER_YEAR','PER_CALENDAR_DAY','USD','ADVANCE_VALUATION','LONG_PER_UNIT_UNDERLYING'])expect(section,unit).toContain(unit);
const codes:m.NormalizationIssueCode[]=['REQUIRED','NULL_NOT_ALLOWED','INVALID_VALUE','UNKNOWN_KEY','UNIT_REQUIRED','UNKNOWN_UNIT','UNSUPPORTED_THETA_DIRECTION','UNSUPPORTED_GREEKS_BASIS','EMPTY_GREEKS','INCONSISTENT_UNDERLYING','INCONSISTENT_CURRENCY','DUPLICATE_CONTRACT_ID','UNSUPPORTED_PAYLOAD_FORMAT','UNSUPPORTED_PAYLOAD_VERSION','UNSUPPORTED_PROVENANCE'];
for(const code of codes)expect(section,code).toContain(code);
for(const reason of ['INVALID_PAYLOAD','OUTPUT_CONTRACT_VIOLATION'])expect(section,reason).toContain(reason);
});
it('describes MID as derived, the SUCCESS semantics and the provider boundary',()=>{
expect(section).toContain('valor **derivado**');
expect(section).toContain('rejected === 0');
expect(section).toContain('no respuestas reales de proveedor');
expect(section).toContain('integración de cada proveedor');
const brokers=fs.readFileSync('projects/rest-api/options_api/src/adapters/brokers/README.md','utf8');
expect(brokers).toContain('no son adaptadores');
expect(brokers).toContain('integración de cada proveedor');
});
it('links the brokers README to an existing contracts README',()=>{
expect(fs.existsSync('projects/packages/contracts/README.md')).toBe(true);
const brokers=fs.readFileSync('projects/rest-api/options_api/src/adapters/brokers/README.md','utf8');
expect(brokers).toContain('../../../../../packages/contracts/README.md');
});
