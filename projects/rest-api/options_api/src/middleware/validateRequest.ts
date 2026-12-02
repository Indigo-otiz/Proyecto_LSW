import type {RequestHandler} from 'express';
import type {z} from 'zod';
export interface RequestSchemas {body?:z.ZodType;params?:z.ZodType;query?:z.ZodType;}
export function validateRequest(schemas:RequestSchemas):RequestHandler{return (req,res,next)=>{
const validated:Record<string,unknown>={};
for(const [part,schema]of Object.entries(schemas) as ['body'|'params'|'query',z.ZodType][]){const parsed=schema.safeParse(req[part]);
if(!parsed.success){next({category:'VALIDATION',reasonCode:'INVALID_SCHEMA',details:parsed.error.issues.map(issue=>({path:[part,...issue.path],code:'INVALID_STRUCTURE',message:'Campo inválido.'}))});return;}
validated[part]=parsed.data;}
res.locals.validatedInput=validated;next();
};}
