// P0 «primer acceso sin cuenta demo ni saldo inventado» (bases NUEVAS): escenarios compartidos por la capa con dobles
// (siempre se ejecuta) y por la capa con PostgreSQL/PostgREST y MongoDB LOCALES y DESECHABLES (SKIP sin el arnés).
// Las aserciones son sobre el ESTADO de cada almacén, no sobre simulados del frontend.
import { describe, expect, it, vi } from 'vitest';
import type { DualDatabaseManager } from '../../projects/rest-api/options_api/src/persistence/dualDatabaseManager.js';

export interface Harness {
  /** Instancia real de DualDatabaseManager apuntando a los almacenes de la capa. */
  ddm: () => DualDatabaseManager;
  /** Correo único por prueba (cada prueba parte de almacenes sin esa identidad). */
  newEmail: () => string;
  /** Filas/ documentos CRUDOS de cuentas de broker del correo en cada almacén. */
  pgAccounts: (email: string) => Promise<Array<{ broker: string; account_number: string }>>;
  mongoAccounts: (email: string) => Promise<Array<{ accountNumber: string; provenance?: string }>>;
  pgHasUser: (email: string) => Promise<boolean>;
  mongoHasUser: (email: string) => Promise<boolean>;
  /** Peticiones HTTP salientes desde el último `resetLog()` (método + URL). */
  httpLog: () => string[];
  resetLog: () => void;
  /** Inserta CRUDO una cuenta ya existente (dato histórico/ambiguo), con o sin credenciales guardadas, saltando addBrokerAccount. */
  /** Registra una credencial REAL (fuente de credenciales del almacén) para una cuenta existente, sin tocar ningún indicador de la cuenta. */
  addCredentialRecord: (email: string, store: 'POSTGRES_SUPABASE' | 'MONGODB', accountNumber: string) => Promise<void>;
  insertRaw: (email: string, store: 'POSTGRES_SUPABASE' | 'MONGODB', accountNumber: string, withCredentials: boolean) => Promise<void>;
}

const PG = 'POSTGRES_SUPABASE' as const;
const MONGO = 'MONGODB' as const;
const PW = 'clave-sintetica-001';
const DEMO = 'EDUCATIONAL_SIMULATION/DEMO';

