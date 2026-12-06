import { spawn } from 'node:child_process';
import { existsSync } from 'node:fs';
import { platform } from 'node:os';
import { fileURLToPath } from 'node:url';

export type IbkrAction = 'account' | 'positions' | 'orders' | 'order' | 'contract' | 'placeOrder' | 'cancelOrder' | 'quote' | 'optionChain';
export interface IbkrConnectionParams { readonly host: string; readonly port: number; readonly clientId: number; readonly accountId: string }
export interface IbkrTransport {
  read(action: IbkrAction, params: Readonly<Record<string, string>> | undefined, signal?: AbortSignal): Promise<unknown>;
}

const ACTIONS: ReadonlySet<string> = new Set(['account', 'positions', 'orders', 'order', 'contract', 'placeOrder', 'cancelOrder', 'quote', 'optionChain']);
const PARAM_KEYS: Readonly<Record<Exclude<IbkrAction, 'placeOrder'>, readonly string[]>> = {
  account: [], positions: [], orders: [], order: ['id'], contract: ['symbol', 'expiry', 'strike', 'right'], cancelOrder: ['id'],
  quote: ['symbol'], optionChain: ['symbol']
};
const PLACE_ORDER_PARAM_KEYS: Readonly<Record<'EQUITY' | 'OPTION', readonly string[]>> = {
  EQUITY: ['instrument', 'symbol', 'quantity', 'limitPrice'],
  OPTION: ['instrument', 'symbol', 'expiry', 'strike', 'right', 'quantity', 'limitPrice']
};
/** IMD-04: `contract` acepta opcionalmente `quote` (literal 'true') sobre su clave cerrada habitual, sin una segunda vía de calificación. */
const CONTRACT_WITH_QUOTE_PARAM_KEYS: readonly string[] = [...PARAM_KEYS.contract, 'quote'];
function validateRequest(action: IbkrAction, params: Readonly<Record<string, string>> | undefined): void {
  if (!ACTIONS.has(action)) throw ibkrReadFailure(422);
  const keys = params ? Object.keys(params) : [];
  if (action === 'placeOrder') {
    const instrument = params?.instrument;
    const expected = instrument === 'EQUITY' || instrument === 'OPTION' ? PLACE_ORDER_PARAM_KEYS[instrument] : undefined;
    if (!expected) throw ibkrReadFailure(422);
    const allowed = [...expected, 'side'];
    if (!expected.every(key => keys.includes(key)) || keys.some(key => !allowed.includes(key))) {
      throw ibkrReadFailure(422);
    }
    if (params?.side && params.side !== 'BUY' && params.side !== 'SELL') {
      throw ibkrReadFailure(422);
    }
    return;
  }
  if (action === 'contract' && keys.includes('quote')) {
    if (params?.quote !== 'true' || keys.length !== CONTRACT_WITH_QUOTE_PARAM_KEYS.length
      || keys.some(key => !CONTRACT_WITH_QUOTE_PARAM_KEYS.includes(key))) throw ibkrReadFailure(422);
    return;
  }
  const expected = PARAM_KEYS[action];
  if (keys.length !== expected.length || keys.some(key => !expected.includes(key))) throw ibkrReadFailure(422);
}

import path from 'node:path';
import { getOsLaunchEnvironment } from '../../../../config/envLoader.js';

const defaultWorkerUrl = new URL('../../../../../../../auxiliary/ibkr-python/worker.py', import.meta.url);
const resolvedWorker = fileURLToPath(defaultWorkerUrl);
const WORKER = existsSync(resolvedWorker)
  ? resolvedWorker
  : path.resolve(process.cwd(), 'projects/auxiliary/ibkr-python/worker.py');

const defaultVenvUrl = new URL(
  platform() === 'win32' ? '../../../../../../../auxiliary/ibkr-python/.venv/Scripts/python.exe'
    : '../../../../../../../auxiliary/ibkr-python/.venv/bin/python',
  import.meta.url
);
const resolvedVenv = fileURLToPath(defaultVenvUrl);
const VENV = existsSync(resolvedVenv)
  ? resolvedVenv
  : path.resolve(process.cwd(), platform() === 'win32' ? 'projects/auxiliary/ibkr-python/.venv/Scripts/python.exe' : 'projects/auxiliary/ibkr-python/.venv/bin/python');
const MAX_STDOUT = 512 * 1024;
const MAX_STDERR = 16 * 1024;
const MAX_QUEUE = 8;

/** D3 (design.md): TWS admite una sola conexión activa por clientId; las invocaciones del puente se serializan. */
let queueLength = 0;
let tail: Promise<void> = Promise.resolve();

/** Exported so composition can wrap a wider critical section (e.g. journal reserve + placeOrder + settle) in the SAME queue as plain reads. */
export async function withSerialAccess<T>(work: () => Promise<T>): Promise<T> {
  if (queueLength >= MAX_QUEUE) throw ibkrReadFailure(429);
  queueLength++;
  const previous = tail;
  let release = () => {};
  tail = new Promise<void>(resolve => { release = resolve; });
  try {
    await previous;
    return await work();
  } finally {
    queueLength--;
    release();
  }
}

export function ibkrReadFailure(status = 503, timeout = false, reasonCode?: string): Error {
  return Object.assign(new Error('IBKR read failed [REDACTED]'), { status, ...(timeout ? { timeout: true } : {}), ...(reasonCode ? { reasonCode } : {}) });
}

const CODE_STATUS: Readonly<Record<string, number>> = {
  TRADING_LIVE_ENVIRONMENT_BLOCKED: 403,
  CONFIGURATION_INCOMPLETE: 503,
  INVALID_PROTOCOL: 422,
  NOT_FOUND: 404,
  UPSTREAM_UNEXPECTED_RESPONSE: 503
};

