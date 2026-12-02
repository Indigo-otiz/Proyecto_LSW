// Batería de contrato compartida por las tres implementaciones del libro (memoria, PostgreSQL por PostgREST, MongoDB).
import { describe, expect, it } from 'vitest';
import { randomUUID } from 'node:crypto';
import { LEDGER_MOVEMENT_TYPES, PROVISIONAL_MOVEMENT_TYPES, payloadHashOf } from '../../projects/rest-api/options_api/src/ledger/index.js';
import type { LedgerPort } from '../../projects/rest-api/options_api/src/ledger/index.js';
import { OWNER_A, OWNER_B, codeOf, deposit, reserve, scopeFor, seed } from './helpers.js';

export interface LedgerHarness {
  port: LedgerPort;
  /** Otro puerto sobre el MISMO almacén (reinicio u otra instancia). */
  reopen(): LedgerPort;
  newAccountId(): Promise<string>;
  /** Crea una intención en el journal del MISMO almacén y devuelve su id (misma cuenta y dueño). */
  seedIntent(accountId: string, ownerRef?: string): Promise<string>;
}

export function runLedgerContract(name: string, setup: () => Promise<LedgerHarness>): void {
  describe(`contrato LedgerPort — ${name}`, () => {
    it('declara un único almacén; ready() está listo con el esquema declarado', async () => {
      const { port } = await setup();
      expect(['POSTGRES_SUPABASE', 'MONGODB']).toContain(port.datastore);
      expect(await port.ready()).toEqual({ ok: true, missing: [] });
    });

    it('secuencia: la primera es 1 y solo se acepta última + 1; huecos, 0 y repeticiones se rechazan sin escribir', async () => {
      const h = await setup(); const acc = await h.newAccountId(); const s = scopeFor(h.port);
      expect(await codeOf(h.port.appendLedger(s, deposit(acc, 2)))).toBe('JOURNAL_CONTRACT'); // hueco sobre una cuenta vacía
      expect(await codeOf(h.port.appendLedger(s, deposit(acc, 0)))).toBe('JOURNAL_CONTRACT');
      expect(await h.port.readLast(s, acc)).toBeNull();
      await seed(h.port, s, acc, 3);
      expect(await codeOf(h.port.appendLedger(s, deposit(acc, 5)))).toBe('JOURNAL_CONTRACT'); // hueco
      expect((await h.port.appendLedger(s, deposit(acc, 2))).outcome).toBe('SEQ_CONFLICT'); // ocupada, otra clave
      expect((await h.port.readLast(s, acc))?.seq).toBe(3);
      expect((await h.port.list(s, acc)).items.map((e) => e.seq)).toEqual([1, 2, 3]);
    });

    it('concurrencia: dos movimientos distintos con la misma secuencia → uno NEW y el otro SEQ_CONFLICT; el libro conserva uno', async () => {
      const h = await setup(); const acc = await h.newAccountId(); const s = scopeFor(h.port);
      await seed(h.port, s, acc, 2);
      const [a, b] = await Promise.all([h.port.appendLedger(s, deposit(acc, 3)), h.port.appendLedger(s, deposit(acc, 3))]);
      expect([a.outcome, b.outcome].sort()).toEqual(['NEW', 'SEQ_CONFLICT']);
      expect((await h.port.list(s, acc)).items).toHaveLength(3);
    });

    it('idempotencia: el reintento de un movimiento ya escrito (otra secuencia y otros saldos) es DUPLICATE, no conflicto', async () => {
      const h = await setup(); const acc = await h.newAccountId(); const s = scopeFor(h.port);
      const [e1] = await seed(h.port, s, acc, 1);
      const retry = await h.port.appendLedger(s, { ...deposit(acc, 2, { referenceId: e1!.referenceId }), balanceAfterCents: 7, description: 'otro texto' });
      expect(retry.outcome).toBe('DUPLICATE');
      if (retry.outcome === 'DUPLICATE') expect(retry.entry).toMatchObject({ id: e1!.id, seq: 1 });
      expect((await h.port.list(s, acc)).items).toHaveLength(1);
    });

    it('idempotencia: el reintento tras un tiempo de espera repite la MISMA secuencia ya ocupada por ese movimiento y es DUPLICATE, no SEQ_CONFLICT', async () => {
      const h = await setup(); const acc = await h.newAccountId(); const s = scopeFor(h.port);
      const es = await seed(h.port, s, acc, 3);
      const retry = await h.port.appendLedger(s, deposit(acc, 3, { referenceId: es[2]!.referenceId }));
      expect(retry.outcome).toBe('DUPLICATE');
      if (retry.outcome === 'DUPLICATE') expect(retry.entry.id).toBe(es[2]!.id);
      expect((await h.port.list(s, acc)).items).toHaveLength(3);
    });

    it('idempotencia: la misma clave con otra carga es KEY_CONFLICT y no sobrescribe; relatedReference también forma parte del hash', async () => {
      const h = await setup(); const acc = await h.newAccountId(); const s = scopeFor(h.port);
      const [e1] = await seed(h.port, s, acc, 1);
      expect((await h.port.appendLedger(s, deposit(acc, 2, { referenceId: e1!.referenceId, amountCents: 999 }))).outcome).toBe('KEY_CONFLICT');
      expect((await h.port.appendLedger(s, deposit(acc, 2, { referenceId: e1!.referenceId, relatedReference: 'otra' }))).outcome).toBe('KEY_CONFLICT');
      expect((await h.port.readLast(s, acc))).toMatchObject({ id: e1!.id, amountCents: 100_000 });
    });

    it('hash del puerto: excluye seq, saldos y descripción; incluye cuenta, tipo, importe, referencia y relatedReference', () => {
      const base = deposit('11111111-1111-4111-8111-111111111111', 1, { referenceId: 'k' });
      const h = payloadHashOf(base);
      expect(h).toMatch(/^[0-9a-f]{64}$/);
      expect(payloadHashOf({ ...base, seq: 9, balanceAfterCents: 5, reservedAfterCents: 5, description: 'x' })).toBe(h);
      for (const change of [{ amountCents: 1 }, { referenceId: 'z' }, { relatedReference: 'r' }, { movementType: 'CREDIT_PREMIUM' }, { accountId: '22222222-2222-4222-8222-222222222222' }]) {
        expect(payloadHashOf({ ...base, ...change })).not.toBe(h);
      }
    });

    it('procedencia ORDER_INTENT: reserva y liberación de una intención del MISMO almacén; la liberación usa :release', async () => {
      const h = await setup(); const acc = await h.newAccountId(); const s = scopeFor(h.port);
      await seed(h.port, s, acc, 1);
      const intent = await h.seedIntent(acc);
      expect((await h.port.appendLedger(s, reserve(acc, 2, intent))).outcome).toBe('NEW');
      const rel = await h.port.appendLedger(s, reserve(acc, 3, `${intent}:release`, { movementType: 'RELEASE_COLLATERAL', amountCents: -40_000, reservedAfterCents: 0 }));
      expect(rel.outcome).toBe('NEW');
      // la liberación con la referencia de la reserva, o la reserva con :release, no son coherentes
      expect(await codeOf(h.port.appendLedger(s, reserve(acc, 4, intent, { movementType: 'RELEASE_COLLATERAL', amountCents: -1 })))).toBe('JOURNAL_CONTRACT');
      expect(await codeOf(h.port.appendLedger(s, reserve(acc, 4, `${intent}:release`)))).toBe('JOURNAL_CONTRACT');
    });

    it('procedencia ORDER_INTENT: sin intención en el almacén, de otra cuenta o con referencia inválida → rechazo sin escribir', async () => {
      const h = await setup(); const acc = await h.newAccountId(); const other = await h.newAccountId(); const s = scopeFor(h.port);
      await seed(h.port, s, acc, 1);
      expect(await codeOf(h.port.appendLedger(s, reserve(acc, 2, randomUUID())))).toBe('JOURNAL_CONTRACT'); // no existe
      const foreign = await h.seedIntent(other);
      expect(await codeOf(h.port.appendLedger(s, reserve(acc, 2, foreign)))).toBe('JOURNAL_CONTRACT'); // de otra cuenta
      expect(await codeOf(h.port.appendLedger(s, reserve(acc, 2, 'no-es-uuid')))).toBe('JOURNAL_CONTRACT');
      expect((await h.port.list(s, acc)).items).toHaveLength(1);
    });

    it('procedencia ORDER_INTENT: una intención de OTRO dueño sobre la misma cuenta no sirve de procedencia (rechazo y cero asientos)', async () => {
      const h = await setup(); const acc = await h.newAccountId(); const a = scopeFor(h.port, OWNER_A);
      await seed(h.port, a, acc, 1);
      const foreignOwner = await h.seedIntent(acc, OWNER_B); // la intención existe, en el journal del mismo almacén y de la misma cuenta, pero es de OWNER_B
      expect(await codeOf(h.port.appendLedger(a, reserve(acc, 2, foreignOwner)))).toBe('JOURNAL_CONTRACT');
      expect(await codeOf(h.port.appendLedger(a, reserve(acc, 2, `${foreignOwner}:release`, { movementType: 'RELEASE_COLLATERAL', amountCents: -1 })))).toBe('JOURNAL_CONTRACT');
      expect((await h.port.list(a, acc)).items.map((e) => e.seq)).toEqual([1]); // solo el depósito inicial: ningún asiento nuevo
      expect((await h.port.readLast(a, acc))?.seq).toBe(1);
    });

    it('procedencia MANUAL_DEPOSIT: exige actor e importe positivo y solo DEPOSIT_CASH; el resto se rechaza', async () => {
      const h = await setup(); const acc = await h.newAccountId(); const s = scopeFor(h.port);
      expect(await codeOf(h.port.appendLedger(s, deposit(acc, 1, { actor: null })))).toBe('JOURNAL_CONTRACT');
      expect(await codeOf(h.port.appendLedger(s, deposit(acc, 1, { actor: '' })))).toBe('JOURNAL_CONTRACT');
      expect(await codeOf(h.port.appendLedger(s, deposit(acc, 1, { amountCents: -5 })))).toBe('JOURNAL_CONTRACT');
      expect(await codeOf(h.port.appendLedger(s, deposit(acc, 1, { movementType: 'WITHDRAW_CASH', amountCents: 5 })))).toBe('JOURNAL_CONTRACT');
      expect(await codeOf(h.port.appendLedger(s, deposit(acc, 1, { referenceId: '' })))).toBe('JOURNAL_CONTRACT');
      expect(await h.port.readLast(s, acc)).toBeNull();
    });

    it('procedencias todavia no soportadas: ASSIGNMENT y EXPIRATION se rechazan sin escribir', async () => {
      const h = await setup(); const acc = await h.newAccountId(); const s = scopeFor(h.port);
      for (const referenceType of ['ASSIGNMENT', 'EXPIRATION']) {
        const e = await h.port.appendLedger(s, deposit(acc, 1, { referenceType, movementType: 'CREDIT_PREMIUM' })).catch((x) => x);
        expect(e.code).toBe('JOURNAL_CONTRACT');
        expect(e.message).toMatch(/no soportada por esta fase/);
      }
      expect(await codeOf(h.port.appendLedger(s, deposit(acc, 1, { referenceType: 'INVENTADA' })))).toBe('JOURNAL_CONTRACT');
      expect(await h.port.readLast(s, acc)).toBeNull();
    });

    it('tipos de movimiento: una sola constante (contrato + provisionales); uno ajeno se rechaza y los saldos no pueden ser negativos', async () => {
      expect(PROVISIONAL_MOVEMENT_TYPES).toContain('DEBIT_PREMIUM');
      expect(LEDGER_MOVEMENT_TYPES).toEqual(expect.arrayContaining(['CREDIT_PREMIUM', 'RESERVE_COLLATERAL', 'RELEASE_COLLATERAL', 'DEPOSIT_CASH', 'DEBIT_PREMIUM']));
      const h = await setup(); const acc = await h.newAccountId(); const s = scopeFor(h.port);
      expect(await codeOf(h.port.appendLedger(s, deposit(acc, 1, { movementType: 'MOVIMIENTO_INVENTADO' })))).toBe('JOURNAL_CONTRACT');
      expect(await codeOf(h.port.appendLedger(s, deposit(acc, 1, { balanceAfterCents: -1 })))).toBe('JOURNAL_CONTRACT');
      expect(await codeOf(h.port.appendLedger(s, deposit(acc, 1, { reservedAfterCents: -1 })))).toBe('JOURNAL_CONTRACT');
      expect(await codeOf(h.port.appendLedger(s, deposit(acc, 1, { amountCents: 1.5 })))).toBe('JOURNAL_CONTRACT');
      expect(await codeOf(h.port.appendLedger(s, deposit(acc, 1, { amountCents: 0 })))).toBe('JOURNAL_CONTRACT');
      expect(await codeOf(h.port.appendLedger(s, deposit('no-uuid', 1)))).toBe('JOURNAL_CONTRACT');
    });

    it('dueño: la primera entrada lo fija; otro dueño recibe un conflicto opaco y no ve ni lista nada', async () => {
      const h = await setup(); const acc = await h.newAccountId(); const a = scopeFor(h.port, OWNER_A); const b = scopeFor(h.port, OWNER_B);
      const [e1] = await seed(h.port, a, acc, 1);
      const err = await h.port.appendLedger(b, deposit(acc, 2)).catch((x) => x);
      expect(err.code).toBe('JOURNAL_CONFLICT');
      expect(`${err.message}${JSON.stringify(err)}`).not.toContain(OWNER_A);
      expect(await h.port.readLast(b, acc)).toBeNull();
      expect(await h.port.readByKey(b, acc, { movementType: e1!.movementType, referenceType: e1!.referenceType, referenceId: e1!.referenceId })).toBeNull();
      expect((await h.port.list(b, acc)).items).toEqual([]);
      expect((await h.port.list(a, acc)).items).toHaveLength(1);
    });

    it('alcance: un alcance de otro almacén o sin dueño o sesión se rechaza como contrato', async () => {
      const h = await setup(); const acc = await h.newAccountId();
      const other = h.port.datastore === 'MONGODB' ? 'POSTGRES_SUPABASE' : 'MONGODB';
      expect(await codeOf(h.port.readLast({ ...scopeFor(h.port), datastore: other }, acc))).toBe('JOURNAL_CONTRACT');
      expect(await codeOf(h.port.readLast({ ...scopeFor(h.port), ownerRef: '' }, acc))).toBe('JOURNAL_CONTRACT');
      expect(await codeOf(h.port.appendLedger({ ...scopeFor(h.port), sid: '' }, deposit(acc, 1)))).toBe('JOURNAL_CONTRACT');
    });

    it('lecturas: readLast, readByKey y list con afterSeq y límite; límites inválidos se rechazan', async () => {
      const h = await setup(); const acc = await h.newAccountId(); const s = scopeFor(h.port);
      const es = await seed(h.port, s, acc, 5);
      expect(await h.port.readByKey(s, acc, { movementType: es[2]!.movementType, referenceType: es[2]!.referenceType, referenceId: es[2]!.referenceId })).toMatchObject({ seq: 3 });
      const p1 = await h.port.list(s, acc, { limit: 2 });
      expect(p1.items.map((e) => e.seq)).toEqual([1, 2]); expect(p1.next).toBe('2');
      const p2 = await h.port.list(s, acc, { afterSeq: Number(p1.next), limit: 2 });
      expect(p2.items.map((e) => e.seq)).toEqual([3, 4]); expect(p2.next).toBe('4');
      const p3 = await h.port.list(s, acc, { afterSeq: Number(p2.next), limit: 2 });
      expect(p3.items.map((e) => e.seq)).toEqual([5]); expect(p3.next).toBeUndefined();
      for (const bad of [{ limit: 0 }, { limit: 501 }, { afterSeq: -1 }, { limit: 1.5 }]) expect(await codeOf(h.port.list(s, acc, bad))).toBe('JOURNAL_CONTRACT');
      expect(await h.port.readByKey(s, acc, { movementType: 'DEPOSIT_CASH', referenceType: 'MANUAL_DEPOSIT', referenceId: 'no-existe' })).toBeNull();
    });

    it('replay: en cualquier prefijo la secuencia es contigua y los saldos no son negativos', async () => {
      const h = await setup(); const acc = await h.newAccountId(); const s = scopeFor(h.port);
      await seed(h.port, s, acc, 6);
      const all = (await h.port.list(s, acc)).items;
      for (let n = 1; n <= all.length; n++) {
        const prefix = all.slice(0, n);
        expect(prefix.map((e) => e.seq)).toEqual(Array.from({ length: n }, (_, i) => i + 1));
        expect(prefix.every((e) => e.balanceAfterCents >= 0 && e.reservedAfterCents >= 0)).toBe(true);
      }
    });

    it('reinicio: otra instancia ve lo escrito y continúa la secuencia; el hash persiste', async () => {
      const h = await setup(); const acc = await h.newAccountId(); const s = scopeFor(h.port);
      await seed(h.port, s, acc, 2);
      const after = h.reopen();
      const last = await after.readLast(scopeFor(after), acc);
      expect(last).toMatchObject({ seq: 2 }); expect(last!.payloadHash).toMatch(/^[0-9a-f]{64}$/);
      expect((await after.appendLedger(scopeFor(after), deposit(acc, 3))).outcome).toBe('NEW');
    });

    it('cuentas distintas llevan secuencias independientes', async () => {
      const h = await setup(); const a1 = await h.newAccountId(); const a2 = await h.newAccountId(); const s = scopeFor(h.port);
      await seed(h.port, s, a1, 3);
      expect((await h.port.appendLedger(s, deposit(a2, 1))).outcome).toBe('NEW');
      expect((await h.port.readLast(s, a1))?.seq).toBe(3);
    });
  });
}
