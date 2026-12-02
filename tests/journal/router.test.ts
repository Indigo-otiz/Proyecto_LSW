// Grupo D: selección única de almacén, modo explícito y puerta de disponibilidad fail-closed (OJP-01/02/03/14).
import { describe, expect, it, vi } from 'vitest';
import { randomUUID } from 'node:crypto';
import { InMemoryOrderJournal, JournalError, createOrderJournalRouter } from '../../projects/rest-api/options_api/src/journal/index.js';
import { codeOf, makeIntent, scopeFor } from './helpers.js';

const principal = (datastore: 'MONGODB' | 'POSTGRES_SUPABASE', sid = 'sid-0001') => ({ email: 'duena-a@ficticio.test', datastore, sid });
const ports = () => ({ MONGODB: new InMemoryOrderJournal({ datastore: 'MONGODB' }), POSTGRES_SUPABASE: new InMemoryOrderJournal({ datastore: 'POSTGRES_SUPABASE' }) });
const iso = (extra: Record<string, unknown> = {}) => ({ mode: 'isolated', allowNonDurable: true, ...extra }) as never;

describe('modo del journal (OJP-14)', () => {
  it('ausente o «legacy» es inactivo y no entrega puertos', async () => {
    for (const mode of [undefined, 'legacy']) {
      const r = createOrderJournalRouter({ mode, ports: ports(), allowNonDurable: true });
      expect(r.mode).toBe('inactive');
      expect(await codeOf(r.portFor(principal('MONGODB')))).toBe('JOURNAL_NOT_READY');
    }
  });
  it('un valor inválido es error de configuración y no se interpreta como inactivo', async () => {
    for (const mode of ['Isolated', 'isolated ', 'true', '1', '']) {
      const r = createOrderJournalRouter({ mode, ports: ports(), allowNonDurable: true });
      expect(r.mode).toBe('invalid');
      expect(await codeOf(r.portFor(principal('MONGODB')))).toBe('JOURNAL_NOT_READY');
    }
  });
  it('«isolated» activa el modo', () => {
    expect(createOrderJournalRouter(iso({ ports: ports() })).mode).toBe('isolated');
  });
});

describe('selección única de almacén (OJP-01/02)', () => {
  it('entrega exactamente el puerto del almacén del principal, con el alcance derivado del principal', async () => {
    const r = createOrderJournalRouter(iso({ ports: ports() }));
    const m = await r.portFor(principal('MONGODB'));
    const s = await r.portFor(principal('POSTGRES_SUPABASE', 'sid-0002'));
    expect(m.port.datastore).toBe('MONGODB');
    expect(s.port.datastore).toBe('POSTGRES_SUPABASE');
    expect(m.scope).toEqual({ datastore: 'MONGODB', ownerRef: 'duena-a@ficticio.test', sid: 'sid-0001' });
  });
  it('dos sesiones del mismo usuario en almacenes distintos operan solo en el suyo', async () => {
    const r = createOrderJournalRouter(iso({ ports: ports() }));
    const m = await r.portFor(principal('MONGODB', 'sid-a'));
    const s = await r.portFor(principal('POSTGRES_SUPABASE', 'sid-b'));
    const acc = randomUUID();
    await m.port.append(m.scope, makeIntent(acc));
    expect((await s.port.listByAccount(s.scope, acc)).items).toEqual([]);
    expect((await m.port.listByAccount(m.scope, acc)).items).toHaveLength(1);
  });
  it('un encabezado distinto del almacén de la sesión se rechaza sin tocar ningún almacén', async () => {
    const p = ports();
    const append = vi.spyOn(p.POSTGRES_SUPABASE, 'append');
    const ready = vi.spyOn(p.MONGODB, 'ready');
    const r = createOrderJournalRouter(iso({ ports: p }));
    expect(await codeOf(r.portFor(principal('MONGODB'), { requestedDatastore: 'POSTGRES_SUPABASE' }))).toBe('JOURNAL_CONTRACT');
    expect(append).not.toHaveBeenCalled();
    expect(ready).not.toHaveBeenCalled();
  });
  it('un principal sin almacén válido o sin sid se rechaza sin elegir uno por omisión', async () => {
    const r = createOrderJournalRouter(iso({ ports: ports() }));
    const bads = [
      { email: 'a@b.test', datastore: undefined, sid: 'x' },
      { email: 'a@b.test', datastore: 'OTRO', sid: 'x' },
      { email: 'a@b.test', datastore: 'MONGODB', sid: '' },
      { email: '', datastore: 'MONGODB', sid: 'x' },
    ];
    for (const bad of bads) expect(await codeOf(r.portFor(bad as never))).toBe('JOURNAL_CONTRACT');
  });
  it('el puerto de otro almacén registrado bajo la clave equivocada se rechaza', async () => {
    const wrong = { MONGODB: new InMemoryOrderJournal({ datastore: 'POSTGRES_SUPABASE' }) };
    const r = createOrderJournalRouter(iso({ ports: wrong }));
    expect(await codeOf(r.portFor(principal('MONGODB')))).toBe('JOURNAL_NOT_READY');
  });
  it('sin puerto para el almacén no hay respaldo en el otro ni en memoria', async () => {
    const r = createOrderJournalRouter(iso({ ports: { POSTGRES_SUPABASE: new InMemoryOrderJournal({ datastore: 'POSTGRES_SUPABASE' }) } }));
    expect(await codeOf(r.portFor(principal('MONGODB')))).toBe('JOURNAL_NOT_READY');
  });
  it('OJP-09: el puerto de memoria no se acepta salvo en pruebas explícitas', async () => {
    const r = createOrderJournalRouter({ mode: 'isolated', ports: ports() });
    expect(await codeOf(r.portFor(principal('MONGODB')))).toBe('JOURNAL_NOT_READY');
  });
});

