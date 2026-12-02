import type {DomainFailure} from '../../common/index.js';
import type {NormalizationIssue,NormalizationIssueCode} from './types.js';
export class IssueLog{
readonly list:NormalizationIssue[]=[];
add(path:string,code:NormalizationIssueCode):void{this.list.push({path,code});}
get ok():boolean{return this.list.length===0;}
}
const SPECIFIC=['UNSUPPORTED_PAYLOAD_FORMAT','UNSUPPORTED_PAYLOAD_VERSION','UNSUPPORTED_PROVENANCE'] as const;
export function validationFailure(issues:readonly NormalizationIssue[]):DomainFailure{
const specific=SPECIFIC.find(code=>issues.some(i=>i.code===code));
return {category:'VALIDATION',reasonCode:specific??'INVALID_PAYLOAD',details:{issues:issues.map(i=>({path:i.path,code:i.code}))}};
}
export const internalFailure=():DomainFailure=>({category:'INTERNAL',reasonCode:'OUTPUT_CONTRACT_VIOLATION'});