export function escenarios(h: Harness): void {
  const register = async (email: string) => { const r = await h.ddm().registerBilateral(email, PW, 'Estudiante'); expect([r.pgSuccess, r.mongoSuccess]).toEqual([true, true]); };
  /** Número de cuenta real sintético, único por correo (el par broker+número es único en el almacén). */
  const realNo = (email: string): string => `PA-${email.split('@')[0]}`;
  const link = (email: string, datastore: typeof PG | typeof MONGO, accountNumber = realNo(email)) =>
    h.ddm().addBrokerAccount({ email, datastore, broker: 'ALPACA', accountNumber, alias: 'Mi Alpaca Paper', environment: 'PAPER', totalCashUSD: 1234.5 } as never);

  describe('registro bilateral: solo identidad', () => {
    it('crea la identidad en AMBOS almacenes y 0 cuentas de broker, sin saldos ni conexiones ficticias', async () => {
      const email = h.newEmail(); h.resetLog();
      await register(email);
      expect(await h.pgHasUser(email)).toBe(true);
      expect(await h.mongoHasUser(email)).toBe(true);
      expect(await h.pgAccounts(email)).toEqual([]);
      expect(await h.mongoAccounts(email)).toEqual([]);
      expect(h.httpLog().filter((l) => /POST .*f2a_broker_accounts/.test(l))).toEqual([]); // ni siquiera se intenta insertar una
    });
  });

  describe('inicio de sesión con inventario vacío', () => {
    it.each([PG, MONGO] as const)('%s: devuelve exactamente accounts: [] y no autodetecta ni da de alta ningún broker', async (store) => {
      const email = h.newEmail(); await register(email); h.resetLog();
      const r = await h.ddm().loginUser(email, PW, store, 'ALPACA_PAPER');
      expect(r.success).toBe(true);
      expect(r.user?.accounts).toEqual([]);
      expect(h.httpLog().filter((l) => /alpaca/i.test(l))).toEqual([]);                  // sin consulta a Alpaca con la configuración general
      expect(h.httpLog().filter((l) => /^(POST|PATCH|PUT|DELETE) .*f2a_broker_accounts/.test(l))).toEqual([]);
      expect(await h.pgAccounts(email)).toEqual([]);
      expect(await h.mongoAccounts(email)).toEqual([]);
    });

    it('MongoDB vacío aunque PostgreSQL tenga una cuenta vinculada: no se reutiliza la del otro almacén', async () => {
      const email = h.newEmail(); await register(email);
      expect((await link(email, PG)).success).toBe(true);
      const mongo = await h.ddm().loginUser(email, PW, MONGO, 'ALPACA_PAPER');
      expect(mongo.user?.accounts).toEqual([]);
      expect(await h.mongoAccounts(email)).toEqual([]);
      const pgLogin = await h.ddm().loginUser(email, PW, PG, 'ALPACA_PAPER');
      expect(pgLogin.user?.accounts.map((a) => a.accountNumber)).toEqual([realNo(email)]);
    });
  });

  describe('carga voluntaria de demos (opt-in)', () => {
    it.each([[PG, MONGO], [MONGO, PG]] as const)('solo en %s: 3 demos rotuladas, idempotente y sin cuentas espejo en %s', async (target, other) => {
      const email = h.newEmail(); await register(email);
      const first = await h.ddm().seedDemoBrokerAccounts({ email, datastore: target });
      expect(first.success).toBe(true);
      expect(first.accounts).toHaveLength(3);
      expect(first.accounts.every((a) => a.provenance === DEMO && a.cashSource === 'DEFAULT')).toBe(true);
      const again = await h.ddm().seedDemoBrokerAccounts({ email, datastore: target });
      expect(again.accounts).toHaveLength(3);                                           // idempotente
      const rawTarget = target === PG ? await h.pgAccounts(email) : await h.mongoAccounts(email);
      const rawOther = other === PG ? await h.pgAccounts(email) : await h.mongoAccounts(email);
      expect(rawTarget).toHaveLength(3);
      expect(rawOther).toEqual([]);                                                       // sin espejo
      expect((await h.ddm().loginUser(email, PW, other, 'ALPACA_PAPER')).user?.accounts).toEqual([]);
      const login = await h.ddm().loginUser(email, PW, target, 'ALPACA_PAPER');
      expect(login.user?.accounts).toHaveLength(3);
      expect(login.user?.accounts.every((a) => a.provenance === DEMO)).toBe(true);
    });

    it('los números de cuenta demo no colisionan entre usuarios con el mismo prefijo de correo', async () => {
      const a = `ana-${h.newEmail()}`; const b = a.replace('@', '2@');
      await register(a); await register(b);
      for (const store of [PG, MONGO] as const) {
        expect((await h.ddm().seedDemoBrokerAccounts({ email: a, datastore: store })).accounts).toHaveLength(3);
        expect((await h.ddm().seedDemoBrokerAccounts({ email: b, datastore: store })).accounts).toHaveLength(3);
      }
    });

    it.each([PG, MONGO] as const)('%s: cargar demo DESPUÉS de vincular una cuenta conserva la cuenta real sin rótulo demo', async (store) => {
      const email = h.newEmail(); await register(email);
      const linked = await link(email, store); expect(linked, JSON.stringify(linked)).toMatchObject({ success: true });
      const res = await h.ddm().seedDemoBrokerAccounts({ email, datastore: store });
      expect(res.success).toBe(true);
      expect(res.accounts).toHaveLength(4);
      const real = res.accounts.filter((a) => a.accountNumber === realNo(email));
      expect(real).toHaveLength(1);
      expect(real[0]?.provenance).toBeUndefined();
      expect(real[0]?.totalCashUSD).toBe(1234.5);
      expect(res.accounts.filter((a) => a.provenance === DEMO)).toHaveLength(3);
      const raw = store === PG ? await h.pgAccounts(email) : await h.mongoAccounts(email);
      expect(raw.map((x) => ('account_number' in x ? x.account_number : x.accountNumber))).toContain(realNo(email));
    });

    it('la demo de Alpaca no se presenta con un número de cuenta real fabricado', async () => {
      const email = h.newEmail(); await register(email);
      const res = await h.ddm().seedDemoBrokerAccounts({ email, datastore: MONGO });
      const alp = res.accounts.find((a) => a.broker === 'ALPACA_PAPER')!;
      const byId = await h.ddm().getBrokerAccountById(alp.accountNumber);
      expect(byId?.accountNumber).toBe(alp.accountNumber);
      expect(JSON.stringify(res.accounts)).not.toContain('PA3K4YPRARNW');
    });
  });

  describe('W-1: el prefijo ACC- está reservado y la limpieza falla cerrada', () => {
    const numbers = async (email: string, store: typeof PG | typeof MONGO): Promise<string[]> =>
      (store === PG ? (await h.pgAccounts(email)).map((x) => x.account_number) : (await h.mongoAccounts(email)).map((x) => x.accountNumber)).sort();

    it.each([PG, MONGO] as const)('%s: vincular un número ACC-… (cualquier caso/espacios) se rechaza sin escribir nada', async (store) => {
      const email = h.newEmail(); await register(email); h.resetLog();
      for (const no of ['ACC-REAL1-X', 'acc-real1-x', '  Acc-ALP-X']) {
        const r = await link(email, store, no);
        expect(r.success).toBe(false);
        expect(r.message).toMatch(/reservado/);
      }
      expect(await numbers(email, store)).toEqual([]);
      expect(h.httpLog().filter((l) => /^(POST|PATCH|PUT|DELETE) .*f2a_broker_(accounts|credentials)/.test(l))).toEqual([]);
    });

    it.each([PG, MONGO] as const)('%s: una cuenta histórica ACC-REAL1-… no se rotula demo y la limpieza la conserva junto a la vinculada y sin tocar la caja', async (store) => {
      const email = h.newEmail(); await register(email);
      await link(email, store);                                                // vinculada real (PA-…)
      await h.insertRaw(email, store, 'ACC-REAL1-XYZ', false);                  // ambigua: prefijo reservado, forma no demo
      await h.insertRaw(email, store, 'ACC-ALP-CRED-ABC123', true);             // forma demo pero con credenciales guardadas
      await h.ddm().seedDemoBrokerAccounts({ email, datastore: store });        // 3 demos
      const before = (await h.ddm().loginUser(email, PW, store, 'ALPACA_PAPER')).user!.accounts;
      expect(before).toHaveLength(6);
      expect(before.find((a) => a.accountNumber === 'ACC-REAL1-XYZ')?.provenance).toBeUndefined();
      expect(before.filter((a) => a.provenance === DEMO)).toHaveLength(4);      // 3 demos + la de forma demo (indistinguible por número)

      const clear = await h.ddm().clearDefaultBrokerAccounts({ email, datastore: store });
      expect(clear.success).toBe(true);
      expect(clear.message).toMatch(/conservaron 2/);
      const left = await numbers(email, store);
      expect(left).toContain(realNo(email));
      expect(left).toContain('ACC-REAL1-XYZ');
      expect(left).toContain('ACC-ALP-CRED-ABC123');
      expect(left).toHaveLength(3);                                             // las 3 demos desaparecen; nada más
      const after = (await h.ddm().loginUser(email, PW, store, 'ALPACA_PAPER')).user!.accounts;
      expect(after.find((a) => a.accountNumber === realNo(email))?.totalCashUSD).toBe(1234.5); // caja de la vinculada intacta
      const again = await h.ddm().clearDefaultBrokerAccounts({ email, datastore: store });   // idempotente
      expect(again.success).toBe(true);
      expect(await numbers(email, store)).toEqual(left);
    });

    it('la limpieza de un almacén no toca el otro', async () => {
      const email = h.newEmail(); await register(email);
      for (const s of [PG, MONGO] as const) await h.ddm().seedDemoBrokerAccounts({ email, datastore: s });
      await h.ddm().clearDefaultBrokerAccounts({ email, datastore: PG });
      expect(await h.pgAccounts(email)).toEqual([]);
      expect(await h.mongoAccounts(email)).toHaveLength(3);
    });

    it('PostgreSQL: fallo al leer las credenciales ⇒ no borra nada (falla cerrado)', async () => {
      const email = h.newEmail(); await register(email);
      await h.ddm().seedDemoBrokerAccounts({ email, datastore: PG });
      const real = globalThis.fetch;
      vi.stubGlobal('fetch', async (u: string | URL, init?: RequestInit) => /f2a_broker_credentials/.test(String(u)) ? new Response('{}', { status: 503 }) : real(u as never, init));
      const r = await h.ddm().clearDefaultBrokerAccounts({ email, datastore: PG });
      vi.stubGlobal('fetch', real);
      expect(r.success).toBe(false);
      expect(await h.pgAccounts(email)).toHaveLength(3);
    });

    it.each([PG, MONGO] as const)('%s: solo se borran los números que la siembra genera para ESTE correo; históricas ACC-IBKR-01 / ACC-ALP-<sufijo> se conservan', async (store) => {
      const email = h.newEmail(); await register(email);
      await h.ddm().seedDemoBrokerAccounts({ email, datastore: store });
      await h.insertRaw(email, store, 'ACC-IBKR-01', false);                    // forma demo, sin credenciales, no sembrada por esta carga
      await h.insertRaw(email, store, `ACC-ALP-${email.split('@')[0]!.toUpperCase().replace(/[^A-Z0-9]/g, '').slice(0, 8)}`, false); // histórica sin etiqueta
      const clear = await h.ddm().clearDefaultBrokerAccounts({ email, datastore: store });
      expect(clear.success).toBe(true);
      expect(clear.removed).toHaveLength(3);
      expect(clear.message).toMatch(/conservaron 2/);
      const left = await numbers(email, store);
      expect(left).toContain('ACC-IBKR-01');
      expect(left).toHaveLength(2);
    });

    it.each([PG, MONGO] as const)('%s: una demo sembrada con credencial REAL registrada (sin indicador en la cuenta) no se borra (R-1)', async (store) => {
      const email = h.newEmail(); await register(email);
      const seeded = await h.ddm().seedDemoBrokerAccounts({ email, datastore: store });
      const guarded = seeded.accounts.find((a) => a.broker === 'ALPACA_PAPER')!;
      await h.addCredentialRecord(email, store, guarded.accountNumber);
      const clear = await h.ddm().clearDefaultBrokerAccounts({ email, datastore: store });
      expect(clear.success).toBe(true);
      expect(clear.removed).toHaveLength(2);
      expect(await numbers(email, store)).toEqual([guarded.accountNumber]);
    });

    it.each([PG, MONGO] as const)('%s: limpiar sin identidad ⇒ success:false; almacén inválido ⇒ success:false sin tocar ningún almacén (R-2)', async (store) => {
      const email = h.newEmail(); await register(email);
      await h.ddm().seedDemoBrokerAccounts({ email, datastore: PG }); await h.ddm().seedDemoBrokerAccounts({ email, datastore: MONGO });
      h.resetLog();
      const bad = await h.ddm().clearDefaultBrokerAccounts({ email, datastore: 'REDIS' as never });
      expect(bad.success).toBe(false);
      expect(h.httpLog()).toEqual([]);
      expect(await h.pgAccounts(email)).toHaveLength(3);
      expect(await h.mongoAccounts(email)).toHaveLength(3);
      expect((await h.ddm().clearDefaultBrokerAccounts({ email: h.newEmail(), datastore: store })).success).toBe(false);
    });

    it('almacén inválido en el manager: ninguna operación de cuentas toca PostgreSQL ni MongoDB (estado intacto, 0 peticiones)', async () => {
      const email = h.newEmail(); await register(email);
      for (const s of [PG, MONGO] as const) { await link(email, s); await h.ddm().seedDemoBrokerAccounts({ email, datastore: s }); }
      const pgBefore = await h.pgAccounts(email); const mongoBefore = await h.mongoAccounts(email);
      expect([pgBefore.length, mongoBefore.length]).toEqual([4, 4]);
      h.resetLog();
      const bad = 'REDIS' as never;
      const id = (await h.ddm().getUserBrokerAccounts(email, PG))[0]!.id;
      h.resetLog();
      expect(await h.ddm().getUserBrokerAccounts(email, bad)).toEqual([]);
      expect((await h.ddm().addBrokerAccount({ email, datastore: bad, broker: 'ALPACA', accountNumber: `PA-INV-${email.split('@')[0]}`, alias: 'x' } as never)).success).toBe(false);
      expect((await h.ddm().deleteBrokerAccount({ email, accountId: id, datastore: bad })).success).toBe(false);
      expect((await h.ddm().clearDefaultBrokerAccounts({ email, datastore: bad })).success).toBe(false);
      expect((await h.ddm().seedDemoBrokerAccounts({ email, datastore: bad })).success).toBe(false);
      expect(h.httpLog()).toEqual([]);
      expect(await h.pgAccounts(email)).toEqual(pgBefore);
      expect(await h.mongoAccounts(email)).toEqual(mongoBefore);
    });

    it('almacén inválido en login, credenciales y verificación: rechazo sin leer ni escribir en PostgreSQL ni MongoDB', async () => {
      const email = h.newEmail(); await register(email);
      for (const s of [PG, MONGO] as const) await link(email, s);
      for (const s of [PG, MONGO] as const) await h.ddm().seedDemoBrokerAccounts({ email, datastore: s });
      const id = (await h.ddm().getUserBrokerAccounts(email, PG))[0]!.id;
      const pgBefore = await h.pgAccounts(email); const mongoBefore = await h.mongoAccounts(email);
      const mongoSpy = vi.spyOn(h.ddm() as unknown as { getMongoDb: () => Promise<unknown> }, 'getMongoDb');
      h.resetLog();
      for (const bad of ['REDIS', '', undefined, 'postgres_supabase'] as never[]) {
        expect(await h.ddm().resolveAccountCredentials({ email, accountId: id, datastore: bad })).toEqual({ ok: false, reason: 'STORE_UNAVAILABLE' });
        expect(await h.ddm().saveAccountVerification({ accountId: id, datastore: bad, record: { verifiedAt: 'x' } })).toBe(false);
        expect(await h.ddm().getAccountVerification({ email, accountId: id, datastore: bad })).toBeNull();
        expect((await h.ddm().loginUser(email, PW, bad, 'ALPACA')).success).toBe(false);
      }
      expect(h.httpLog()).toEqual([]);
      expect(mongoSpy).not.toHaveBeenCalled();
      mongoSpy.mockRestore();
      expect(await h.pgAccounts(email)).toEqual(pgBefore);
      expect(await h.mongoAccounts(email)).toEqual(mongoBefore);
    });

    it.each([PG, MONGO] as const)('%s: cargar demo sin identidad en ese almacén responde success:false y no escribe (S-2)', async (store) => {
      const r = await h.ddm().seedDemoBrokerAccounts({ email: h.newEmail(), datastore: store });
      expect(r.success).toBe(false);
      expect(r.message).toMatch(/no registrado/);
    });
  });
}
