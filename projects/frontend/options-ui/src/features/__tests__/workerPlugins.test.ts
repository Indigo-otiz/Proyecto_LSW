import { describe, it, expect, vi, afterEach } from 'vitest';
import { monteCarloPlugin } from '@sixseven/quant-core/cores';
import { createBrowserProvider, createOffloadedMonteCarloPlugin, type WorkerLike } from '../confluence/workerPlugins';
import { LocalCoreEvaluationProvider } from '../confluence/coreProvider';
import { baseRequest } from './helpers';

/** Worker de prueba: ejecuta el mismo plugin y responde con el protocolo real (id/result|error). */
function fakeWorker(mode: 'ok' | 'throwInput' | 'crash' | 'silent' | 'messageerror' | 'postThrows' = 'ok'): WorkerLike & { received: unknown[] } {
  const w: WorkerLike & { received: unknown[] } = {
    received: [],
    onmessage: null,
    onerror: null,
    terminate: vi.fn(),
    postMessage(message: unknown) {
      w.received.push(message);
      if (mode === 'postThrows') throw new Error('DataCloneError');
      if (mode === 'silent') return; // nunca responde
      if (mode === 'messageerror') return void queueMicrotask(() => w.onmessageerror?.(new Event('messageerror')));
      const { id, context } = message as { id: number; context: never };
      queueMicrotask(async () => {
        if (mode === 'crash') return void w.onerror?.(new Error('boom'));
        if (mode === 'throwInput') return void w.onmessage?.({ data: { id, error: { name: 'MonteCarloInputError', message: 'Entrada Monte Carlo inválida: symbol' } } });
        w.onmessage?.({ data: { id, result: await monteCarloPlugin.evaluate(context) } });
      });
    },
  };
  return w;
}

const mcOnly = () => baseRequest({ only: ['MONTE_CARLO'] });

describe('Monte Carlo fuera del hilo principal (protocolo 1.4)', () => {
  it('el Worker produce exactamente el mismo resultado oficial que el hilo principal', async () => {
    const worker = fakeWorker();
    const offloaded = await createBrowserProvider(() => worker).evaluate(mcOnly());
    const direct = await new LocalCoreEvaluationProvider().evaluate(mcOnly());
    expect(offloaded).toEqual(direct);
    expect(worker.received).toHaveLength(1);
    expect(offloaded[0]!.evidence.some((e) => e.observedValue === 10_000)).toBe(true);
  });

  it('reutiliza un único Worker para varias simulaciones y las resuelve por id', async () => {
    const spawn = vi.fn(() => fakeWorker());
    const provider = createBrowserProvider(spawn);
    await Promise.all([provider.evaluate(mcOnly()), provider.evaluate(mcOnly()), provider.evaluate(mcOnly())]);
    expect(spawn).toHaveBeenCalledTimes(1);
  });

  it('sin Worker disponible (pruebas/SSR) calcula en el hilo principal con el mismo resultado', async () => {
    const plugin = createOffloadedMonteCarloPlugin(undefined);
    const ctx = (await new LocalCoreEvaluationProvider().evaluate(mcOnly()))[0]!;
    expect(ctx.coreId).toBe('MONTE_CARLO');
    expect(plugin.id).toBe(monteCarloPlugin.id);
    expect(plugin.version).toBe(monteCarloPlugin.version);
    const viaPlugin = await createBrowserProvider(undefined).evaluate(mcOnly());
    expect(viaPlugin[0]).toEqual(ctx);
  });

  it('si el Worker falla, cae al hilo principal y vuelve a crear el Worker en la siguiente simulación', async () => {
    const workers = [fakeWorker('crash'), fakeWorker('ok')];
    const spawn = vi.fn(() => workers.shift()!);
    const provider = createBrowserProvider(spawn);
    const first = await provider.evaluate(mcOnly());
    expect(['PASS', 'FAIL']).toContain(first[0]!.status); // resultado válido pese al fallo del Worker
    const second = await provider.evaluate(mcOnly());
    expect(second).toEqual(first);
    expect(spawn).toHaveBeenCalledTimes(2);
  });

  it('un error de entrada del core llega desde el Worker y se reporta como UNAVAILABLE', async () => {
    const results = await createBrowserProvider(() => fakeWorker('throwInput')).evaluate(mcOnly());
    expect(results[0]!.status).toBe('UNAVAILABLE');
    expect(results[0]!.explanation).toContain('MonteCarloInputError');
  });
});

