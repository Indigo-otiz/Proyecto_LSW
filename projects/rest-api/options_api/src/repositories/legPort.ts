import type {Uuid} from '@sixseven/contracts/common';
import type {OptionLeg,AnalysisDraft,LegIntent} from '@sixseven/contracts/strategies';
import type {OwnerScope,PersistenceOutcome} from '@sixseven/contracts/persistence';
export interface DraftLegRepositoryPort {
 readLeg(input:{draftId:Uuid;legId:Uuid;ownerScope:OwnerScope}):Promise<PersistenceOutcome<OptionLeg,'FOUND'>>;
 applyIntent(input:{ownerScope:OwnerScope;intent:Exclude<LegIntent,{operation:'READ_LEG'}>}):Promise<PersistenceOutcome<AnalysisDraft,'UPDATED'>>;
}
