// Fase 6B.2 (corrección Basic): barras sin `end` en consultas actuales; `end` conservado en cortes explícitos. Todo sintético.
import { describe, expect, it } from 'vitest';
// @ts-expect-error módulo .mjs sin tipos
import * as V from '../../scripts/provider-verifier/verify-providers.mjs';
// @ts-expect-error módulo .mjs sin tipos
import * as FX from '../../scripts/provider-verifier/fixtures.mjs';

const keys = { alpaca: { 'APCA-API-KEY-ID': 'K', 'APCA-API-SECRET-KEY': 'S' } };
const run = (scenario: string, current: boolean, log: any[] = []) =>
  V.runVerification({ transport: FX.makeTransport(scenario, log), keys, providers: ['ALPACA'], expiration: FX.SIM_EXPIRATION, contract: FX.SIM_CONTRACT, asOf: FX.SIM_AS_OF, current });
const barCalls = (log: any[]) => log.filter((l) => new URL(l.url).pathname === '/v1beta1/options/bars').map((l) => new URL(l.url));
const bars = (rep: any) => rep.results.filter((r: any) => r.endpoint === '/v1beta1/options/bars');

describe('barras de opciones y plan Basic', () => {
  it('consulta actual: ninguna solicitud de barras lleva `end`; con plan Basic las barras son PASS', async () => {
    const log: any[] = []; const rep = await run('basic-plan', true, log);
    const calls = barCalls(log); expect(calls.length).toBe(2);
    for (const u of calls) { expect(u.searchParams.has('end')).toBe(false); expect(u.searchParams.get('timeframe')).toBe('1Day'); expect(u.searchParams.has('start')).toBe(true); }
    expect(bars(rep).map((r: any) => r.result)).toEqual(['PASS', 'PASS']);
  });
  it('corte histórico explícito: se conserva `end` y un 403 por límite de suscripción se informa como tal (no se oculta ni se reinterpreta)', async () => {
    const log: any[] = []; const rep = await run('basic-plan', false, log);
    for (const u of barCalls(log)) expect(u.searchParams.has('end')).toBe(true);
    for (const r of bars(rep)) { expect(r.result).toBe('BLOCKED'); expect(r.coverage.errorClass).toBe('FORBIDDEN_OR_NO_SUBSCRIPTION'); }
  });
  it('datos insuficientes: pocas sesiones → INCONCLUSIVE, nunca PASS ni ceros', async () => {
    const rep = await V.runVerification({ transport: FX.makeTransport('incomplete'), keys, providers: ['ALPACA'], expiration: FX.SIM_EXPIRATION, contract: FX.SIM_CONTRACT, asOf: FX.SIM_AS_OF, current: true });
    const h = bars(rep)[0]; expect(h.result).toBe('INCONCLUSIVE'); expect(h.coverage.priorSessionsWithBar).toBeLessThan(20);
  });
  it('por omisión, un corte simulado lejano del reloj conserva `end` (simulación) y uno igual al reloj lo omite (real)', async () => {
    const l1: any[] = []; await V.runVerification({ transport: FX.makeTransport('ok', l1), keys, providers: ['ALPACA'], expiration: FX.SIM_EXPIRATION, contract: FX.SIM_CONTRACT, asOf: FX.SIM_AS_OF });
    for (const u of barCalls(l1)) expect(u.searchParams.has('end')).toBe(true);
    const l2: any[] = []; await V.runVerification({ transport: FX.makeTransport('ok', l2), keys, providers: ['ALPACA'], expiration: FX.SIM_EXPIRATION, contract: FX.SIM_CONTRACT, asOf: new Date().toISOString() });
    for (const u of barCalls(l2)) expect(u.searchParams.has('end')).toBe(false);
  });
});