describe('W-1 · robustez del Worker (fallo síncrono, timeout, mensajes ilegibles)', () => {
  afterEach(() => vi.useRealTimers());
  const direct = () => new LocalCoreEvaluationProvider().evaluate(mcOnly());

  it('new Worker() que lanza de forma síncrona -> respaldo al hilo principal con el mismo resultado oficial (10,000 trayectorias)', async () => {
    const spawn = vi.fn((): WorkerLike => { throw new Error('SecurityError: origen cruzado'); });
    const results = await createBrowserProvider(spawn).evaluate(mcOnly());
    expect(results).toEqual(await direct());
    expect(results[0]!.status).not.toBe('UNAVAILABLE'); // no es el falso 'entrada inválida'
    expect(results[0]!.explanation).not.toContain('entrada del core no es válida');
    expect(results[0]!.evidence.some((e) => e.observedValue === 10_000)).toBe(true);
    expect(spawn).toHaveBeenCalledTimes(1);
  });

  it('tras el fallo de creación, la siguiente simulación vuelve a intentar crear el Worker y se recupera', async () => {
    let calls = 0;
    const spawn = vi.fn((): WorkerLike => { if (++calls === 1) throw new Error('boom'); return fakeWorker(); });
    const provider = createBrowserProvider(spawn);
    const first = await provider.evaluate(mcOnly());
    const second = await provider.evaluate(mcOnly());
    expect(second).toEqual(first);
    expect(spawn).toHaveBeenCalledTimes(2);
  });

  it('un Worker que nunca responde: el tiempo límite lo termina y se calcula en el hilo principal', async () => {
    const silent = fakeWorker('silent');
    const results = await createBrowserProvider(() => silent, { timeoutMs: 20 }).evaluate(mcOnly());
    expect(results).toEqual(await direct());
    expect(silent.terminate).toHaveBeenCalled();
  });

  it('el tiempo límite rechaza TODAS las solicitudes pendientes y cada una recibe su respaldo', async () => {
    const silent = fakeWorker('silent');
    const provider = createBrowserProvider(() => silent, { timeoutMs: 20 });
    const all = await Promise.all([provider.evaluate(mcOnly()), provider.evaluate(mcOnly())]);
    const expected = await direct();
    expect(all).toEqual([expected, expected]);
  });

  it('onmessageerror se trata como fallo del Worker (respaldo, Worker terminado)', async () => {
    const bad = fakeWorker('messageerror');
    const results = await createBrowserProvider(() => bad).evaluate(mcOnly());
    expect(results).toEqual(await direct());
    expect(bad.terminate).toHaveBeenCalled();
  });

  it('postMessage que lanza (p. ej. DataCloneError) -> respaldo', async () => {
    const bad = fakeWorker('postThrows');
    const results = await createBrowserProvider(() => bad).evaluate(mcOnly());
    expect(results).toEqual(await direct());
    expect(bad.terminate).toHaveBeenCalled();
  });

  it('respuesta tardía de un Worker ya descartado no rompe ni se aplica a otra solicitud', async () => {
    const silent = fakeWorker('silent');
    const provider = createBrowserProvider(() => silent, { timeoutMs: 10 });
    await provider.evaluate(mcOnly());
    expect(() => silent.onmessage?.({ data: { id: 1, error: { name: 'X', message: 'late' } } })).not.toThrow();
  });

  it('un error de entrada del core sigue sin activar el respaldo (se reporta UNAVAILABLE)', async () => {
    const spawn = vi.fn(() => fakeWorker('throwInput'));
    const results = await createBrowserProvider(spawn).evaluate(mcOnly());
    expect(results[0]!.status).toBe('UNAVAILABLE');
    expect(spawn).toHaveBeenCalledTimes(1);
  });

  it('cortacircuitos: tras fallos consecutivos deja de crear Workers y calcula directamente en el hilo principal', async () => {
    const spawn = vi.fn((): WorkerLike => { throw new Error('bloqueado'); });
    const provider = createBrowserProvider(spawn, { maxFailures: 2, cooldownMs: 60_000 });
    const expected = await direct();
    const all = [] as Awaited<ReturnType<typeof direct>>[];
    for (let i = 0; i < 5; i++) all.push(await provider.evaluate(mcOnly()));
    expect(all.every((r) => JSON.stringify(r) === JSON.stringify(expected))).toBe(true);
    expect(spawn).toHaveBeenCalledTimes(2); // 3 de las 5 simulaciones ni lo intentaron
  });

  it('termina el Worker tras un periodo de inactividad y crea uno nuevo cuando hace falta', async () => {
    const workers: ReturnType<typeof fakeWorker>[] = [];
    const spawn = vi.fn(() => { const w = fakeWorker(); workers.push(w); return w; });
    const provider = createBrowserProvider(spawn, { idleMs: 15 });
    await provider.evaluate(mcOnly());
    await new Promise((r) => setTimeout(r, 60));
    expect(workers[0]!.terminate).toHaveBeenCalledTimes(1);
    await provider.evaluate(mcOnly());
    expect(spawn).toHaveBeenCalledTimes(2);
  });
});
