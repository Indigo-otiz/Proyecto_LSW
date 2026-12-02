import { monteCarloPlugin, type CorePlugin } from '@sixseven/quant-core/cores';
import type { CoreEvaluationContext, CoreResultDTO, IaCoreEvaluationRequest } from '@sixseven/contracts';
import { api } from '../../services/api';
import { DEFAULT_PLUGINS, LocalCoreEvaluationProvider } from './coreProvider';
import type { McWorkerResponse } from './monteCarloWorker';

export interface WorkerLike {
  postMessage(message: unknown): void;
  terminate(): void;
  onmessage: ((event: { data: McWorkerResponse }) => void) | null;
  onerror: ((event: unknown) => void) | null;
  onmessageerror?: ((event: unknown) => void) | null;
}

/** Crea el Worker del navegador; `undefined` donde no existe (pruebas/SSR) -> se calcula en el hilo principal. */
function browserSpawn(): (() => WorkerLike) | undefined {
  if (typeof Worker === 'undefined') return undefined;
  return () => new Worker(new URL('./monteCarloWorker.ts', import.meta.url), { type: 'module' }) as unknown as WorkerLike;
}

/** Fallo de infraestructura del Worker (no de la entrada del core): activa el respaldo al hilo principal. */
export class McWorkerFailure extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'McWorkerFailure';
  }
}

export interface OffloadOptions {
  /** Tiempo máximo de espera de una respuesta antes de dar por perdido el Worker. */
  timeoutMs?: number;
  /** Inactividad tras la cual se termina el Worker para liberar el hilo. */
  idleMs?: number;
  /** Fallos consecutivos del Worker tras los cuales se usa el hilo principal durante `cooldownMs` (cortacircuitos). */
  maxFailures?: number;
  cooldownMs?: number;
}

export const DEFAULT_MC_TIMEOUT_MS = 10_000;
export const DEFAULT_MC_IDLE_MS = 60_000;

/**
 * Plugin Monte Carlo idéntico al oficial (mismas 10,000 trayectorias, mismo plugin) pero ejecutado en un Worker
 * para no bloquear el hilo principal (el cálculo tarda decenas de ms; ver medición del protocolo 1.4).
 * Si el Worker no se puede crear, falla, no responde a tiempo o responde con un mensaje ilegible, cae al hilo
 * principal: el resultado es el mismo, solo cambia dónde se calcula. Los errores de entrada del core NO activan
 * el respaldo (se propagan tal cual, igual que en el hilo principal).
 */
export function createOffloadedMonteCarloPlugin(
  spawn: (() => WorkerLike) | undefined = browserSpawn(),
  options: OffloadOptions = {},
): CorePlugin {
  const timeoutMs = options.timeoutMs ?? DEFAULT_MC_TIMEOUT_MS;
  const idleMs = options.idleMs ?? DEFAULT_MC_IDLE_MS;
  const maxFailures = options.maxFailures ?? 2;
  const cooldownMs = options.cooldownMs ?? 60_000;
  let failures = 0;
  let disabledUntil = 0;
  let worker: WorkerLike | null = null;
  let nextId = 1;
  let idleTimer: ReturnType<typeof setTimeout> | undefined;
  const pending = new Map<number, { resolve: (r: CoreResultDTO) => void; reject: (e: Error) => void; timer: ReturnType<typeof setTimeout> }>();

  /** Rechaza todas las solicitudes pendientes, termina el Worker y permite crear uno nuevo. */
  const teardown = (failure: Error) => {
    const w = worker;
    worker = null;
    for (const entry of pending.values()) {
      clearTimeout(entry.timer);
      entry.reject(failure);
    }
    pending.clear();
    clearTimeout(idleTimer);
    try {
      w?.terminate();
    } catch {
      /* el Worker ya no responde: nada más que liberar */
    }
  };

  const armIdle = () => {
    clearTimeout(idleTimer);
    if (pending.size === 0 && worker) {
      idleTimer = setTimeout(() => {
        if (pending.size === 0 && worker) {
          const w = worker;
          worker = null;
          w.terminate();
        }
      }, idleMs);
    }
  };

  const ensure = (): WorkerLike => {
    if (worker) return worker;
    let w: WorkerLike;
    try {
      w = spawn!();
    } catch (error) {
      throw new McWorkerFailure(`No se pudo crear el Worker de Monte Carlo: ${error instanceof Error ? error.message : String(error)}`);
    }
    w.onmessage = (event) => {
      const msg = event.data;
      const entry = msg && typeof msg.id === 'number' ? pending.get(msg.id) : undefined;
      if (!entry) return;
      clearTimeout(entry.timer);
      pending.delete(msg.id);
      if ('error' in msg) entry.reject(Object.assign(new Error(msg.error.message), { name: msg.error.name }));
      else entry.resolve(msg.result);
      armIdle();
    };
    w.onerror = () => teardown(new McWorkerFailure('El Worker de Monte Carlo falló'));
    w.onmessageerror = () => teardown(new McWorkerFailure('El Worker de Monte Carlo envió un mensaje ilegible'));
    worker = w;
    return w;
  };

  return {
    id: monteCarloPlugin.id,
    name: monteCarloPlugin.name,
    version: monteCarloPlugin.version,
    ...(monteCarloPlugin.metadata ? { metadata: monteCarloPlugin.metadata } : {}),
    ...(monteCarloPlugin.defaultWeight !== undefined ? { defaultWeight: monteCarloPlugin.defaultWeight } : {}),
    async evaluate(context: CoreEvaluationContext): Promise<CoreResultDTO> {
      if (!spawn || Date.now() < disabledUntil) return monteCarloPlugin.evaluate(context);
      try {
        const w = ensure();
        clearTimeout(idleTimer);
        const result = await new Promise<CoreResultDTO>((resolve, reject) => {
          const id = nextId++;
          const timer = setTimeout(() => teardown(new McWorkerFailure(`El Worker de Monte Carlo no respondió en ${timeoutMs} ms`)), timeoutMs);
          pending.set(id, { resolve, reject, timer });
          try {
            w.postMessage({ id, context });
          } catch (error) {
            teardown(new McWorkerFailure(`No se pudo enviar la simulación al Worker: ${error instanceof Error ? error.message : String(error)}`));
          }
        });
        failures = 0;
        return result;
      } catch (error) {
        // Solo los fallos de infraestructura activan el respaldo; los errores de entrada del core se propagan.
        if (error instanceof McWorkerFailure) {
          if (++failures >= maxFailures) disabledUntil = Date.now() + cooldownMs;
          return monteCarloPlugin.evaluate(context);
        }
        throw error;
      }
    },
  };
}

/** Proveedor de la aplicación: los cores ligeros en el hilo principal, Monte Carlo en Worker e IA conectada al backend. */
export function createBrowserProvider(
  spawn?: (() => WorkerLike) | undefined,
  options?: OffloadOptions,
  remoteIaEvaluator?: ((req: IaCoreEvaluationRequest) => Promise<CoreResultDTO>) | null
): LocalCoreEvaluationProvider {
  const iaEvaluator = remoteIaEvaluator === null ? undefined : (remoteIaEvaluator ?? ((req: IaCoreEvaluationRequest) => api.evaluateIaCore(req)));
  return new LocalCoreEvaluationProvider(
    { ...DEFAULT_PLUGINS, MONTE_CARLO: createOffloadedMonteCarloPlugin(spawn ?? browserSpawn(), options) },
    iaEvaluator
  );
}
