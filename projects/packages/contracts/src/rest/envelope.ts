import {z} from 'zod';
import {UuidSchema,UtcInstantSchema,ContractVersionSchema,PaginationMetadataSchema} from '../common/index.js';
import {PublicErrorSchema,type PublicError} from './errors.js';
export const ApiMetadataBaseSchema=z.strictObject({requestId:UuidSchema,timestamp:UtcInstantSchema,contractVersion:ContractVersionSchema});
export const ApiMetadataSchema=ApiMetadataBaseSchema.extend({pagination:PaginationMetadataSchema.optional()});
export type ApiMetadata=z.infer<typeof ApiMetadataSchema>;
export type ApiResponse<T>={data:NonNullable<T>;metadata:ApiMetadata;error:null}|{data:null;metadata:ApiMetadata;error:PublicError};
export function apiResponseSchema<S extends z.ZodType>(data:S){
return z.union([z.strictObject({data:data.refine(v=>v!==null&&v!==undefined,'Data requerido'),metadata:ApiMetadataSchema,error:z.null()}),z.strictObject({data:z.null(),metadata:ApiMetadataSchema,error:PublicErrorSchema})]);
}
export function successResponse<T>(data:NonNullable<T>,metadata:ApiMetadata):ApiResponse<T>{
if(data===null||data===undefined)throw new Error('Payload exitoso requerido.');
return {data,metadata:ApiMetadataSchema.parse(metadata),error:null};
}
export function failureResponse(error:PublicError,metadata:ApiMetadata):ApiResponse<never>{return {data:null,metadata:ApiMetadataSchema.parse(metadata),error:PublicErrorSchema.parse(error)};}
