import {NormalizedOptionSchema,type NormalizedOption} from '../quotes.js';
import {openPayload} from './envelope.js';
import {IssueLog,internalFailure,validationFailure} from './issues.js';
import {field} from './reader.js';
import {readOption} from './option.js';
import type {NormalizationOutcome} from './types.js';
// Normalizes one option payload. A present-but-invalid field fails the whole operation; omitted fields are NOT_PROVIDED.
export function normalizeOptionContract(raw:unknown):NormalizationOutcome<NormalizedOption>{
const log=new IssueLog();
const opened=openPayload(log,raw,['option']);
const rawOption=opened?field(log,opened.r,'','option',true):undefined;// field() already reported REQUIRED/NULL_NOT_ALLOWED
const option=opened&&rawOption!==undefined?readOption(log,rawOption,'option',opened.env):undefined;
if(!opened||!option||!log.ok)return {status:'FAILURE',data:null,error:validationFailure(log.list)};
const parsed=NormalizedOptionSchema.safeParse(option);
return parsed.success?{status:'SUCCESS',data:parsed.data,error:null}:{status:'FAILURE',data:null,error:internalFailure()};
}
