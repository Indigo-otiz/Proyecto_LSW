import {inspect} from 'node:util';

// Private configuration of consumers already present in V2. Never attach this
// container to a public DTO or log its values. Reads do not consult the OS.
export const RUNTIME_SETTING_KEYS = [
 'SUPABASE_URL','SUPABASE_SERVICE_ROLE_KEY','SUPABASE_DB_URL','MONGODB_URI','MONGODB_DATABASE',
 'ALPACA_API_KEY_ID','ALPACA_API_SECRET_KEY','ALPACA_DATA_URL','ALPACA_STOCK_FEED',
 'FINNHUB_API_KEY','TRADIER_API_TOKEN',
 'WEBULL_APP_KEY','WEBULL_APP_SECRET','WEBULL_TRADING_ACCOUNT_ID','IBKR_API_KEY','IBKR_SECRET_KEY',
 'IBKR_GATEWAY_URL','IBKR_SANDBOX_MODE','IBKR_TWS_HOST','IBKR_TWS_PORT','IBKR_CLIENT_ID','IBKR_PAPER_ACCOUNT_ID',
 'CREDENTIAL_ENCRYPTION_KEY','SESSION_SIGNING_KEY',
] as const;
export type RuntimeSettingKey = typeof RUNTIME_SETTING_KEYS[number];
export class RuntimeSettings {
 readonly #values: Readonly<Partial<Record<RuntimeSettingKey,string>>>;
 constructor(values: Partial<Record<RuntimeSettingKey,string>> = {}) {
  this.#values=Object.freeze({...values});Object.freeze(this);
 }
 get(key:RuntimeSettingKey):string|undefined {return this.#values[key];}
 toJSON(){return '[PRIVATE_RUNTIME_SETTINGS]';}
 [inspect.custom](){return '[PRIVATE_RUNTIME_SETTINGS]';}
}
export const EMPTY_RUNTIME_SETTINGS=new RuntimeSettings();
