import { describe, expect, it } from 'vitest';
import { randomUUID } from 'node:crypto';
import type { FillObservation, FillPort, FillRecord } from '../../projects/rest-api/options_api/src/fills/types.js';
import { codeOf, OWNER_A, OWNER_B, scopeFor } from '../journal/helpers.js';

export const observation = (accountId: string, intentId: string, over: Partial<FillObservation> = {}): FillObservation => ({
  accountId, intentId, instrument: 'OPTION', broker: 'ALPACA', brokerOrderId: `ord-${intentId}`,
  cumulativeQty: 3, cumulativeNotionalCents: 45000, incrementQty: 3, incrementNotionalCents: 45000, ...over,
});
export const previous = (f: FillRecord) => ({ fillSeq: f.fillSeq, key: f.key, payloadHash: f.payloadHash });
export interface FillHarness {
  port: FillPort;
  reopen(): FillPort;
  account(): Promise<string>;
  intent(accountId: string, owner?: string): Promise<string>;
}
export function runFillContract(name: string, setup: () => Promise<FillHarness>) {
  describe(`FillPort ${name}`, () => {
    it('ready solo lectura y primer fill durable/reabrible, sin aplicacion ni dinero derivado', async () => {
      const h = await setup(); const a = await h.account(); const i = await h.intent(a); const s = scopeFor(h.port);
      expect(await h.port.ready()).toEqual({ ok: true, missing: [] });
      const r = await h.port.recordFill(s, observation(a, i), null);
      expect(r.outcome).toBe('NEW'); if (r.outcome !== 'NEW') throw Error('NEW');
      expect(r.fill).toMatchObject({ fillSeq: 1, revision: 1, applied: false, appliedAt: null, accountId: a, ownerRef: OWNER_A });
      expect(r.fill.fillId).toMatch(/^[0-9a-f-]{14}5[0-9a-f-]{21}$/);
      expect(r.fill.payloadHash).toMatch(/^[0-9a-f]{64}$/);
      expect(await h.reopen().readLastFill(s, a, 'ALPACA', `ord-${i}`)).toEqual(r.fill);
      expect((await h.reopen().listUnapplied(s, a)).items).toEqual([r.fill]);
    });
    it('AC-F3 repeticion incluso tras avanzar secuencia o aplicar: misma identidad y cero filas nuevas', async () => {
      const h = await setup(); const a = await h.account(); const i = await h.intent(a); const s = scopeFor(h.port); const o = observation(a, i);
      const r = await h.port.recordFill(s, o, null); if (r.outcome !== 'NEW') throw Error('NEW');
      const second = await h.port.recordFill(s, { ...o, cumulativeQty: 7, incrementQty: 4, cumulativeNotionalCents: 105000, incrementNotionalCents: 60000 }, previous(r.fill));
      expect(second.outcome).toBe('NEW');
      for (let n = 0; n < 4; n++) expect(await h.reopen().recordFill(s, o, null)).toMatchObject({ outcome: 'DUPLICATE', fill: { fillId: r.fill.fillId } });
      expect((await h.port.listUnapplied(s, a)).items).toHaveLength(2);
      expect((await h.port.markApplied(s, r.fill.fillId, 1)).outcome).toBe('APPLIED');
      expect(await h.port.recordFill(s, o, null)).toMatchObject({ outcome: 'DUPLICATE', fill: { applied: true } });
    });
    it('AC-F5 misma cantidad con distinto nocional: CONFLICT, conserva observacion original', async () => {
      const h = await setup(); const a = await h.account(); const i = await h.intent(a); const s = scopeFor(h.port); const o = observation(a, i);
      const r = await h.port.recordFill(s, o, null);
      expect((await h.port.recordFill(s, { ...o, cumulativeNotionalCents: 45001, incrementNotionalCents: 45001 }, null)).outcome).toBe('CONFLICT');
      expect((await h.port.listUnapplied(s, a)).items).toHaveLength(1);
      expect(await h.port.readLastFill(s, a, 'ALPACA', o.brokerOrderId)).toEqual('fill' in r ? r.fill : null);
    });
    it('AC-R5 dos procesadores de la misma observacion y marca: NEW/DUPLICATE, CAS idempotente', async () => {
      const h = await setup(); const a = await h.account(); const i = await h.intent(a); const s = scopeFor(h.port); const o = observation(a, i);
      const rs = await Promise.all([h.port.recordFill(s, o, null), h.reopen().recordFill(s, o, null)]);
      expect(rs.map(r => r.outcome).sort()).toEqual(['DUPLICATE', 'NEW']);
      const f = (await h.port.listUnapplied(s, a)).items[0]!;
      expect((await h.port.markApplied(s, f.fillId, 99)).outcome).toBe('STALE');
      const marked = await Promise.all([h.port.markApplied(s, f.fillId, f.revision), h.reopen().markApplied(s, f.fillId, f.revision)]);
      expect(marked.map(r => r.outcome).sort()).toEqual(['APPLIED', 'DUPLICATE']);
      expect((await h.reopen().listUnapplied(s, a)).items).toHaveLength(0);
      expect(await h.port.getById(s, f.fillId)).toMatchObject({ applied: true, revision: 2 });
    });
    it('AC-F9 secuencias por orden independientes, y dos candidatos a la siguiente secuencia: NEW/STALE', async () => {
      const h = await setup(); const a = await h.account(); const i = await h.intent(a); const j = await h.intent(a); const s = scopeFor(h.port);
      const first = await h.port.recordFill(s, observation(a, i), null); if (first.outcome !== 'NEW') throw Error('NEW');
      const other = await h.port.recordFill(s, observation(a, j), null); expect(other).toMatchObject({ outcome: 'NEW', fill: { fillSeq: 1 } });
      const next = observation(a, i, { cumulativeQty: 7, incrementQty: 4, cumulativeNotionalCents: 105000, incrementNotionalCents: 60000 });
      const later = observation(a, i, { cumulativeQty: 8, incrementQty: 5, cumulativeNotionalCents: 120000, incrementNotionalCents: 75000 });
      const rs = await Promise.all([h.port.recordFill(s, next, previous(first.fill)), h.reopen().recordFill(s, later, previous(first.fill))]);
      expect(rs.map(r => r.outcome).sort()).toEqual(['NEW', 'STALE']);
      expect((await h.port.listUnapplied(s, a)).items).toHaveLength(3);
    });
    it('execId unico opcional, nulo normalizado; colisiones de exec/cantidad con otra carga son CONFLICT', async () => {
      const h = await setup(); const a = await h.account(); const i = await h.intent(a); const s = scopeFor(h.port); const o = observation(a, i, { execId: 'exec-1' });
      const first = await h.port.recordFill(s, o, null); if (first.outcome !== 'NEW') throw Error('NEW');
      expect((await h.port.recordFill(s, { ...o }, null)).outcome).toBe('DUPLICATE');
      expect((await h.port.recordFill(s, { ...o, execId: 'exec-2' }, null)).outcome).toBe('CONFLICT');
      expect((await h.port.recordFill(s, { ...o, cumulativeQty: 7, incrementQty: 4, cumulativeNotionalCents: 105000, incrementNotionalCents: 60000 }, previous(first.fill))).outcome).toBe('CONFLICT');
    });
    it('AC-K5 alcance: otro almacen, dueño o cuenta no leen/marcan ni anexan sobre el fill', async () => {
      const h = await setup(); const a = await h.account(); const b = await h.account(); const i = await h.intent(a); const s = scopeFor(h.port); const o = observation(a, i);
      const r = await h.port.recordFill(s, o, null); if (r.outcome !== 'NEW') throw Error('NEW');
      const stranger = scopeFor(h.port, OWNER_B);
      expect(await h.port.getById(stranger, r.fill.fillId)).toBeNull();
      expect(await h.port.readLastFill(stranger, a, 'ALPACA', o.brokerOrderId)).toBeNull();
      expect((await h.port.listUnapplied(stranger, a)).items).toEqual([]);
      expect((await h.port.markApplied(stranger, r.fill.fillId, 1)).outcome).toBe('NOT_FOUND');
      expect(await codeOf(h.port.recordFill(stranger, o, null))).toBe('JOURNAL_CONTRACT');
      expect(await codeOf(h.port.recordFill(s, { ...o, accountId: b }, null))).toBe('JOURNAL_CONTRACT');
      const wrong = { ...s, datastore: s.datastore === 'MONGODB' ? 'POSTGRES_SUPABASE' as const : 'MONGODB' as const };
      expect(await codeOf(h.port.listUnapplied(wrong, a))).toBe('JOURNAL_CONTRACT');
    });
    it('AC-E1 y validacion: EQUITY, importes/cantidades inseguros, gaps y previa falsa no escriben', async () => {
      const h = await setup(); const a = await h.account(); const i = await h.intent(a); const s = scopeFor(h.port); const o = observation(a, i);
      for (const patch of [{ instrument: 'EQUITY' }, { cumulativeQty: 0 }, { incrementQty: 0.5 }, { cumulativeNotionalCents: Number.MAX_SAFE_INTEGER + 1 }, { incrementNotionalCents: -1 }, { intentId: randomUUID() }, { brokerOrderId: 'otra-orden' }]) {
        expect(await codeOf(h.port.recordFill(s, { ...o, ...patch } as FillObservation, null))).toBe('JOURNAL_CONTRACT');
      }
      expect((await h.port.recordFill(s, o, { fillSeq: 1, key: 'inexistente', payloadHash: 'a'.repeat(64) })).outcome).toBe('STALE');
      expect((await h.port.listUnapplied(s, a)).items).toEqual([]);
    });
    it('lecturas acotadas: cursor por fillId estable sin saltar ordenes de la misma cuenta', async () => {
      const h = await setup(); const a = await h.account(); const s = scopeFor(h.port);
      for (let n = 0; n < 3; n++) { const i = await h.intent(a); await h.port.recordFill(s, observation(a, i), null); }
      const first = await h.port.listUnapplied(s, a, { limit: 2 });
      expect(first.items).toHaveLength(2); expect(first.next).toBeTruthy();
      const second = await h.port.listUnapplied(s, a, { limit: 2, after: first.next?.toUpperCase() });
      expect(second.items).toHaveLength(1); expect(new Set([...first.items, ...second.items].map(f => f.fillId)).size).toBe(3);
      expect(await codeOf(h.port.listUnapplied(s, a, { limit: 501 }))).toBe('JOURNAL_CONTRACT');
    });
    it('W1 UUID: misma identidad al escribir, leer, listar y marcar con mayusculas', async () => {
      const h=await setup();const a=await h.account();const i=await h.intent(a);const s=scopeFor(h.port);
      const r=await h.port.recordFill(s,observation(a,i,{accountId:a.toUpperCase(),intentId:i.toUpperCase()}),null);if(r.outcome!=='NEW')throw Error('NEW');
      expect((await h.port.listUnapplied(s,a.toUpperCase())).items).toEqual([r.fill]);
      expect(await h.port.readLastFill(s,a.toUpperCase(),'ALPACA',`ord-${i}`)).toEqual(r.fill);
      expect(await h.port.getById(s,r.fill.fillId.toUpperCase())).toEqual(r.fill);
      expect((await h.port.markApplied(s,r.fill.fillId.toUpperCase(),1)).outcome).toBe('APPLIED');
    });
  });
}
