import {UnderlyingQuoteSchema,type UnderlyingQuote} from '../quotes.js';
import {buildQuoteFields,openPayload,readQuote} from './envelope.js';
import {IssueLog,internalFailure,validationFailure} from './issues.js';
import {field} from './reader.js';
import type {NormalizationOutcome} from './types.js';
// Normalizes a supported neutral quote payload. Pure: no clock, network or identity generation.
export function normalizeUnderlyingQuote(raw:unknown):NormalizationOutcome<UnderlyingQuote>{
const log=new IssueLog();
const opened=openPayload(log,raw,['quote']);
const rawQuote=opened?field(log,opened.r,'','quote',true):undefined;// field() already reported REQUIRED/NULL_NOT_ALLOWED
const quote=opened&&rawQuote!==undefined?readQuote(log,rawQuote,'quote',opened.env):undefined;
if(!opened||!quote||!log.ok)return {status:'FAILURE',data:null,error:validationFailure(log.list)};
const parsed=UnderlyingQuoteSchema.safeParse({...buildQuoteFields(opened.env,quote),underlyingSymbol:opened.env.underlyingSymbol});
return parsed.success?{status:'SUCCESS',data:parsed.data,error:null}:{status:'FAILURE',data:null,error:internalFailure()};
}
