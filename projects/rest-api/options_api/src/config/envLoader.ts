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
/**
 * Variables de lanzamiento del sistema operativo que se reenvían a procesos hijos (p. ej. el worker de Python de IBKR). Lista cerrada:
 * nunca claves ni secretos de la aplicación. Sin ellas el `python` de Windows (alias del instalador) no arranca con un entorno vacío.
 */
const OS_LAUNCH_VARIABLES: readonly string[] = ['PATH','PATHEXT','SYSTEMROOT','WINDIR','COMSPEC','TMPDIR','TEMP','TMP',
  'USERPROFILE','LOCALAPPDATA','APPDATA','PROGRAMDATA','PROGRAMFILES','PROGRAMFILES(X86)','HOMEDRIVE','HOMEPATH','HOME'];
export function getOsLaunchEnvironment(source: Readonly<Record<string, string | undefined>> = process.env): Readonly<Record<string,string>> {
  return Object.freeze(Object.fromEntries(OS_LAUNCH_VARIABLES.flatMap((key) => typeof source[key] === 'string' ? [[key, source[key] as string]] : [])));
}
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

/**
 * Habilitación LOCAL de brokers para transmitir CC/CSP (lista BRK-11): variable de PROCESO `LOCAL_OPTIONS_BROKERS`
 * (p. ej. `ALPACA,WEBULL,IBKR`). Nunca se lee del `.env`. Vacía por omisión: rige la lista vacía de producción.
 */
export function getLocalOptionsBrokers(): ReadonlySet<'ALPACA' | 'WEBULL' | 'IBKR'> {
  const raw = process.env['LOCAL_OPTIONS_BROKERS'] ?? '';
  const out = new Set<'ALPACA' | 'WEBULL' | 'IBKR'>();
  for (const part of raw.split(',')) { const b = part.trim().toUpperCase(); if (b === 'ALPACA' || b === 'WEBULL' || b === 'IBKR') out.add(b); }
  return out;
}

/**
 * Habilitación local ACOTADA (no abre P-1): solo `LOCAL_PAPER_OPTIONS_SCOPE=ALPACA_PAPER` en el entorno del PROCESO
 * (la define el lanzador local; nunca se lee del archivo .env). Permite únicamente submit/reconcile/cancel de intenciones
 * CC/CSP de apertura de ALPACA PAPER; todo lo demás sigue sujeto a la compuerta P-1 cerrada.
 */
export function isAlpacaPaperOptionsScopeEnabled(): boolean {
  return process.env['LOCAL_PAPER_OPTIONS_SCOPE'] === 'ALPACA_PAPER';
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


