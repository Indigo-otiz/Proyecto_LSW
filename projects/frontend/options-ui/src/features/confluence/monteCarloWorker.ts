// Worker dedicado: ejecuta el core Monte Carlo (10,000 trayectorias oficiales) fuera del hilo principal.
// No cambia el cálculo: invoca el mismo plugin público de Quant Core con el mismo contexto.
import { monteCarloPlugin } from '@sixseven/quant-core/cores';

export interface McWorkerRequest {
  id: number;
  context: unknown;
}

export type McWorkerResponse =
  | { id: number; result: Awaited<ReturnType<typeof monteCarloPlugin.evaluate>> }
  | { id: number; error: { name: string; message: string } };

self.onmessage = async (event: MessageEvent<McWorkerRequest>) => {
  const { id, context } = event.data;
  try {
    const result = await monteCarloPlugin.evaluate(context as never);
    self.postMessage({ id, result } satisfies McWorkerResponse);
  } catch (error) {
    const e = error instanceof Error ? error : new Error(String(error));
    self.postMessage({ id, error: { name: e.name, message: e.message } } satisfies McWorkerResponse);
  }
};
