import { afterEach, describe, expect, it, vi } from 'vitest';
import { ApiClient } from '../api';

// Regresión de v2-sesion-token-v2 (S1/S2): el cliente envía el almacén de su sesión en el encabezado y reenvía el
// Bearer recibido; un nuevo inicio de sesión (p. ej. al cambiar de almacén) reemplaza el token. DOBLE: fetch simulado.
const reply = (data: unknown) => new Response(JSON.stringify({ status: 'success', data }), { status: 200 });

describe('cliente de API con token v2', () => {
  afterEach(() => { vi.restoreAllMocks(); try { globalThis.sessionStorage?.clear(); } catch { /* sin almacenamiento */ } });

  it('login con almacén explícito: el Bearer recibido se reenvía y el encabezado de almacén coincide con el elegido', async () => {
    const seen: Array<{ url: string; headers: Record<string, string>; body?: any }> = [];
    vi.spyOn(globalThis, 'fetch').mockImplementation(async (url: any, init: any) => {
      seen.push({ url: String(url), headers: init?.headers ?? {}, body: init?.body ? JSON.parse(init.body) : undefined });
      return String(url).endsWith('/auth/login') ? reply({ message: 'ok', accessToken: 'v2.cuerpo.firma', user: { accounts: [] } }) : reply([]);
    });
    const api = new ApiClient();
    api.setDatastore('MONGODB');
    const res = await api.loginUser('a@x.com', 'pw', 'MONGODB', 'ALPACA_PAPER');
    expect(res.success).toBe(true);
    expect(seen[0]!.body.chosenDatastore).toBe('MONGODB'); // explícito: nunca se omite
    await api.getOrders();
    const next = seen[seen.length - 1]!;
    expect(next.headers['X-Datastore-Mode']).toBe('MONGODB');
    expect(next.headers['Authorization']).toBe('Bearer v2.cuerpo.firma');
  });

  it('re-login en otro almacén reemplaza token y encabezado (sin mezclar el almacén anterior)', async () => {
    const seen: Array<{ headers: Record<string, string> }> = [];
    let n = 0;
    vi.spyOn(globalThis, 'fetch').mockImplementation(async (url: any, init: any) => {
      seen.push({ headers: init?.headers ?? {} });
      return String(url).endsWith('/auth/login') ? reply({ message: 'ok', accessToken: `v2.sesion${++n}.firma`, user: { accounts: [] } }) : reply([]);
    });
    const api = new ApiClient();
    api.setDatastore('MONGODB');
    await api.loginUser('a@x.com', 'pw', 'MONGODB', 'ALPACA_PAPER');
    api.setDatastore('POSTGRES_SUPABASE');
    await api.loginUser('a@x.com', 'pw', 'POSTGRES_SUPABASE', 'ALPACA_PAPER');
    await api.getOrders();
    const last = seen[seen.length - 1]!;
    expect(last.headers['X-Datastore-Mode']).toBe('POSTGRES_SUPABASE');
    expect(last.headers['Authorization']).toBe('Bearer v2.sesion2.firma');
  });
});
