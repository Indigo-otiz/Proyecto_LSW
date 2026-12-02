import type {DomainFailure} from '../../common/index.js';
import type {OptionChain} from '../chain.js';
export type NormalizationIssueCode='REQUIRED'|'NULL_NOT_ALLOWED'|'INVALID_VALUE'|'UNKNOWN_KEY'|'UNIT_REQUIRED'|'UNKNOWN_UNIT'|'UNSUPPORTED_THETA_DIRECTION'|'UNSUPPORTED_GREEKS_BASIS'|'EMPTY_GREEKS'|'INCONSISTENT_UNDERLYING'|'INCONSISTENT_CURRENCY'|'DUPLICATE_CONTRACT_ID'|'UNSUPPORTED_PAYLOAD_FORMAT'|'UNSUPPORTED_PAYLOAD_VERSION'|'UNSUPPORTED_PROVENANCE';
export interface NormalizationIssue{readonly path:string;readonly code:NormalizationIssueCode}
export interface NormalizationRejection{readonly index:number;readonly issues:readonly NormalizationIssue[]}
export type NormalizationOutcome<T>={status:'SUCCESS';data:T;error:null}|{status:'FAILURE';data:null;error:DomainFailure};
export type ChainNormalizationOutcome={status:'SUCCESS';data:OptionChain;rejections:NormalizationRejection[];received:number;accepted:number;rejected:number;error:null}|{status:'FAILURE';data:null;rejections:[];error:DomainFailure};
