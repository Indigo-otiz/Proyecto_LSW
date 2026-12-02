// Batería de contrato compartida por las tres implementaciones de `OrderJournalPort` (memoria, PostgreSQL por PostgREST, MongoDB).
import { describe, expect, it } from 'vitest';
import { OrderIntentStatusSchema, type OrderIntentStatus } from '@sixseven/contracts';
import { isUnresolvedStatus, type OrderJournalPort } from '../../projects/rest-api/options_api/src/journal/index.js';
import { OWNER_A, OWNER_B, codeOf, makeIntent, scopeFor } from './helpers.js';

export interface JournalHarness {
  /** Puerto limpio sobre el almacén de la prueba. */
  port: OrderJournalPort;
  /** Segundo puerto sobre el MISMO almacén: simula un reinicio o a otra instancia (sin estado compartido en proceso). */
  reopen(): OrderJournalPort;
  /** Cuenta válida para el almacén (en PostgreSQL existe una fila real por la clave foránea). */
  newAccountId(): Promise<string>;
}

export function runJournalContract(name: string, setup: () => Promise<JournalHarness>): void {
  describe(`contrato OrderJournalPort — ${name}`, () => {
    it('declara un único almacén y su durabilidad', async () => {
      const { port } = await setup();
      expect(['POSTGRES_SUPABASE', 'MONGODB']).toContain(port.datastore);
      expect(typeof port.durable).toBe('boolean');
    });

    it('OJP-04/05: append registra con revisión 1 y devuelve el registro confirmado', async () => {
      const h = await setup(); const acc = await h.newAccountId();
      const intent = makeIntent(acc);
      const r = await h.port.append(scopeFor(h.port), intent);
      expect(r.existing).toBe(false);
      expect(r.record.revision).toBe(1);
      expect(r.record.requestHash).toMatch(/^[0-9a-f]{64}$/);
      expect(r.record.intent).toMatchObject({ id: intent.id, clientOrderId: intent.clientOrderId, status: 'CREATED', ownerRef: OWNER_A });
    });

    it('OJP-05: reintento idéntico identifica la existente y deja una sola', async () => {
      const h = await setup(); const acc = await h.newAccountId();
      const intent = makeIntent(acc);
      await h.port.append(scopeFor(h.port), intent);
      const again = await h.port.append(scopeFor(h.port), { ...intent });
      expect(again.existing).toBe(true);
      expect(again.record.revision).toBe(1);
      expect((await h.port.listByAccount(scopeFor(h.port), acc)).items).toHaveLength(1);
    });

    it('OJP-05: mismo identificador con otro precio es conflicto y no cambia la original', async () => {
      const h = await setup(); const acc = await h.newAccountId();
      const intent = makeIntent(acc);
      await h.port.append(scopeFor(h.port), intent);
      expect(await codeOf(h.port.append(scopeFor(h.port), { ...intent, id: makeIntent(acc).id, limitPriceCents: 999 }))).toBe('JOURNAL_CONFLICT');
      const stored = await h.port.getByClientOrderId(scopeFor(h.port), intent.clientOrderId);
      expect(stored?.intent.limitPriceCents).toBe(150);
    });

    it('OJP-05: el mismo identificador de otro dueño falla igual que el de parámetros distintos, sin datos ajenos', async () => {
      const h = await setup(); const acc = await h.newAccountId();
      const intent = makeIntent(acc);
      await h.port.append(scopeFor(h.port), intent);
      let sameOwnerDifferent: unknown; let otherOwner: unknown;
      try { await h.port.append(scopeFor(h.port), { ...intent, id: makeIntent(acc).id, limitPriceCents: 7 }); } catch (e) { sameOwnerDifferent = e; }
      try { await h.port.append(scopeFor(h.port, OWNER_B), { ...intent, id: makeIntent(acc).id, ownerRef: OWNER_B }); } catch (e) { otherOwner = e; }
      expect((otherOwner as { code?: string }).code).toBe('JOURNAL_CONFLICT');
      expect((otherOwner as Error).message).toBe((sameOwnerDifferent as Error).message);
      expect(JSON.stringify(otherOwner)).not.toContain(OWNER_A);
      expect(String((otherOwner as Error).message)).not.toContain(OWNER_A);
    });

    it('OJP-05: dos registros idénticos simultáneos dejan una sola intención y ambas respuestas la identifican', async () => {
      const h = await setup(); const acc = await h.newAccountId();
      const intent = makeIntent(acc);
      const [a, b] = await Promise.all([h.port.append(scopeFor(h.port), { ...intent }), h.port.append(scopeFor(h.port), { ...intent })]);
      expect(a.record.intent.id).toBe(intent.id);
      expect(b.record.intent.id).toBe(intent.id);
      expect([a.existing, b.existing].sort()).toEqual([false, true]);
      expect((await h.port.listByAccount(scopeFor(h.port), acc)).items).toHaveLength(1);
    });

    it('OJP-01: un alcance de otro almacén o un dueño distinto del de la intención se rechaza como contrato', async () => {
      const h = await setup(); const acc = await h.newAccountId();
      const other = h.port.datastore === 'MONGODB' ? 'POSTGRES_SUPABASE' : 'MONGODB';
      expect(await codeOf(h.port.append({ ...scopeFor(h.port), datastore: other }, makeIntent(acc)))).toBe('JOURNAL_CONTRACT');
      expect(await codeOf(h.port.append(scopeFor(h.port, OWNER_B), makeIntent(acc, { ownerRef: OWNER_A })))).toBe('JOURNAL_CONTRACT');
      expect(await codeOf(h.port.append({ ...scopeFor(h.port), sid: '' }, makeIntent(acc)))).toBe('JOURNAL_CONTRACT');
      expect(await codeOf(h.port.append(scopeFor(h.port), { ...makeIntent(acc), clientOrderId: 'x' } as never))).toBe('JOURNAL_CONTRACT');
    });

    it('OJP-06: la transición confirma estado, brokerOrderId y revisión incrementada', async () => {
      const h = await setup(); const acc = await h.newAccountId();
      const { record } = await h.port.append(scopeFor(h.port), makeIntent(acc));
      const sub = await h.port.transition(scopeFor(h.port), record.intent.id, { expectedRevision: 1, expectedStatus: 'CREATED' }, { status: 'SUBMITTED' });
      expect(sub.revision).toBe(2);
      expect(sub.intent.brokerOrderId ?? null).toBeNull();
      const acp = await h.port.transition(scopeFor(h.port), record.intent.id, { expectedRevision: 2, expectedStatus: 'SUBMITTED' }, { status: 'ACCEPTED', patch: { brokerOrderId: 'BRK-123' } });
      expect(acp.revision).toBe(3);
      const read = await h.port.getById(scopeFor(h.port), record.intent.id);
      expect(read?.intent).toMatchObject({ status: 'ACCEPTED', brokerOrderId: 'BRK-123' });
      expect(read?.revision).toBe(3);
    });

    it('OJP-06: ACCEPTED→UNKNOWN conserva el brokerOrderId ya persistido', async () => {
      const h = await setup(); const acc = await h.newAccountId();
      const { record } = await h.port.append(scopeFor(h.port), makeIntent(acc, { status: 'ACCEPTED', brokerOrderId: 'BRK-9' }));
      const unk = await h.port.transition(scopeFor(h.port), record.intent.id, { expectedRevision: 1, expectedStatus: 'ACCEPTED' }, { status: 'UNKNOWN', patch: { lastErrorMessage: 'conciliación pendiente' } });
      expect(unk.intent).toMatchObject({ status: 'UNKNOWN', brokerOrderId: 'BRK-9', lastErrorMessage: 'conciliación pendiente' });
    });

    it('OJP-06: una revisión desfasada falla por conflicto y no modifica la intención', async () => {
      const h = await setup(); const acc = await h.newAccountId();
      const { record } = await h.port.append(scopeFor(h.port), makeIntent(acc));
      await h.port.transition(scopeFor(h.port), record.intent.id, { expectedRevision: 1, expectedStatus: 'CREATED' }, { status: 'SUBMITTED' });
      expect(await codeOf(h.port.transition(scopeFor(h.port), record.intent.id, { expectedRevision: 1, expectedStatus: 'CREATED' }, { status: 'SUBMITTED' }))).toBe('JOURNAL_CONFLICT');
      expect((await h.port.getById(scopeFor(h.port), record.intent.id))?.revision).toBe(2);
    });

    it('OJP-06: el estado previo distinto con revisión coincidente es conflicto', async () => {
      const h = await setup(); const acc = await h.newAccountId();
      const { record } = await h.port.append(scopeFor(h.port), makeIntent(acc));
      expect(await codeOf(h.port.transition(scopeFor(h.port), record.intent.id, { expectedRevision: 1, expectedStatus: 'SUBMITTED' }, { status: 'ACCEPTED' }))).toBe('JOURNAL_CONFLICT');
      expect((await h.port.getById(scopeFor(h.port), record.intent.id))?.intent.status).toBe('CREATED');
    });

    it('OJP-06: dos transiciones concurrentes sobre la misma revisión: una se confirma y la otra falla', async () => {
      const h = await setup(); const acc = await h.newAccountId();
      const { record } = await h.port.append(scopeFor(h.port), makeIntent(acc));
      const go = () => h.port.transition(scopeFor(h.port), record.intent.id, { expectedRevision: 1, expectedStatus: 'CREATED' }, { status: 'SUBMITTED' });
      const out = await Promise.allSettled([go(), go()]);
      expect(out.filter((o) => o.status === 'fulfilled')).toHaveLength(1);
      const failed = out.find((o) => o.status === 'rejected') as PromiseRejectedResult;
      expect(failed.reason.code).toBe('JOURNAL_CONFLICT');
    });

    it('OJP-06: la segunda instancia (reinicio) usa la revisión leída del almacén y una instancia anterior obtiene conflicto', async () => {
      const h = await setup(); const acc = await h.newAccountId();
      const { record } = await h.port.append(scopeFor(h.port), makeIntent(acc));
      const after = h.reopen();
      const seen = await after.getById(scopeFor(after), record.intent.id);
      await after.transition(scopeFor(after), record.intent.id, { expectedRevision: seen!.revision, expectedStatus: seen!.intent.status }, { status: 'SUBMITTED' });
      expect(await codeOf(h.port.transition(scopeFor(h.port), record.intent.id, { expectedRevision: record.revision, expectedStatus: 'CREATED' }, { status: 'SUBMITTED' }))).toBe('JOURNAL_CONFLICT');
    });

    it('OJP-06: un estado ajeno al contrato o un campo no permitido en el patch se rechazan sin escribir', async () => {
      const h = await setup(); const acc = await h.newAccountId();
      const { record } = await h.port.append(scopeFor(h.port), makeIntent(acc));
      const pre = { expectedRevision: 1, expectedStatus: 'CREATED' as OrderIntentStatus };
      expect(await codeOf(h.port.transition(scopeFor(h.port), record.intent.id, pre, { status: 'PARTIALLY_FILLED' as never }))).toBe('JOURNAL_CONTRACT');
      expect(await codeOf(h.port.transition(scopeFor(h.port), record.intent.id, pre, { status: 'SUBMITTED', patch: { symbol: 'QQQ' } as never }))).toBe('JOURNAL_CONTRACT');
      expect(await codeOf(h.port.transition(scopeFor(h.port), record.intent.id, { expectedRevision: 0 as never, expectedStatus: 'CREATED' }, { status: 'SUBMITTED' }))).toBe('JOURNAL_CONTRACT');
      const stored = await h.port.getById(scopeFor(h.port), record.intent.id);
      expect(stored).toMatchObject({ revision: 1 });
      expect(stored?.intent.symbol).toBe('SPY');
    });

    it('OJP-07: una intención de otro dueño es «no encontrada» y su transición es conflicto', async () => {
      const h = await setup(); const acc = await h.newAccountId();
      const { record } = await h.port.append(scopeFor(h.port), makeIntent(acc));
      expect(await h.port.getById(scopeFor(h.port, OWNER_B), record.intent.id)).toBeNull();
      expect(await h.port.getByClientOrderId(scopeFor(h.port, OWNER_B), record.intent.clientOrderId)).toBeNull();
      expect((await h.port.listByAccount(scopeFor(h.port, OWNER_B), acc)).items).toEqual([]);
      expect(await codeOf(h.port.transition(scopeFor(h.port, OWNER_B), record.intent.id, { expectedRevision: 1, expectedStatus: 'CREATED' }, { status: 'SUBMITTED' }))).toBe('JOURNAL_CONFLICT');
      expect((await h.port.getById(scopeFor(h.port), record.intent.id))?.revision).toBe(1);
    });

    it('lecturas de un identificador inexistente devuelven null y no crean nada', async () => {
      const h = await setup();
      expect(await h.port.getById(scopeFor(h.port), '00000000-0000-4000-8000-000000000000')).toBeNull();
      expect(await h.port.getByClientOrderId(scopeFor(h.port), 'no-existe-0001')).toBeNull();
    });

    it('OJP-07: el listado está acotado, ordenado de forma determinista y ofrece cómo continuar', async () => {
      const h = await setup(); const acc = await h.newAccountId();
      const ids: string[] = [];
      for (let i = 0; i < 5; i++) ids.push((await h.port.append(scopeFor(h.port), makeIntent(acc))).record.intent.id);
      const p1 = await h.port.listByAccount(scopeFor(h.port), acc, { limit: 2 });
      expect(p1.items).toHaveLength(2); expect(p1.next).toBeTruthy();
      const p2 = await h.port.listByAccount(scopeFor(h.port), acc, { limit: 2, cursor: p1.next });
      const p3 = await h.port.listByAccount(scopeFor(h.port), acc, { limit: 2, cursor: p2.next });
      expect(p3.items).toHaveLength(1); expect(p3.next).toBeUndefined();
      const seen = [...p1.items, ...p2.items, ...p3.items].map((r) => r.intent.id);
      expect(seen).toEqual(ids);
      const again = await h.port.listByAccount(scopeFor(h.port), acc, { limit: 2 });
      expect(again.items.map((r) => r.intent.id)).toEqual(p1.items.map((r) => r.intent.id));
      expect(await codeOf(h.port.listByAccount(scopeFor(h.port), acc, { limit: 0 }))).toBe('JOURNAL_CONTRACT');
      expect(await codeOf(h.port.listByAccount(scopeFor(h.port), acc, { cursor: '###' }))).toBe('JOURNAL_CONTRACT');
    });

    it('OJP-08: listUnresolved devuelve exactamente las no terminales, incluida ACCEPTED, sin modificarlas', async () => {
      const h = await setup(); const acc = await h.newAccountId();
      const byStatus = new Map<string, string>();
      for (const status of OrderIntentStatusSchema.options) {
        const r = await h.port.append(scopeFor(h.port), makeIntent(acc, { status, brokerOrderId: status === 'ACCEPTED' ? 'BRK-1' : null }));
        byStatus.set(status, r.record.intent.id);
      }
      const other = await h.newAccountId();
      await h.port.append(scopeFor(h.port), makeIntent(other, { status: 'UNKNOWN' }));
      const un = await h.port.listUnresolved(scopeFor(h.port), acc);
      expect(un.map((r) => r.intent.status).sort()).toEqual(['ACCEPTED', 'CREATED', 'SUBMITTED', 'UNKNOWN']);
      expect(un.every((r) => isUnresolvedStatus(r.intent.status) && r.revision === 1)).toBe(true);
      expect(un.find((r) => r.intent.status === 'ACCEPTED')?.intent.brokerOrderId).toBe('BRK-1');
      expect((await h.port.listUnresolved(scopeFor(h.port))).length).toBe(5);
      expect((await h.port.listUnresolved(scopeFor(h.port, OWNER_B))).length).toBe(0);
    });

    it('OJP-08: tras un reinicio las intenciones SUBMITTED y ACCEPTED se recuperan intactas', async () => {
      const h = await setup(); const acc = await h.newAccountId();
      const sub = await h.port.append(scopeFor(h.port), makeIntent(acc, { status: 'SUBMITTED' }));
      const acp = await h.port.append(scopeFor(h.port), makeIntent(acc, { status: 'ACCEPTED', brokerOrderId: 'BRK-7' }));
      const after = h.reopen();
      const un = await after.listUnresolved(scopeFor(after), acc);
      expect(un.map((r) => r.intent.id).sort()).toEqual([sub.record.intent.id, acp.record.intent.id].sort());
      expect((await after.getById(scopeFor(after), acp.record.intent.id))?.intent.brokerOrderId).toBe('BRK-7');
    });

    it('ready(): un almacén con el esquema del diario está listo', async () => {
      const { port } = await setup();
      const r = await port.ready();
      expect(r.ok).toBe(true); expect(r.missing).toEqual([]);
    });
  });
}
