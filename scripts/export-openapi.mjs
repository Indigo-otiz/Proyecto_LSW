import fs from 'node:fs';
import path from 'node:path';
import {fileURLToPath} from 'node:url';
import {z} from 'zod';
import {ProcessHealthSchema,ApiMetadataSchema,PublicErrorSchema} from '@sixseven/contracts/rest';
const root=path.resolve(path.dirname(fileURLToPath(import.meta.url)),'..');
export function createOpenApi(){
 const success=z.strictObject({data:ProcessHealthSchema,metadata:ApiMetadataSchema,error:z.null()});
 const failure=z.strictObject({data:z.null(),metadata:ApiMetadataSchema,error:PublicErrorSchema});
 const response=(description,schema)=>({description,content:{'application/json':{schema:{$ref:'#/components/schemas/'+schema}}}});
 return {openapi:'3.1.0',info:{title:'SIXSEVEN Options Foundation',version:'1.0.0',description:'Solo proceso local CONTRACT_ONLY. Sin evaluación ni integración real.'},servers:[{url:'http://127.0.0.1:3000'}],paths:{'/api/v1/health':{get:{summary:'Estado del proceso',parameters:[],responses:{'200':response('Proceso atiende; no verifica BD/brokers.','HealthResponse'),'400':response('JSON mal formado.','ErrorResponse'),'413':response('JSON descomprimido excede límite default 1 MiB.','ErrorResponse'),'422':response('Entrada inválida.','ErrorResponse'),'500':response('Fallo interno.','ErrorResponse')}}}},components:{schemas:{HealthResponse:z.toJSONSchema(success,{io:'input',unrepresentable:'throw'}),ErrorResponse:z.toJSONSchema(failure,{io:'input',unrepresentable:'throw'})}},'x-integration-profile':'CONTRACT_ONLY','x-json-payload-max-bytes-default':1048576,'x-not-found':{status:404,code:'NOT_FOUND'}};
}
if(process.argv[1]&&path.resolve(process.argv[1])===fileURLToPath(import.meta.url)){
 fs.writeFileSync(path.join(root,'docs/api/openapi.json'),JSON.stringify(createOpenApi(),null,2)+'\n');console.log('OpenAPI exported: health only.');
}
