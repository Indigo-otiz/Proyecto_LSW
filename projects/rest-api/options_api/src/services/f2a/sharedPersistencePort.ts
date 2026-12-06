// Private service boundary for existing V2 operations. No concrete DB imports.
export type Datastore = 'POSTGRES_SUPABASE' | 'MONGODB';
export interface AccountItem {id:string;broker:string;accountNumber:string;alias:string;environment:string;totalCashUSD:number;optionsLevel?:number;}
export interface RegisteredUser {id:string;globalUserId:string;email:string;displayName:string;role:string;accounts:AccountItem[];}
export interface CapabilityItem {capability:string;categoryName:string;activeProviderCode:string;activeProviderName:string;supportedProviders:{code:string;displayName:string}[];}
export interface ProviderItem {id:string;code:string;displayName:string;enabled:boolean;adapterKey:string;capabilities:string[];isDefault?:boolean;}
export interface ListedOrder {id?:string;clientOrderId?:string;ownerRef?:string|null;}
export interface OrderListScope {ownerRef:string;datastore:Datastore;}
export interface AddAccountInput {email:string;datastore:Datastore;broker:'ALPACA'|'WEBULL'|'IBKR';accountNumber:string;alias:string;environment?:string;totalCashUSD?:number;apiKey?:string;secretKey?:string;}
export interface SharedPersistencePort {
 registerBilateral(email:string,password:string,displayName:string):Promise<{globalUserId:string;pgSuccess:boolean;mongoSuccess:boolean;user:RegisteredUser}>;
 loginUser(email:string,password:string,datastore:Datastore,broker:string):Promise<{success:boolean;message:string;user?:RegisteredUser;token?:string}>;
 getUserBrokerAccounts(email:string,datastore:Datastore):Promise<AccountItem[]>;
 addBrokerAccount(input:AddAccountInput):Promise<{success:boolean;message:string;account?:AccountItem}>;
 deleteBrokerAccount(input:{email:string;accountId:string;datastore:Datastore}):Promise<{success:boolean;message:string}>;
 clearDefaultBrokerAccounts(input:{email:string;datastore:Datastore}):Promise<{success:boolean;message:string}>;
 seedDemoBrokerAccounts(input:{email:string;datastore:Datastore}):Promise<{success:boolean;message:string;accounts:AccountItem[]}>;
 getMarketDataProviders(datastore:Datastore):Promise<ProviderItem[]>;
 getMarketCapabilities(datastore:Datastore):Promise<CapabilityItem[]>;
 setActiveMarketProvider(capability:string,providerCode:string,datastore:Datastore):Promise<{success:boolean;message:string}>;
 getCatalogByKey(key:string,datastore:Datastore):Promise<unknown>;
 getAllCatalogs(datastore:Datastore):Promise<unknown[]>;
 listOrderIntents(accountId?:string,scope?:OrderListScope):Promise<ListedOrder[]>;
}
const unavailable=async():Promise<never>=>{throw new Error('Persistence port not configured');};
export const UNCONFIGURED_SHARED_PERSISTENCE:SharedPersistencePort=Object.freeze({
 registerBilateral:unavailable,loginUser:unavailable,getUserBrokerAccounts:unavailable,
 addBrokerAccount:unavailable,deleteBrokerAccount:unavailable,clearDefaultBrokerAccounts:unavailable,seedDemoBrokerAccounts:unavailable,
 getMarketDataProviders:unavailable,getMarketCapabilities:unavailable,setActiveMarketProvider:unavailable,
 getCatalogByKey:unavailable,getAllCatalogs:unavailable,listOrderIntents:unavailable,
});
