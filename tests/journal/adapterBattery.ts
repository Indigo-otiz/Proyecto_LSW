// Batería del adaptador al repositorio de órdenes (OJP-15, grupo F). La ejecutan la memoria (siempre) y los almacenes locales.
import { describe, expect, it } from 'vitest';
import { OrderIntentStatusSchema } from '@sixseven/contracts';
import type { JournalOrderIntentRepository } from '../../projects/rest-api/options_api/src/journal/index.js';
import { OWNER_A, OWNER_B, codeOf, makeIntent } from './helpers.js';
import { ReferenceOrderFlow, newBrokerDouble } from './referenceOrderFlow.js';

export interface AdapterHarness {
  /** Instancia NUEVA del adaptador sobre el MISMO almacén (simula reinicio u otra instancia); sin estado compartido en proceso. */
  repoFor(ownerRef?: string): JournalOrderIntentRepository;
  newAccountId(): Promise<string>;
}

export function runAdapterContract(name: string, setup: () => Promise<AdapterHarness>): void {
  describe(`adaptador OJP-15 — ${name}`, () => {
    it('create devuelve la vista con la revisión de partida y las lecturas la devuelven también', async () => {
      const h = await setup(); const repo = h.repoFor(); const acc = await h.newAccountId();
      const intent = makeIntent(acc);
      const v = await repo.create(intent);
      expect(v).toMatchObject({ id: intent.id, status: 'CREATED', revision: 1 });
      expect((await repo.findIntentById(intent.id))?.revision).toBe(1);
      expect((await repo.findByClientOrderId(intent.clientOrderId))?.revision).toBe(1);
      expect((await repo.listByAccount(acc)).map((x) => x.revision)).toEqual([1]);
      expect(await repo.findIntentById('00000000-0000-4000-8000-000000000000')).toBeNull();
    });

    it('create sobre un duplicado idéntico devuelve la vista existente; con otro dueño, un conflicto opaco', async () => {
      const h = await setup(); const acc = await h.newAccountId();
      const intent = makeIntent(acc);
      const first = await h.repoFor().create(intent);
      const again = await h.repoFor().create({ ...intent });
      expect(again).toEqual(first);
      const e = await h.repoFor(OWNER_B).create({ ...intent, id: makeIntent(acc).id, ownerRef: OWNER_B }).catch((x) => x);
      expect(e.code).toBe('JOURNAL_CONFLICT');
      expect(JSON.stringify(e) + e.message).not.toContain(OWNER_A);
    });

    it('encadena la vista devuelta por cada escritura: las transiciones reales de main, incluido el mismo estado con parche', async () => {
      const h = await setup(); const repo = h.repoFor(); const acc = await h.newAccountId();
      let v = await repo.create(makeIntent(acc));
      const step = async (to: Parameters<typeof repo.updateStatusIf>[1], updates: Parameters<typeof repo.updateStatusIf>[2] = {}) => {
        const next = await repo.updateStatusIf(v.id, to, updates, { expectedRevision: v.revision, expectedStatus: v.status });
        expect(next.revision).toBe(v.revision + 1);
        v = next;
      };
      await step('SUBMITTED');
      await step('ACCEPTED', { brokerOrderId: 'BRK-1', lastErrorMessage: null });
      await step('ACCEPTED', { lastErrorMessage: 'Cancelación pendiente de conciliación: x' }); // mismo estado con parche
      await step('UNKNOWN', { lastErrorMessage: 'pendiente' });
      await step('UNKNOWN', { lastErrorMessage: 'otra vez' });
      await step('FILLED', { brokerOrderId: 'BRK-1', filledQuantity: 1, filledAvgPriceCents: 150 });
      const stored = await repo.findIntentById(v.id);
      expect(stored).toMatchObject({ status: 'FILLED', brokerOrderId: 'BRK-1', filledQuantity: 1, revision: 7 });
    });

    it('admite CREATED→REJECTED, SUBMITTED→REJECTED/UNKNOWN y ACCEPTED→CANCELLED (grafo de D, no del puerto)', async () => {
      const h = await setup(); const repo = h.repoFor(); const acc = await h.newAccountId();
      for (const [from, to] of [['CREATED', 'REJECTED'], ['SUBMITTED', 'REJECTED'], ['SUBMITTED', 'UNKNOWN'], ['ACCEPTED', 'CANCELLED']] as const) {
        const v = await repo.create(makeIntent(acc, { status: from, brokerOrderId: from === 'ACCEPTED' ? 'B-1' : null }));
        expect((await repo.updateStatusIf(v.id, to, { lastErrorMessage: 'x' }, { expectedRevision: v.revision, expectedStatus: from })).status).toBe(to);
      }
    });

    it('ninguna transición se aplica sobre un estado terminal', async () => {
      const h = await setup(); const repo = h.repoFor(); const acc = await h.newAccountId();
      for (const status of ['FILLED', 'REJECTED', 'CANCELLED'] as const) {
        const v = await repo.create(makeIntent(acc, { status }));
        expect(await codeOf(repo.updateStatusIf(v.id, 'ACCEPTED', {}, { expectedRevision: v.revision, expectedStatus: status }))).toBe('JOURNAL_CONTRACT');
        expect(await repo.findIntentById(v.id)).toMatchObject({ status, revision: 1 });
      }
    });

    it('el updateStatus heredado falla cerrado, sin escribir ni usar una revisión fresca', async () => {
      const h = await setup(); const repo = h.repoFor(); const acc = await h.newAccountId();
      const v = await repo.create(makeIntent(acc));
      expect(await codeOf(repo.updateStatus(v.id, 'SUBMITTED'))).toBe('JOURNAL_CONTRACT');
      expect(await codeOf(repo.updateStatus(v.id, 'SUBMITTED', { lastErrorMessage: 'x' }))).toBe('JOURNAL_CONTRACT');
      expect(await repo.findIntentById(v.id)).toMatchObject({ status: 'CREATED', revision: 1 });
    });

    it('rechaza campos no modificables y estados ajenos sin escribir; ignora valores undefined', async () => {
      const h = await setup(); const repo = h.repoFor(); const acc = await h.newAccountId();
      const v = await repo.create(makeIntent(acc));
      const pre = { expectedRevision: v.revision, expectedStatus: v.status };
      expect(await codeOf(repo.updateStatusIf(v.id, 'SUBMITTED', { symbol: 'QQQ' } as never, pre))).toBe('JOURNAL_CONTRACT');
      expect(await codeOf(repo.updateStatusIf(v.id, 'SUBMITTED', { ownerRef: OWNER_B } as never, pre))).toBe('JOURNAL_CONTRACT');
      expect(await codeOf(repo.updateStatusIf(v.id, 'PARTIALLY_FILLED' as never, {}, pre))).toBe('JOURNAL_CONTRACT');
      expect(await repo.findIntentById(v.id)).toMatchObject({ status: 'CREATED', revision: 1, symbol: 'SPY' });
      const ok = await repo.updateStatusIf(v.id, 'SUBMITTED', { brokerOrderId: undefined, lastErrorMessage: undefined } as never, pre);
      expect(ok.status).toBe('SUBMITTED');
    });

    it('doble solicitud desde CREATED: una sola transmisión y la otra, conflicto antes del envío', async () => {
      const h = await setup(); const acc = await h.newAccountId();
      const created = await h.repoFor().create(makeIntent(acc));
      const broker = newBrokerDouble({ delayMs: 30 });
      const a = new ReferenceOrderFlow(h.repoFor(), broker); const b = new ReferenceOrderFlow(h.repoFor(), broker);
      const [ra, rb] = await Promise.all([a.submit(created.id), b.submit(created.id)]);
      expect(broker.sent).toHaveLength(1);
      const outcomes = [ra.outcome, rb.outcome];
      expect(outcomes.filter((o) => o === 'ACCEPTED')).toHaveLength(1);
      expect(outcomes.filter((o) => o !== 'ACCEPTED').every((o) => o === 'NOT_SENT_CONFLICT' || o === 'NOT_CREATED')).toBe(true);
      expect((await h.repoFor().findIntentById(created.id))).toMatchObject({ status: 'ACCEPTED', brokerOrderId: 'BRK-1', revision: 3 });
    });

    it('dos servicios que leyeron la misma vista: una transición se confirma y la otra es conflicto (sin relectura)', async () => {
      const h = await setup(); const acc = await h.newAccountId();
      const created = await h.repoFor().create(makeIntent(acc));
      const a = h.repoFor(); const b = h.repoFor();
      const [va, vb] = [await a.findIntentById(created.id), await b.findIntentById(created.id)];
      const out = await Promise.allSettled([
        a.updateStatusIf(created.id, 'SUBMITTED', {}, { expectedRevision: va!.revision, expectedStatus: va!.status }),
        b.updateStatusIf(created.id, 'SUBMITTED', {}, { expectedRevision: vb!.revision, expectedStatus: vb!.status }),
      ]);
      expect(out.filter((o) => o.status === 'fulfilled')).toHaveLength(1);
      expect(((out.find((o) => o.status === 'rejected') as PromiseRejectedResult).reason as { code: string }).code).toBe('JOURNAL_CONFLICT');
    });

    it('tras un reinicio la instancia nueva lee la revisión del almacén y una vista anterior recibe conflicto', async () => {
      const h = await setup(); const acc = await h.newAccountId();
      const before = h.repoFor();
      const created = await before.create(makeIntent(acc));
      const after = h.repoFor(); // otra instancia: no comparte nada en proceso
      const seen = await after.findIntentById(created.id);
      await after.updateStatusIf(created.id, 'SUBMITTED', {}, { expectedRevision: seen!.revision, expectedStatus: seen!.status });
      expect(await codeOf(before.updateStatusIf(created.id, 'SUBMITTED', {}, { expectedRevision: created.revision, expectedStatus: created.status }))).toBe('JOURNAL_CONFLICT');
      const fresh = await before.findIntentById(created.id);
      expect((await before.updateStatusIf(created.id, 'ACCEPTED', { brokerOrderId: 'B-9' }, { expectedRevision: fresh!.revision, expectedStatus: fresh!.status })).revision).toBe(3);
    });

    it('una vista obsoleta y un estado previo distinto con revisión coincidente son conflicto', async () => {
      const h = await setup(); const repo = h.repoFor(); const acc = await h.newAccountId();
      const v = await repo.create(makeIntent(acc));
      expect(await codeOf(repo.updateStatusIf(v.id, 'ACCEPTED', {}, { expectedRevision: v.revision, expectedStatus: 'SUBMITTED' }))).toBe('JOURNAL_CONFLICT');
      expect(await repo.findIntentById(v.id)).toMatchObject({ status: 'CREATED', revision: 1 });
    });

    it('un dueño ajeno no ve, no lista ni transiciona', async () => {
      const h = await setup(); const acc = await h.newAccountId();
      const v = await h.repoFor().create(makeIntent(acc));
      const other = h.repoFor(OWNER_B);
      expect(await other.findIntentById(v.id)).toBeNull();
      expect(await other.listByAccount(acc)).toEqual([]);
      expect(await codeOf(other.updateStatusIf(v.id, 'SUBMITTED', {}, { expectedRevision: 1, expectedStatus: 'CREATED' }))).toBe('JOURNAL_CONFLICT');
    });

    it('listUnresolved entrega las vistas no terminales con su revisión, sin modificarlas ni reenviar (4.5 de D)', async () => {
      const h = await setup(); const repo = h.repoFor(); const acc = await h.newAccountId();
      for (const status of OrderIntentStatusSchema.options) await repo.create(makeIntent(acc, { status, brokerOrderId: status === 'ACCEPTED' ? 'B-7' : null }));
      const after = h.repoFor(); // otra instancia: recuperación tras reinicio
      const un = await after.listUnresolved(acc);
      expect(un.map((v) => v.status).sort()).toEqual(['ACCEPTED', 'CREATED', 'SUBMITTED', 'UNKNOWN']);
      expect(un.every((v) => v.revision === 1)).toBe(true);
      expect(un.find((v) => v.status === 'ACCEPTED')?.brokerOrderId).toBe('B-7');
      expect((await after.listUnresolved()).length).toBe(4);
      expect(await h.repoFor(OWNER_B).listUnresolved(acc)).toEqual([]);
    });

    it('listByAccount recorre todas las páginas del puerto', async () => {
      const h = await setup(); const repo = h.repoFor(); const acc = await h.newAccountId();
      const ids: string[] = [];
      for (let i = 0; i < 205; i++) ids.push((await repo.create(makeIntent(acc))).id);
      expect((await repo.listByAccount(acc)).map((x) => x.id)).toEqual(ids);
    });

    it('el conjunto de estados que el adaptador conoce es el del contrato', () => {
      expect(OrderIntentStatusSchema.options).toHaveLength(7);
    });
  });
}