/**
 * Private transport. Overrides are trusted test/deployment constructor options, never HTTP input.
 * `placeOrder` is the only action the worker connects in write mode for; the worker itself decides
 * that from the action name (ibkr-paper-strategy-execution/design.md D4) — this class only forwards it.
 */
export class PythonIbkrReadTransport implements IbkrTransport {
  readonly #connection: IbkrConnectionParams;
  readonly #executable: string;
  readonly #workerPath: string;
  readonly #timeoutMs: number;
  readonly #systemEnvironment: Readonly<Record<string,string>>;
  constructor(connection: IbkrConnectionParams, options: { executable?: string; workerPath?: string; timeoutMs?: number; systemEnvironment?: Readonly<Record<string,string|undefined>> } = {}) {
    if ([connection.host, connection.accountId].some(value => typeof value !== 'string' || !value.trim() || value.length > 4096)
      || !Number.isSafeInteger(connection.port) || connection.port <= 0
      || !Number.isSafeInteger(connection.clientId) || connection.clientId <= 0) throw ibkrReadFailure();
    this.#connection = Object.freeze({ ...connection });
    this.#executable = options.executable ?? (existsSync(VENV) ? VENV : (platform() === 'win32' ? 'python' : 'python3'));
    this.#workerPath = options.workerPath ?? WORKER;
    this.#timeoutMs = options.timeoutMs ?? 15_000;
    // Snapshot only OS launch values; even trusted injection cannot forward application secrets.
    // Solo variables de lanzamiento del sistema operativo (lista cerrada: nunca claves ni secretos de la aplicación). Sin ellas el `python`
    // de Windows (alias del instalador de Microsoft Store o del gestor `py`) no arranca con un entorno vacío; por omisión se toman del proceso.
    this.#systemEnvironment = getOsLaunchEnvironment(options.systemEnvironment);
    if (!Number.isSafeInteger(this.#timeoutMs) || this.#timeoutMs < 1 || this.#timeoutMs > 30_000) throw ibkrReadFailure();
    Object.freeze(this);
  }
  toJSON(): string { return '[REDACTED]'; }
  async read(action: IbkrAction, params: Readonly<Record<string, string>> | undefined, signal?: AbortSignal): Promise<unknown> {
    validateRequest(action, params);
    if (signal?.aborted) throw ibkrReadFailure(504, true);
    return withSerialAccess(() => this.#spawnOnce(action, params, signal));
  }
  #spawnOnce(action: IbkrAction, params: Readonly<Record<string, string>> | undefined, signal?: AbortSignal): Promise<unknown> {
    return new Promise<unknown>((resolve, reject) => {
      const env: NodeJS.ProcessEnv = {
        ...this.#systemEnvironment,
        IBKR_TWS_HOST: this.#connection.host,
        IBKR_TWS_PORT: String(this.#connection.port),
        IBKR_CLIENT_ID: String(this.#connection.clientId),
        IBKR_PAPER_ACCOUNT_ID: this.#connection.accountId
      };
      const child = spawn(this.#executable, ['-I', this.#workerPath], { env, shell: false, windowsHide: true, stdio: ['pipe', 'pipe', 'pipe'] });
      let stdoutBytes = 0, stderrBytes = 0, failure: Error | undefined, done = false;
      const chunks: Buffer[] = [];
      const stop = (error: Error) => { failure ??= error; child.kill('SIGKILL'); };
      const abort = () => stop(ibkrReadFailure(504, true));
      const timer = setTimeout(abort, this.#timeoutMs);
      const cleanup = () => { clearTimeout(timer); signal?.removeEventListener('abort', abort); };
      const finish = (error?: Error, value?: unknown) => {
        if (done) return;
        done = true; cleanup();
        if (error) reject(error); else resolve(value);
      };
      signal?.addEventListener('abort', abort, { once: true });
      if (signal?.aborted) abort();
      child.stdout.on('data', (data: Buffer) => {
        stdoutBytes += data.length;
        if (stdoutBytes > MAX_STDOUT) stop(ibkrReadFailure()); else chunks.push(data);
      });
      child.stderr.on('data', (data: Buffer) => { stderrBytes += data.length; if (stderrBytes > MAX_STDERR) stop(ibkrReadFailure()); });
      child.stdin.on('error', () => { /* EPIPE handled via close/error; never reflect native error text. */ });
      child.on('error', () => finish(ibkrReadFailure()));
      child.on('close', code => {
        if (failure) return finish(failure);
        if (code !== 0) return finish(ibkrReadFailure());
        try {
          const parsed = JSON.parse(Buffer.concat(chunks).toString('utf8')) as
            { ok: true; payload: unknown } | { ok: false; status?: number; code?: string };
          const keys = new Set(Object.keys(parsed));
          if (typeof parsed !== 'object' || parsed === null || Array.isArray(parsed)
            || (parsed.ok !== true && parsed.ok !== false)
            || [...keys].some(key => !['ok', 'payload', 'status', 'code'].includes(key))) return finish(ibkrReadFailure());
          if (!parsed.ok) {
            const status = parsed.status ?? (parsed.code ? CODE_STATUS[parsed.code] : undefined) ?? 503;
            return finish(ibkrReadFailure(status, false, parsed.code === 'TRADING_LIVE_ENVIRONMENT_BLOCKED' ? parsed.code : undefined));
          }
          if (!Object.hasOwn(parsed, 'payload') || keys.has('status') || keys.has('code')) return finish(ibkrReadFailure());
          finish(undefined, parsed.payload);
        } catch { finish(ibkrReadFailure()); }
      });
      child.stdin.end(JSON.stringify({ version: 1, action, ...(params ? { params } : {}) }));
    });
  }
}
