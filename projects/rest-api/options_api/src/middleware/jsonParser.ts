import express from 'express';
import type {RequestHandler} from 'express';
import {PositiveSafeIntegerSchema} from '@sixseven/contracts/common';
export function createJsonParser(jsonPayloadMaxBytes:number):RequestHandler{
const parser=express.json({limit:PositiveSafeIntegerSchema.parse(jsonPayloadMaxBytes),inflate:true});
return (req,res,next)=>{parser(req,res,(error:unknown)=>{if(!error){next();return;}
const e=typeof error==='object'&&error!==null?error as Record<string,unknown>:{};
next({category:'VALIDATION',reasonCode:e.type==='entity.too.large'||e.status===413?'PAYLOAD_TOO_LARGE':'MALFORMED_JSON'});
});};
}
