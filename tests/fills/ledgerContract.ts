import { describe, expect, it } from 'vitest';
import { randomUUID } from 'node:crypto';
import type { LedgerPort } from '../../projects/rest-api/options_api/src/ledger/index.js';
import type { FillHarness } from './contractBattery.js';
import { observation } from './contractBattery.js';
import { codeOf, OWNER_B, scopeFor } from '../journal/helpers.js';
import { deposit } from '../ledger/helpers.js';
export interface FillLedgerHarness extends FillHarness { ledger: LedgerPort }
export function runFillLedgerContract(name: string, setup: () => Promise<FillLedgerHarness>) {
  describe(`BROKER_FILL y readByRelated ${name}`, () => {
    it('fill debe existir en el mismo almacen, pertenecer al titular y a la cuenta antes de anexar', async () => {
      const h=await setup();const a=await h.account();const b=await h.account();const s=scopeFor(h.port);
      const movement={...deposit(a,1),referenceType:'BROKER_FILL',referenceId:randomUUID(),movementType:'CREDIT_PREMIUM',actor:null,amountCents:45000,balanceAfterCents:45000};
      expect(await codeOf(h.ledger.appendLedger(s,movement))).toBe('JOURNAL_CONTRACT');
      const id=await h.intent(a);const f=await h.port.recordFill(s,observation(a,id),null);if(f.outcome!=='NEW')throw Error('NEW');
      const entry={...movement,referenceId:f.fill.fillId};
      expect((await h.ledger.appendLedger(s,entry)).outcome).toBe('NEW');
      expect((await h.ledger.appendLedger(s,{...entry,seq:2})).outcome).toBe('DUPLICATE');
      expect(await codeOf(h.ledger.appendLedger(s,{...entry,accountId:b}))).toBe('JOURNAL_CONTRACT');
      expect(await codeOf(h.ledger.appendLedger(scopeFor(h.port,OWNER_B),entry))).toBe('JOURNAL_CONTRACT');
      expect((await h.ledger.list(s,a)).items).toHaveLength(1);
      // El puerto no aplica ni marca como aplicado el fill al anexar un movimiento.
      expect((await h.port.listUnapplied(s,a)).items).toHaveLength(1);
    });
    it('B3 lectura acotada por cuenta, dueño, referencia y secuencia; sin busqueda cruzada', async () => {
      const h=await setup();const a=await h.account();const s=scopeFor(h.port);const ref=randomUUID();
      for(let n=1;n<=3;n++)await h.ledger.appendLedger(s,deposit(a,n,{relatedReference:n===2?'otra':ref}));
      const p=await h.ledger.readByRelated(s,a,ref,{limit:1});
      expect(p.items.map(e=>e.seq)).toEqual([1]);expect(p.next).toBe('1');
      expect((await h.ledger.readByRelated(s,a,ref,{afterSeq:1})).items.map(e=>e.seq)).toEqual([3]);
      expect((await h.ledger.readByRelated(scopeFor(h.port,OWNER_B),a,ref)).items).toEqual([]);
      expect(await codeOf(h.ledger.readByRelated(s,a,ref,{limit:501}))).toBe('JOURNAL_CONTRACT');
    });
  });
}
