// Router del libro: selección única, modo explícito, disponibilidad fail-closed y saneado (sin Docker).
import { describe, expect, it, vi } from 'vitest';
import { randomUUID } from 'node:crypto';
import { InMemoryLedger, createLedgerRouter } from '../../projects/rest-api/options_api/src/ledger/index.js';
import { JournalError } from '../../projects/rest-api/options_api/src/journal/index.js';
import { OWNER_A, codeOf, deposit } from './helpers.js';

const principal = (datastore: 'MONGODB' | 'POSTGRES_SUPABASE', sid = 'sid-1') => ({ email: OWNER_A, datastore, sid });
const ports = () => ({ MONGODB: new InMemoryLedger({ datastore: 'MONGODB' }), POSTGRES_SUPABASE: new InMemoryLedger({ datastore: 'POSTGRES_SUPABASE' }) });
const iso = (extra: Record<string, unknown> = {}) => ({ mode: 'isolated', allowNonDurable: true, ...extra }) as never;

describe('modo (como el journal, sin variable de entorno propia)', () => {
  it('ausente o legacy → inactivo; valor inválido → error de configuración; nunca entrega puertos', async () => {
    for (const mode of [undefined, 'legacy', 'Isolated', '', 'true']) {
      const r = createLedgerRouter({ mode, ports: ports(), allowNonDurable: true });
      expect(await codeOf(r.portFor(principal('MONGODB')))).toBe('JOURNAL_NOT_READY');
    }
    expect(createLedgerRouter(iso({ ports: ports() })).mode).toBe('isolated');
  });
});

describe('selección única de almacén', () => {
  it('entrega el puerto del almacén del principal con un alcance derivado de él; dos sesiones no se mezclan', async () => {
    const r = createLedgerRouter(iso({ ports: ports() }));
    const m = await r.portFor(principal('MONGODB', 'a')); const p = await r.portFor(principal('POSTGRES_SUPABASE', 'b'));
    expect(m.port.datastore).toBe('MONGODB'); expect(p.port.datastore).toBe('POSTGRES_SUPABASE');
    expect(m.scope).toEqual({ datastore: 'MONGODB', ownerRef: OWNER_A, sid: 'a' });
    const acc = randomUUID();
    await m.port.appendLedger(m.scope, deposit(acc, 1));
    expect(await p.port.readLast(p.scope, acc)).toBeNull();
  });
  it('un encabezado distinto, un principal inválido, un puerto ausente o de otro almacén y la memoria sin permiso se rechazan sin tocar nada', async () => {
    const p = ports(); const ready = vi.spyOn(p.MONGODB, 'ready');
    const r = createLedgerRouter(iso({ ports: p }));
    expect(await codeOf(r.portFor(principal('MONGODB'), { requestedDatastore: 'POSTGRES_SUPABASE' }))).toBe('JOURNAL_CONTRACT');
    for (const bad of [{ email: '', datastore: 'MONGODB', sid: 's' }, { email: 'a@b.test', datastore: 'X', sid: 's' }, { email: 'a@b.test', datastore: 'MONGODB', sid: '' }]) {
      expect(await codeOf(r.portFor(bad as never))).toBe('JOURNAL_CONTRACT');
    }
    expect(ready).not.toHaveBeenCalled();
    expect(await codeOf(createLedgerRouter(iso({ ports: { POSTGRES_SUPABASE: p.POSTGRES_SUPABASE } })).portFor(principal('MONGODB')))).toBe('JOURNAL_NOT_READY');
    expect(await codeOf(createLedgerRouter(iso({ ports: { MONGODB: new InMemoryLedger({ datastore: 'POSTGRES_SUPABASE' }) } })).portFor(principal('MONGODB')))).toBe('JOURNAL_NOT_READY');
    expect(await codeOf(createLedgerRouter({ mode: 'isolated', ports: ports() }).portFor(principal('MONGODB')))).toBe('JOURNAL_NOT_READY');
  });
});

