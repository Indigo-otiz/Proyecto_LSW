import {CONTRACT_VERSION,UuidSchema,available,unavailable} from '../../common/index.js';
import {OptionChainSchema} from '../chain.js';
import {NormalizedOptionSchema,type NormalizedOption} from '../quotes.js';
import {buildMetadata,openPayload} from './envelope.js';
import {IssueLog,internalFailure,validationFailure} from './issues.js';
import {readOption} from './option.js';
import {field,instant,parse} from './reader.js';
import type {ChainNormalizationOutcome,NormalizationRejection} from './types.js';
import {z} from 'zod';
const CursorSchema=z.string().min(1);
const failure=(error:ReturnType<typeof internalFailure>):ChainNormalizationOutcome=>({status:'FAILURE',data:null,rejections:[],error});
// Normalizes a chain. Envelope errors fail the operation; an invalid contract is excluded and reported in rejections.
// SUCCESS means a valid envelope and a valid OptionChain, not that every contract was accepted: check `rejected`.
export function normalizeOptionChain(raw:unknown):ChainNormalizationOutcome{
const log=new IssueLog();
const opened=openPayload(log,raw,['snapshotId','marketTimestamp','expirationFilter','nextCursor','contracts']);
if(!opened)return failure(validationFailure(log.list));
const {r,env}=opened;
const snapshotId=parse(log,UuidSchema,field(log,r,'','snapshotId',true),'snapshotId');
const chainTimestamp=field(log,r,'','marketTimestamp',false);
const marketTimestamp=chainTimestamp===undefined?undefined:instant(log,chainTimestamp,'marketTimestamp');
const filter=field(log,r,'','expirationFilter',false);
const expirationFilter=filter===undefined?undefined:instant(log,filter,'expirationFilter');
const cursor=field(log,r,'','nextCursor',false);
const nextCursor=cursor===undefined?undefined:parse(log,CursorSchema,cursor,'nextCursor');
const rows=field(log,r,'','contracts',true);
if(rows!==undefined&&!Array.isArray(rows))log.add('contracts','INVALID_VALUE');
if(!log.ok||snapshotId===undefined||!Array.isArray(rows))return failure(validationFailure(log.list));
const contracts:NormalizedOption[]=[];
const rejections:NormalizationRejection[]=[];
const seen=new Set<string>();
rows.forEach((row:unknown,index:number)=>{
const rowLog=new IssueLog();
const option=readOption(rowLog,row,'',env);
if(option&&seen.has(option.contract.contractId))rowLog.add('contractId','DUPLICATE_CONTRACT_ID');
if(option&&rowLog.ok){seen.add(option.contract.contractId);contracts.push(option);}
else rejections.push({index,issues:rowLog.list});
});
if(contracts.some(c=>!NormalizedOptionSchema.safeParse(c).success))return failure(internalFailure());
const parsed=OptionChainSchema.safeParse({
snapshotId,underlyingSymbol:env.underlyingSymbol,currency:env.currency,contractVersion:CONTRACT_VERSION,
marketMetadata:buildMetadata(env,marketTimestamp),contracts,
filtersApplied:{expirationAt:expirationFilter===undefined?unavailable('NOT_PROVIDED'):available(expirationFilter)},
nextCursor:nextCursor===undefined?unavailable('NOT_PROVIDED'):available(nextCursor)
});
if(!parsed.success)return failure(internalFailure());
return {status:'SUCCESS',data:parsed.data,rejections,received:rows.length,accepted:contracts.length,rejected:rejections.length,error:null};
}
