import {z} from 'zod';
import {PositiveSafeIntegerSchema} from './numbers.js';
import {availabilitySchema,type Availability} from './availability.js';
export const CursorSchema=z.string().min(1).max(2048);
export const PageSizeSchema=PositiveSafeIntegerSchema.max(100);
export const PageRequestSchema=z.strictObject({pageSize:PageSizeSchema.default(20),cursor:CursorSchema.optional()});
export const PaginationMetadataSchema=z.strictObject({pageSize:PageSizeSchema,nextCursor:availabilitySchema(CursorSchema),hasMore:z.boolean()}).superRefine((x,ctx)=>{if(x.hasMore!==(x.nextCursor.availability==='AVAILABLE')||(x.nextCursor.availability==='UNAVAILABLE'&&x.nextCursor.reason.code!=='NOT_APPLICABLE'))ctx.addIssue({code:'custom',path:['nextCursor'],message:'Cursor/hasMore inconsistentes'});});
export function pageResultSchema<S extends z.ZodType>(item:S){return z.strictObject({items:z.array(item),pageSize:PageSizeSchema,nextCursor:availabilitySchema(CursorSchema),hasMore:z.boolean()}).superRefine((x,ctx)=>{if(x.items.length>x.pageSize)ctx.addIssue({code:'custom',path:['items'],message:'Página excede pageSize'});const meta=PaginationMetadataSchema.safeParse(x);if(!PaginationMetadataSchema.safeParse({pageSize:x.pageSize,nextCursor:x.nextCursor,hasMore:x.hasMore}).success)ctx.addIssue({code:'custom',path:['nextCursor'],message:'Paginación inconsistente'});});}
export type PageRequest=z.infer<typeof PageRequestSchema>;
export type PageResult<T>={items:T[];pageSize:number;nextCursor:Availability<string>;hasMore:boolean};