describe('disponibilidad fail-closed', () => {
  it('almacén no listo → JOURNAL_NOT_READY sin usar el otro; el positivo se memoriza 30 s y el negativo nunca', async () => {
    let now = 1000; const p = ports(); const ready = vi.spyOn(p.MONGODB, 'ready'); const other = vi.spyOn(p.POSTGRES_SUPABASE, 'ready');
    const r = createLedgerRouter(iso({ ports: p, now: () => now }));
    await r.portFor(principal('MONGODB')); await r.portFor(principal('MONGODB'));
    expect(ready).toHaveBeenCalledTimes(1);
    now += 30_001; ready.mockResolvedValue({ ok: false, missing: ['cashLedger'], reason: 'SCHEMA' });
    const err = (await r.portFor(principal('MONGODB')).catch((e) => e)) as JournalError;
    expect(err.code).toBe('JOURNAL_NOT_READY'); expect(err.message).not.toContain('cashLedger');
    expect(await codeOf(r.portFor(principal('MONGODB')))).toBe('JOURNAL_NOT_READY');
    expect(ready).toHaveBeenCalledTimes(3); expect(other).not.toHaveBeenCalled();
  });
  it('ready() que lanza un error ajeno → no disponible, sin su texto; un fallo del almacén invalida la memoria positiva', async () => {
    const p = ports(); const ready = vi.spyOn(p.MONGODB, 'ready');
    const r = createLedgerRouter(iso({ ports: p }));
    ready.mockRejectedValueOnce(new Error('boom host=10.0.0.1'));
    const e = (await r.portFor(principal('MONGODB')).catch((x) => x)) as JournalError;
    expect(e.code).toBe('JOURNAL_UNAVAILABLE'); expect(e.message).not.toContain('10.0.0.1');
    const { port, scope } = await r.portFor(principal('MONGODB'));
    vi.spyOn(p.MONGODB, 'readLast').mockRejectedValue(new TypeError('mongodb://u:secreto@10.1.2.3'));
    const e2 = (await port.readLast(scope, randomUUID()).catch((x) => x)) as JournalError;
    expect(e2).toBeInstanceOf(JournalError); expect(e2.code).toBe('JOURNAL_UNAVAILABLE'); expect(`${e2.message}${e2.stack}`).not.toMatch(/10[.]1[.]2[.]3|secreto/);
    ready.mockClear(); await r.portFor(principal('MONGODB'));
    expect(ready).toHaveBeenCalledTimes(1); // la memoria positiva se invalidó
  });
  it('un ready() del puerto entregado que lanza o no está listo invalida la memoria y no propaga texto ajeno', async () => {
    const p = ports(); const ready = vi.spyOn(p.MONGODB, 'ready');
    const r = createLedgerRouter(iso({ ports: p }));
    const { port } = await r.portFor(principal('MONGODB'));
    ready.mockRejectedValueOnce(new TypeError('mongodb://u:secreto@10.1.2.3'));
    expect(await port.ready()).toEqual({ ok: false, missing: [], reason: 'UNAVAILABLE' });
    ready.mockClear(); await r.portFor(principal('MONGODB'));
    expect(ready).toHaveBeenCalledTimes(1);
  });
  it('los conflictos de contrato no invalidan la memoria; los resultados esperados no son errores', async () => {
    const p = ports(); const ready = vi.spyOn(p.MONGODB, 'ready');
    const r = createLedgerRouter(iso({ ports: p }));
    const { port, scope } = await r.portFor(principal('MONGODB'));
    const acc = randomUUID();
    await port.appendLedger(scope, deposit(acc, 1));
    expect((await port.appendLedger(scope, deposit(acc, 1))).outcome).toBe('SEQ_CONFLICT');
    expect(await codeOf(port.appendLedger({ ...scope, ownerRef: 'otro@ficticio.test' }, deposit(acc, 2)))).toBe('JOURNAL_CONFLICT');
    await r.portFor(principal('MONGODB'));
    expect(ready).toHaveBeenCalledTimes(1);
  });
});
