import type {PageRequest,PageResult,BatchRequest,BatchResult,Uuid} from '@sixseven/contracts/common';
import type {OwnerScope,ReadIdentifier,MutationPrecondition,PersistenceOutcome,IdentityReference,StrategyDefinition,UserConfiguration,MarketSnapshot,AnalysisResultRecord,AnalysisDraft} from '@sixseven/contracts/persistence';
export interface ReadRepositoryPort<T> {
 findById(input:ReadIdentifier):Promise<PersistenceOutcome<T,'FOUND'>>;
 list(input:{ownerScope:OwnerScope;query:PageRequest}):Promise<PersistenceOutcome<PageResult<T>,'PAGE'>>;
}
export interface CreateRepositoryPort<T> extends ReadRepositoryPort<T> {
 create(input:{ownerScope:OwnerScope;value:T}):Promise<PersistenceOutcome<T,'CREATED'>>;
}
export type EditableRecord<T>=Omit<T,'id'|'ownerRef'|'schemaVersion'|'revision'|'createdAt'|'updatedAt'>;
export type ResourceMutation<T>={operation:'CREATE';value:T}|{operation:'REPLACE';id:Uuid;preconditions:MutationPrecondition;value:EditableRecord<T>}|{operation:'PATCH';id:Uuid;preconditions:MutationPrecondition;changes:Partial<EditableRecord<T>>}|{operation:'DELETE';id:Uuid;preconditions:MutationPrecondition};
export interface MutableRepositoryPort<T> extends CreateRepositoryPort<T> {
 replace(input:{id:Uuid;preconditions:MutationPrecondition;value:EditableRecord<T>}):Promise<PersistenceOutcome<T,'UPDATED'>>;
 patch(input:{id:Uuid;preconditions:MutationPrecondition;changes:Partial<EditableRecord<T>>}):Promise<PersistenceOutcome<T,'UPDATED'>>;
 delete(input:{id:Uuid;preconditions:MutationPrecondition}):Promise<PersistenceOutcome<{deletedId:Uuid;deleted:true},'DELETED'>>;
 batch(input:{ownerScope:OwnerScope;request:BatchRequest<ResourceMutation<T>>}):Promise<BatchResult<T|{deletedId:Uuid;deleted:true}>>;
}
export type IdentityReferenceRepositoryPort=MutableRepositoryPort<IdentityReference>;
export type StrategyDefinitionRepositoryPort=MutableRepositoryPort<StrategyDefinition>;
export type UserConfigurationRepositoryPort=MutableRepositoryPort<UserConfiguration>;
export type DraftRepositoryPort=MutableRepositoryPort<AnalysisDraft>;
export type MarketSnapshotRepositoryPort=CreateRepositoryPort<MarketSnapshot>;
export type AnalysisResultRepositoryPort=CreateRepositoryPort<AnalysisResultRecord>;
