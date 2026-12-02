// Fase 6B.2: la cabecera X-Finnhub-Token debe ser exactamente la clave (no «[object Object]»). Sintético.
import { afterEach, describe, expect, it, vi } from 'vitest';
// @ts-expect-error módulo .mjs sin tipos
import * as V from '../../scripts/provider-verifier/verify-providers.mjs';
// @ts-expect-error módulo .mjs sin tipos
import * as FX from '../../scripts/provider-verifier/fixtures.mjs';

const KEY = 'FINKEY12345';
const ENV = { PROVIDER_VERIFY_REAL_AUTHORIZED: V.REAL_AUTH_TOKEN, FINNHUB_API_KEY: KEY };
const nextFriday = () => { let d = new Date(Date.now() + 30 * 86_400_000); while (d.getUTCDay() !== 5 || d.toISOString().slice(0, 10) === FX.SIM_EXPIRATION) d = new Date(d.getTime() + 86_400_000); return d.toISOString().slice(0, 10); };
afterEach(() => vi.restoreAllMocks());

describe('autenticación de Finnhub', () => {
  it('las tres consultas envían X-Finnhub-Token === clave, nunca [object Object]', async () => {
    const seen: any[] = []; const inner = FX.makeTransport('ok');
    const transport = async (url: string, init: any) => { seen.push({ url, headers: init?.headers }); return inner(url, init); };
    await V.runVerification({ transport, keys: { finnhub: { 'X-Finnhub-Token': KEY } }, providers: ['FINNHUB'], expiration: FX.SIM_EXPIRATION, asOf: FX.SIM_AS_OF });
    expect(seen.length).toBe(3);
    for (const s of seen) { expect(s.headers).toEqual({ 'X-Finnhub-Token': KEY }); expect(s.url).not.toContain(KEY); }
  });
  it('real (fetch simulado): cabecera exacta; la clave no aparece en URL, consola ni informe; Alpaca sigue con sus cabeceras APCA', async () => {
    const calls: any[] = [];
    vi.spyOn(globalThis, 'fetch').mockImplementation((async (url: string, init: any) => { calls.push({ url: String(url), init }); return new Response(`Invalid API key ${KEY}`, { status: 401 }); }) as any);
    const out: string[] = []; vi.spyOn(console, 'log').mockImplementation((s: string) => { out.push(String(s)); }); vi.spyOn(console, 'error').mockImplementation((s: string) => { out.push(String(s)); });
    const exp = nextFriday(); const occ = `AAPL${exp.slice(2, 4)}${exp.slice(5, 7)}${exp.slice(8, 10)}C00200000`;
    await V.main(['--real', '--providers', 'FINNHUB', '--symbol', 'AAPL', '--expiration', exp, '--contract', occ, '--min-interval-ms', '250'], ENV);
    expect(calls.length).toBe(3);
    for (const c of calls) { expect(c.init.headers).toEqual({ 'X-Finnhub-Token': KEY }); expect(c.url).not.toContain(KEY); }
    expect(out.join('\n')).not.toContain(KEY);
    // Alpaca sin cambios
    const A = { 'APCA-API-KEY-ID': 'AK12345', 'APCA-API-SECRET-KEY': 'AS12345' }; const seen: any[] = []; const inner = FX.makeTransport('ok');
    await V.runVerification({ transport: async (u: string, i: any) => { seen.push(i?.headers); return inner(u, i); }, keys: { alpaca: A }, providers: ['ALPACA'], expiration: FX.SIM_EXPIRATION, contract: FX.SIM_CONTRACT, asOf: FX.SIM_AS_OF });
    for (const h of seen) expect(h).toEqual(A);
  });
});