describe('puerta de disponibilidad fail-closed (OJP-14)', () => {
  it('modo activo con el almacén sin el diario: JOURNAL_NOT_READY, sin crear nada y sin usar el otro', async () => {
    const p = ports();
    vi.spyOn(p.MONGODB, 'ready').mockResolvedValue({ ok: false, missing: ['f2a_order_intents.revision'], reason: 'SCHEMA' });
    const other = vi.spyOn(p.POSTGRES_SUPABASE, 'ready');
    const r = createOrderJournalRouter(iso({ ports: p }));
    const err = (await r.portFor(principal('MONGODB')).catch((e) => e)) as JournalError;
    expect(err.code).toBe('JOURNAL_NOT_READY');
    expect(err.message).not.toContain('f2a_order_intents.revision');
    expect(other).not.toHaveBeenCalled();
  });
  it('el resultado positivo se memoriza 30 s y el negativo nunca', async () => {
    let now = 1_000;
    const p = ports();
    const ready = vi.spyOn(p.MONGODB, 'ready');
    const r = createOrderJournalRouter(iso({ ports: p, now: () => now }));
    await r.portFor(principal('MONGODB'));
    await r.portFor(principal('MONGODB'));
    expect(ready).toHaveBeenCalledTimes(1);
    now += 30_001;
    await r.portFor(principal('MONGODB'));
    expect(ready).toHaveBeenCalledTimes(2);
    ready.mockResolvedValue({ ok: false, missing: ['x'], reason: 'SCHEMA' });
    now += 30_001;
    expect(await codeOf(r.portFor(principal('MONGODB')))).toBe('JOURNAL_NOT_READY');
    expect(await codeOf(r.portFor(principal('MONGODB')))).toBe('JOURNAL_NOT_READY');
    expect(ready).toHaveBeenCalledTimes(4);
  });
  it('un error de almacén invalida la memoria del resultado positivo', async () => {
    const p = ports();
    const ready = vi.spyOn(p.MONGODB, 'ready');
    const r = createOrderJournalRouter(iso({ ports: p }));
    const { port, scope } = await r.portFor(principal('MONGODB'));
    vi.spyOn(p.MONGODB, 'getById').mockRejectedValue(new JournalError('JOURNAL_UNAVAILABLE'));
    expect(await codeOf(port.getById(scope, randomUUID()))).toBe('JOURNAL_UNAVAILABLE');
    await r.portFor(principal('MONGODB'));
    expect(ready).toHaveBeenCalledTimes(2);
  });
  it('un fallo de ready() por indisponibilidad no cambia el modo ni afecta al otro almacén', async () => {
    const p = ports();
    vi.spyOn(p.MONGODB, 'ready').mockResolvedValue({ ok: false, missing: [], reason: 'UNAVAILABLE' });
    const r = createOrderJournalRouter(iso({ ports: p }));
    expect(await codeOf(r.portFor(principal('MONGODB')))).toBe('JOURNAL_UNAVAILABLE');
    expect(r.mode).toBe('isolated');
    expect(await codeOf(r.portFor(principal('POSTGRES_SUPABASE')))).toBeNull();
  });
  it('si ready() lanza, falla cerrado, sin filtrar el detalle y sin memorizar', async () => {
    const p = ports();
    vi.spyOn(p.MONGODB, 'ready').mockRejectedValue(new Error('boom host=10.0.0.1'));
    const r = createOrderJournalRouter(iso({ ports: p }));
    const err = (await r.portFor(principal('MONGODB')).catch((e) => e)) as JournalError;
    expect(err.code).toBe('JOURNAL_UNAVAILABLE');
    expect(err.message).not.toContain('10.0.0.1');
  });
});

describe('alcance del puerto entregado (OJP-02/03)', () => {
  it('rechaza un alcance que no sea el de su almacén', async () => {
    const r = createOrderJournalRouter(iso({ ports: ports() }));
    const { port } = await r.portFor(principal('MONGODB'));
    expect(await codeOf(port.listUnresolved(scopeFor({ datastore: 'POSTGRES_SUPABASE' })))).toBe('JOURNAL_CONTRACT');
  });
});

describe('S-3: ready() del puerto entregado por el router', () => {
  it('un ready() que lanza un error ajeno se reduce a no disponible, sin texto original, e invalida la memoria positiva', async () => {
    const p = ports(); const ready = vi.spyOn(p.MONGODB, 'ready');
    const r = createOrderJournalRouter(iso({ ports: p }));
    const { port } = await r.portFor(principal('MONGODB'));
    ready.mockRejectedValueOnce(new TypeError('mongodb://u:secreto@10.1.2.3'));
    expect(await port.ready()).toEqual({ ok: false, missing: [], reason: 'UNAVAILABLE' });
    await r.portFor(principal('MONGODB')); // la memoria positiva se invalidó: vuelve a consultar
    expect(ready).toHaveBeenCalledTimes(3);
  });
  it('un ready() no listo invalida la memoria positiva', async () => {
    const p = ports(); const ready = vi.spyOn(p.MONGODB, 'ready');
    const r = createOrderJournalRouter(iso({ ports: p }));
    const { port } = await r.portFor(principal('MONGODB'));
    ready.mockResolvedValueOnce({ ok: false, missing: ['x'], reason: 'SCHEMA' });
    expect((await port.ready()).ok).toBe(false);
    await r.portFor(principal('MONGODB'));
    expect(ready).toHaveBeenCalledTimes(3);
  });
});
