import {z} from 'zod';
import {DomainFailureSchema,NonNegativeSafeIntegerSchema,type DomainFailure} from '../common/index.js';
export const PublicErrorCodeSchema=z.enum(['MALFORMED_JSON','VALIDATION_FAILED','PAYLOAD_TOO_LARGE','NOT_FOUND','REVISION_CONFLICT','AUTH_REQUIRED','AUTH_INVALID','FORBIDDEN','RATE_LIMITED','UNSUPPORTED_CAPABILITY','DEPENDENCY_UNAVAILABLE','PROVIDER_TIMEOUT','PROVIDER_ERROR','PERSISTENCE_FAILED','INTERNAL_ERROR']);
export const ValidationDetailSchema=z.strictObject({path:z.array(z.union([z.string().regex(/^[A-Za-z_][A-Za-z0-9_-]{0,63}$/),NonNegativeSafeIntegerSchema])),code:z.enum(['INVALID_TYPE','INVALID_VALUE','UNRECOGNIZED_FIELD','INVALID_STRUCTURE','INVALID_UNIT']),message:z.literal('Campo inválido.')});
export const PublicErrorSchema=z.strictObject({code:PublicErrorCodeSchema,message:z.string().min(1).max(200),details:z.array(ValidationDetailSchema).optional()});
export type PublicError=z.infer<typeof PublicErrorSchema>;
const messages:Record<z.infer<typeof PublicErrorCodeSchema>,string>={MALFORMED_JSON:'JSON no interpretable.',VALIDATION_FAILED:'Entrada inválida.',PAYLOAD_TOO_LARGE:'El body excede el límite permitido.',NOT_FOUND:'Recurso no encontrado.',REVISION_CONFLICT:'Conflicto de revisión.',AUTH_REQUIRED:'Autenticación requerida.',AUTH_INVALID:'Autenticación inválida.',FORBIDDEN:'Operación no permitida.',RATE_LIMITED:'Límite de solicitudes alcanzado.',UNSUPPORTED_CAPABILITY:'Capacidad no soportada.',DEPENDENCY_UNAVAILABLE:'Dependencia no disponible.',PROVIDER_TIMEOUT:'Tiempo de espera del proveedor agotado.',PROVIDER_ERROR:'Respuesta del proveedor inválida.',PERSISTENCE_FAILED:'La operación de persistencia falló.',INTERNAL_ERROR:'Error interno.'};
export function translateFailure(input:unknown):{httpStatus:number;error:PublicError;retryAfterSeconds?:number}{
 const parsed=DomainFailureSchema.safeParse(input);
 const f:DomainFailure=parsed.success?parsed.data:{category:'INTERNAL',reasonCode:'UNEXPECTED'};
 let code:z.infer<typeof PublicErrorCodeSchema>='INTERNAL_ERROR',httpStatus=500;
 const set=(c:typeof code,status:number)=>{code=c;httpStatus=status;};
 switch(f.category){
 case 'VALIDATION':if(f.reasonCode==='MALFORMED_JSON')set('MALFORMED_JSON',400);else if(f.reasonCode==='PAYLOAD_TOO_LARGE')set('PAYLOAD_TOO_LARGE',413);else set('VALIDATION_FAILED',422);break;
 case 'NOT_FOUND':set('NOT_FOUND',404);break;
 case 'CONFLICT':set('REVISION_CONFLICT',409);break;
 case 'UNAUTHORIZED':set(f.reasonCode==='MISSING'?'AUTH_REQUIRED':'AUTH_INVALID',401);break;
 case 'FORBIDDEN':set('FORBIDDEN',403);break;
 case 'RATE_LIMIT':set('RATE_LIMITED',429);break;
 case 'EXTERNAL_PROVIDER':if(f.reasonCode==='RATE_LIMITED')set('RATE_LIMITED',429);else if(f.reasonCode==='UNSUPPORTED_CAPABILITY')set('UNSUPPORTED_CAPABILITY',422);else if(['PROVIDER_NOT_CONFIGURED','PROVIDER_UNAVAILABLE'].includes(f.reasonCode))set('DEPENDENCY_UNAVAILABLE',503);else if(f.reasonCode==='TIMEOUT')set('PROVIDER_TIMEOUT',504);else set('PROVIDER_ERROR',502);break;
 case 'PERSISTENCE':if(['NOT_FOUND','REFERENCE_NOT_FOUND'].includes(f.reasonCode))set('NOT_FOUND',404);else if(f.reasonCode==='REVISION_CONFLICT')set('REVISION_CONFLICT',409);else if(f.reasonCode==='PERSISTENCE_UNAVAILABLE')set('DEPENDENCY_UNAVAILABLE',503);else set('PERSISTENCE_FAILED',500);break;
 }
 const details=f.category==='VALIDATION'&&Array.isArray(f.details)?f.details.flatMap(item=>{
 if(typeof item!=='object'||item===null)return [];
 const d=item as Record<string,unknown>;
 const safe=ValidationDetailSchema.safeParse({path:d.path,code:d.code,message:'Campo inválido.'});
 return safe.success?[safe.data]:[];
 }):[];
 const error:PublicError={code,message:messages[code],...(details.length?{details}:{})};
 return {httpStatus,error,...(httpStatus===429&&f.retryAfterSeconds!==undefined?{retryAfterSeconds:f.retryAfterSeconds}:{})};
}
