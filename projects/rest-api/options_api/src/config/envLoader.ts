import fs from 'node:fs';
import {fileURLToPath} from 'node:url';
import dotenv from 'dotenv';
export const API_ENV_PATH=fileURLToPath(new URL('../../.env',import.meta.url));
export type EnvironmentInput=Readonly<Record<string,string|undefined>>;
export interface EnvironmentLoaderOptions {processValues?:EnvironmentInput;readFile?:(path:string)=>string;}
export function createEnvironmentLoader(options:EnvironmentLoaderOptions={}):()=>EnvironmentInput{
 let cache:EnvironmentInput|undefined;
 return ()=>{
  if(cache)return cache;
  const file=options.readFile?dotenv.parse(options.readFile(API_ENV_PATH)):fs.existsSync(API_ENV_PATH)?dotenv.parse(fs.readFileSync(API_ENV_PATH)):{};
  const processValues=options.processValues??process.env;
  const defined=Object.fromEntries(Object.entries(processValues).filter((entry):entry is [string,string]=>entry[1]!==undefined));
  cache=Object.freeze({...file,...defined});return cache;
 };
}
export const loadEnvironment=createEnvironmentLoader();
/** Modo del journal de órdenes (`legacy` por omisión). Lectura aditiva; la interpreta `parseJournalMode`. */
export function getOrderJournalMode(): string | undefined {
  if (process.env['ORDER_JOURNAL_MODE']) return process.env['ORDER_JOURNAL_MODE'];
  if (process.env['NODE_ENV'] !== 'test') {
    try {
      return loadEnvironment()['ORDER_JOURNAL_MODE'];
    } catch {
      return undefined;
    }
  }
  return undefined;
}
export function getDesignatedSecContact(): string {
  const direct = process.env['SEC_EDGAR_DESIGNATED_CONTACT'];
  if (direct) return direct.trim();
  if (process.env['NODE_ENV'] !== 'test') {
    try {
      return (loadEnvironment()['SEC_EDGAR_DESIGNATED_CONTACT'] ?? '').trim();
    } catch {
      return '';
    }
  }
  return '';
}
/** Habilitación operativa de la compuerta P-1 para demostración y ejecución en vivo de órdenes. */
export function isOrderTransmissionEnabled(): boolean {
  if (process.env['ENABLE_ORDER_TRANSMISSION'] === 'true' || process.env['TRANSMISSION_GATE_OPEN'] === 'true') {
    return true;
  }
  if (process.env['NODE_ENV'] !== 'test') {
    try {
      const fileEnv = loadEnvironment();
      return fileEnv['ENABLE_ORDER_TRANSMISSION'] === 'true' || fileEnv['TRANSMISSION_GATE_OPEN'] === 'true';
    } catch {
      return false;
    }
  }
  return false;
}

export function getGeminiApiKey(): string | undefined {
  return process.env['GEMINI_API_KEY'] ?? loadEnvironment()['GEMINI_API_KEY'];
}

export function getGeminiModel(): string {
  return process.env['GEMINI_MODEL'] ?? loadEnvironment()['GEMINI_MODEL'] ?? 'gemini-2.5-flash';
}

export function getGeminiTimeoutMs(): number {
  const raw = process.env['GEMINI_TIMEOUT_MS'] ?? loadEnvironment()['GEMINI_TIMEOUT_MS'];
  const parsed = raw ? Number.parseInt(raw, 10) : NaN;
  return Number.isFinite(parsed) && parsed > 0 ? parsed : 8000;
}


