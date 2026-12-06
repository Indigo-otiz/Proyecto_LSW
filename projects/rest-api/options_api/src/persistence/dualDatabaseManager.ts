import {RuntimeSettings,EMPTY_RUNTIME_SETTINGS} from '../config/runtimeSettings.js';
import { createCredentialVault, VaultError, type BrokerSecret } from '../security/credentialVault.js';
import {resolveSupabaseRestBaseUrl} from '../config/persistenceProfile.js';
import {PUBLIC_PERSISTENCE_ERROR,safeDiagnostic,sanitizeThrownErrors} from './safeErrors.js';
import crypto from 'node:crypto';
import pg, { Pool } from 'pg';
import { MongoClient, type Db } from 'mongodb';

export interface BrokerAccountItem {
  id: string;
  broker: string;
  accountNumber: string;
  alias: string;
  environment: string;
  totalCashUSD: number;
  optionsLevel?: number;
  /** Procedencia del efectivo; ausente = DEFAULT (no verificado por un broker). */
  cashSource?: 'BROKER' | 'PLATFORM_LEDGER' | 'DEFAULT';
  /** Presente solo en cuentas de demostración educativa (nunca conectadas ni verificadas). */
  provenance?: typeof DEMO_PROVENANCE;
  userId?: string | undefined;
  ownerEmail?: string | undefined;
  isActive?: boolean | undefined;
  reservedCollateralUSD?: number | undefined;
}

/** Procedencia de las cuentas cargadas por la acción explícita «Cargar cuentas demo». */
export const DEMO_PROVENANCE = 'EDUCATIONAL_SIMULATION/DEMO' as const;
/** Prefijo reservado del número de las cuentas demo (lo usa también «Limpiar cuentas demo»). */
export const DEMO_ACCOUNT_PREFIX = 'ACC-';
/** Prefijo reservado: ninguna ruta de vinculación acepta un número de cuenta que lo use (W-1). */
export const isReservedAccountNumber = (n: unknown): boolean => /^\s*acc-/i.test(String(n ?? ''));
/**
 * Forma EXACTA de los números demo (actuales `ACC-<ALP|WEB|IBKR>-<SUFIJO>-<TAG6>` e históricos sin etiqueta). La procedencia
 * se deriva de esta forma, no de un simple prefijo: un número `ACC-REAL1-…` no es demo.
 */
export const isDemoAccountNumber = (n: unknown): boolean => /^ACC-(ALP|WEB|IBKR)-[A-Z0-9]{1,8}(-[0-9A-F]{6})?$/.test(String(n ?? ''));
/** Rotula como demo solo la forma exacta de número demo: la procedencia se deriva, no se guarda en una columna. */
export const tagDemo = (a: BrokerAccountItem): BrokerAccountItem =>
  isDemoAccountNumber(a.accountNumber) ? { ...a, provenance: DEMO_PROVENANCE, cashSource: 'DEFAULT' } : a;

/**
 * Números de cuenta demo que la siembra explícita genera para un correo (sufijo del correo + etiqueta hash del correo).
 * Es la ÚNICA identidad que la limpieza reconoce como demo: reproducible, sin DDL y sin adivinar por prefijo o forma.
 */
export const demoAccountNumbersFor = (email: string): { ALP: string; WEB: string; IBKR: string; suffix: string } => {
  const suffix = (email.split('@')[0] ?? '').toUpperCase().replace(/[^A-Z0-9]/g, '').slice(0, 8) || '01';
  const tag = crypto.createHash('sha256').update(email.toLowerCase()).digest('hex').slice(0, 6).toUpperCase();
  return { suffix, ALP: `${DEMO_ACCOUNT_PREFIX}ALP-${suffix}-${tag}`, WEB: `${DEMO_ACCOUNT_PREFIX}WEB-${suffix}-${tag}`, IBKR: `${DEMO_ACCOUNT_PREFIX}IBKR-${suffix}-${tag}` };
};

/** Almacén soportado por las rutas de cuentas; cualquier otro valor se rechaza sin tocar ningún almacén. */
const isStore = (d: unknown): d is 'POSTGRES_SUPABASE' | 'MONGODB' => d === 'POSTGRES_SUPABASE' || d === 'MONGODB';

/** Lector de UNA cuenta propia (Change v2-lector-cuenta-propia): contrato cerrado, sin credenciales ni saldos. */
export type OwnedAccountDatastore = 'POSTGRES_SUPABASE' | 'MONGODB';
export interface OwnedAccount {
  readonly id: string;
  readonly broker: 'ALPACA' | 'WEBULL' | 'IBKR';
  readonly accountNumber: string;
  readonly environment: 'PAPER';
  readonly isActive: true;
  readonly datastore: OwnedAccountDatastore;
}
export type OwnedAccountResult =
  | { ok: true; account: OwnedAccount }
  | { ok: false; reason: 'ACCOUNT_NOT_OWNED' | 'ACCOUNT_NOT_ELIGIBLE' | 'STORE_UNAVAILABLE' };
/** Tabla EXACTA de brokers admitidos (PostgreSQL guarda ALPACA/WEBULL/IBKR; MongoDB admite además los nombres históricos). */
const OWNED_BROKERS: Readonly<Record<string, OwnedAccount['broker']>> = Object.freeze({
  ALPACA: 'ALPACA', ALPACA_PAPER: 'ALPACA', WEBULL: 'WEBULL', WEBULL_PAPER: 'WEBULL', IBKR: 'IBKR', IBKR_GATEWAY: 'IBKR',
});
// Objetos NUEVOS y congelados en cada rechazo: un consumidor que mutara el resultado no puede alterar las respuestas siguientes.
const ownedReject = <R extends 'ACCOUNT_NOT_OWNED' | 'ACCOUNT_NOT_ELIGIBLE' | 'STORE_UNAVAILABLE'>(reason: R) => Object.freeze({ ok: false as const, reason });
const ownedInput = (v: unknown, max: number): v is string =>
  typeof v === 'string' && v.trim().length > 0 && v.length <= max && !/[\u0000-\u001f\u007f]/.test(v);

export interface RegisteredUser {
  id: string;
  globalUserId: string;
  email: string;
  displayName: string;
  role: string;
  accounts: BrokerAccountItem[];
}

export interface MarketDataProviderItem {
  id: string;
  code: string;
  displayName: string;
  enabled: boolean;
  adapterKey: string;
  capabilities: string[];
  isDefault?: boolean;
}

export interface CapabilityConfigItem {
  capability: string;
  categoryName: string;
  activeProviderCode: string;
  activeProviderName: string;
  supportedProviders: { code: string; displayName: string }[];
}

/** Capacidades de datos de mercado conocidas (etiquetas de presentación; los proveedores salen siempre del almacén). */
export const CAPABILITY_LABELS: Readonly<Record<string, string>> = {
  OPTION_CHAIN: 'Cadena de Opciones',
  QUOTE: 'Cotización Spot Subyacente',
  GREEKS: 'Griegas y Volatilidad Implícita (IV)',
  BARS: 'Velas Históricas OHLCV (gráficos)',
  CORPORATE_ACTIONS: 'Eventos Corporativos (Dividendos / Earnings)',
  CONTRACT: 'Especificaciones de Contrato OCC',
  FUNDAMENTALS: 'Métricas Fundamentales',
  NEWS: 'Noticias',
  OPTION_VOLUME_HISTORY: 'Volumen Histórico por Contrato de Opciones',
  MACRO_SERIES: 'Series macroeconómicas',
};

/** Estados permitidos por el CHECK de `f2a_order_intents` (database/direct/sixseven-postgres.sql); un valor fuera del conjunto se guarda como UNKNOWN (nunca se envía un estado que el CHECK rechace). */
const SUPABASE_INTENT_STATUSES = ['CREATED', 'SUBMITTED', 'ACCEPTED', 'FILLED', 'UNKNOWN', 'REJECTED', 'CANCELLED'];
function toSupabaseIntentStatus(status: unknown): string {
  const s = String(status ?? '');
  return SUPABASE_INTENT_STATUSES.includes(s) ? s : 'UNKNOWN';
}

export class DualDatabaseManager {
  private static instance: DualDatabaseManager;
  private pgPool: Pool | null = null;
  private mongoClient: MongoClient | null = null;
  private mongoDb: Db | null = null;

  private constructor(private runtimeSettings: RuntimeSettings = EMPTY_RUNTIME_SETTINGS) {}

  public static configure(settings: RuntimeSettings): void {
    if (DualDatabaseManager.instance?.pgPool || DualDatabaseManager.instance?.mongoClient) {
      throw new Error('Cannot reconfigure open persistence resources');
    }
    DualDatabaseManager.instance = new DualDatabaseManager(settings);
  }

  public static getInstance(): DualDatabaseManager {
    if (!DualDatabaseManager.instance) {
      DualDatabaseManager.instance = new DualDatabaseManager();
    }
    return DualDatabaseManager.instance;
  }

  // SEC-1: solo la URL HTTPS canónica o la derivación estricta de la forma heredada;
  // nunca el valor original ni coincidencias de subcadena. Sin URL válida: null (sin red).
  private getSupabaseUrl(): string | null {
    return resolveSupabaseRestBaseUrl(this.runtimeSettings.get('SUPABASE_URL')) ?? null;
  }

  private getSupabaseKey(): string | null {
    return this.runtimeSettings.get('SUPABASE_SERVICE_ROLE_KEY') || null;
  }

  private getPgPool(): Pool | null {
    if (this.pgPool) return this.pgPool;
    let dbUrl = this.runtimeSettings.get('SUPABASE_DB_URL');
    const supabaseUrl = this.runtimeSettings.get('SUPABASE_URL');
    if (!dbUrl && supabaseUrl?.startsWith('postgresql://')) {
      const raw = supabaseUrl;
      const cleanConn = raw.split('-https://')[0] || raw;
      dbUrl = cleanConn;
    }
    if (!dbUrl) return null;

    try {
      const connStr = dbUrl.replace(/sslmode=[^&]+(&|$)/g, '').replace(/sslrootcert=[^&]+(&|$)/g, '');
      this.pgPool = new pg.Pool({
        connectionString: connStr,
        ssl: (() => {
          const url = new URL(dbUrl!);
          const local = ['127.0.0.1', 'localhost', '[::1]'].includes(url.hostname);
          return local && url.searchParams.get('sslmode') === 'disable' ? false : { rejectUnauthorized: false };
        })(),
        max: 5,
        connectionTimeoutMillis: 5000,
      });
      return this.pgPool;
    } catch (err: any) {
      console.warn('No se pudo inicializar pool de PostgreSQL:', safeDiagnostic(err));
      return null;
    }
  }

  private async getMongoDb(): Promise<Db | null> {
    if (this.mongoDb) return this.mongoDb;
    const mongoUri = this.runtimeSettings.get('MONGODB_URI');
    if (!mongoUri) return null;

    const timeoutMs = 10000;

    if (mongoUri.startsWith('mongodb+srv://') && process.platform === 'win32') {
      try {
        const dns = await import('node:dns');
        const current = dns.getServers();
        if (!current || current.length === 0 || current[0] === '127.0.0.1') {
          dns.setServers(['8.8.8.8', '1.1.1.1']);
        }
      } catch {}
    }

    try {
      this.mongoClient = new MongoClient(mongoUri, {
        serverSelectionTimeoutMS: timeoutMs,
        connectTimeoutMS: timeoutMs,
      });
      await this.mongoClient.connect();
    } catch (err: any) {
      if (err?.code === 'EBADRESP' || err?.syscall === 'querySrv' || err?.name === 'MongoServerSelectionError') {
        try {
          const dns = await import('node:dns');
          dns.setServers(['8.8.8.8', '1.1.1.1']);
          this.mongoClient = new MongoClient(mongoUri, {
            serverSelectionTimeoutMS: timeoutMs,
            connectTimeoutMS: timeoutMs,
          });
          await this.mongoClient.connect();
        } catch (retryErr: any) {
          console.warn('No se pudo inicializar conexión a MongoDB Atlas tras reintento DNS:', safeDiagnostic(retryErr));
          return null;
        }
      } else {
        console.warn('No se pudo inicializar conexión a MongoDB Atlas:', safeDiagnostic(err));
        return null;
      }
    }

    const dbName = this.runtimeSettings.get('MONGODB_DATABASE') || 'Inversions_LSW';
    this.mongoDb = this.mongoClient.db(dbName);
    return this.mongoDb;
  }

  public hashPassword(password: string): string {
    return crypto.createHash('sha256').update(password + 'sixseven_salt_2026').digest('hex');
  }

  /**
   * Registro simultáneo coordinado en PostgreSQL (Supabase) y MongoDB Atlas (D01).
   */
  public async registerBilateral(
    email: string,
    passwordPlain: string,
    displayName: string
  ): Promise<{ globalUserId: string; pgSuccess: boolean; mongoSuccess: boolean; user: RegisteredUser }> {
    const globalUserId: string = crypto.randomUUID();
    const passwordHash = this.hashPassword(passwordPlain);
    let pgSuccess = false;
    let mongoSuccess = false;
    let localUserId: string = crypto.randomUUID();

    // 1. Escritura en PostgreSQL / Supabase
    const supaUrl = this.getSupabaseUrl();
    const supaKey = this.getSupabaseKey();

    if (supaUrl && supaKey) {
      try {
        // Inserción/actualización en public.f2a_users
        const userRes = await fetch(`${supaUrl}/f2a_users`, {
          method: 'POST',
          headers: {
            'apikey': supaKey,
            'Authorization': `Bearer ${supaKey}`,
            'Content-Type': 'application/json',
            'Prefer': 'return=representation,resolution=merge-duplicates',
          },
          body: JSON.stringify({
            global_user_id: globalUserId,
            email,
            password_hash: passwordHash,
            role: 'USER',
            v2_admission_state: 'ADMITTED',
          }),
        });

        if (userRes.ok) {
          const inserted = await userRes.json();
          if (Array.isArray(inserted) && inserted.length > 0 && inserted[0]) {
            localUserId = inserted[0].id;
            pgSuccess = true;

            // P0: el registro crea SOLO la identidad; las cuentas de broker se vinculan o cargan por acción explícita.

            // Registro de auditoría/sincronización bilateral
            await fetch(`${supaUrl}/f2a_sync_operations`, {
              method: 'POST',
              headers: {
                'apikey': supaKey,
                'Authorization': `Bearer ${supaKey}`,
                'Content-Type': 'application/json',
              },
              body: JSON.stringify({
                operation_type: 'REGISTER',
                global_user_id: globalUserId,
                idempotency_key: `reg-${email}-${Date.now()}`,
                local_state: 'COMPLETED',
              }),
            });
          }
        } else {
          console.error('Error insertando en Supabase REST:', `HTTP ${userRes.status}`);
        }
      } catch (err: any) {
        console.error('Error en conexión con Supabase:', safeDiagnostic(err));
      }
    }

    // 2. Escritura simultánea en MongoDB Atlas
    const mongoDb = await this.getMongoDb();
    if (mongoDb) {
      try {
        const usersCol = mongoDb.collection('users');
        await usersCol.updateOne(
          { email },
          {
            $set: {
              globalUserId,
              email,
              displayName,
              passwordHash,
              role: 'USER',
              v2AdmissionState: 'ADMITTED',
              updatedAt: new Date(),
              brokerAccounts: [],
            },
            $setOnInsert: {
              createdAt: new Date(),
            },
          },
          { upsert: true }
        );

        // Registro en syncOperations
        await mongoDb.collection('syncOperations').insertOne({
          operationId: crypto.randomUUID(),
          operationType: 'REGISTER',
          globalUserId,
          idempotencyKey: `reg-${email}-${Date.now()}`,
          localState: 'COMPLETED',
          createdAt: new Date(),
        });

        mongoSuccess = true;
      } catch (err: any) {
        console.error('Error insertando usuario en MongoDB Atlas:', safeDiagnostic(err));
      }
    }

    const user: RegisteredUser = {
      id: localUserId,
      globalUserId,
      email,
      displayName,
      role: 'USER',
      accounts: [],
    };

    return { globalUserId, pgSuccess, mongoSuccess, user };
  }

  /**
   * Login autenticando contra el almacén elegido para la sesión (D01/D02).
   */
  public async loginUser(
    email: string,
    passwordPlain: string,
    chosenDatastore: 'POSTGRES_SUPABASE' | 'MONGODB',
    chosenBroker: string
  ): Promise<{ success: boolean; message: string; user?: RegisteredUser; token?: string }> {
    if (!isStore(chosenDatastore)) return { success: false, message: 'Almacén no válido.' };
    const passwordHash = this.hashPassword(passwordPlain);
    let matched = false;
    let globalUserId: string = crypto.randomUUID();
    let localUserId: string = crypto.randomUUID();
    let accounts: BrokerAccountItem[] = [];

    if (chosenDatastore === 'POSTGRES_SUPABASE') {
      const supaUrl = this.getSupabaseUrl();
      const supaKey = this.getSupabaseKey();

      if (!supaUrl || !supaKey) {
        return { success: false, message: 'Configuración de Supabase no disponible en el servidor.' };
      }

      try {
        const res = await fetch(`${supaUrl}/f2a_users?email=eq.${encodeURIComponent(email)}&select=*,f2a_broker_accounts(*)`, {
          headers: {
            'apikey': supaKey,
            'Authorization': `Bearer ${supaKey}`,
          },
        });

        if (!res.ok) {
          return { success: false, message: 'Error al consultar Supabase.' };
        }

        const data = await res.json();
        if (!Array.isArray(data) || data.length === 0 || !data[0]) {
          return {
            success: false,
            message: 'Usuario no registrado en PostgreSQL / Supabase. Por favor regístrate primero en "Registro Bilateral".',
          };
        }

        const supaUser = data[0];
        if (supaUser.password_hash !== passwordHash) {
          return { success: false, message: 'Contraseña incorrecta en PostgreSQL / Supabase.' };
        }

        matched = true;
        localUserId = supaUser.id;
        globalUserId = supaUser.global_user_id || globalUserId;

        if (Array.isArray(supaUser.f2a_broker_accounts) && supaUser.f2a_broker_accounts.length > 0) {
          accounts = supaUser.f2a_broker_accounts.map((acc: any) => ({
            id: acc.id,
            broker: acc.broker === 'ALPACA' ? 'ALPACA_PAPER' : acc.broker === 'WEBULL' ? 'WEBULL_PAPER' : 'IBKR_GATEWAY',
            accountNumber: acc.account_number,
            alias: acc.alias || `${acc.broker} Paper`,
            environment: acc.environment || 'PAPER',
            totalCashUSD: Number(acc.total_cash_cents ?? 0) / 100,
            optionsLevel: acc.options_level ?? (acc.broker === 'ALPACA' ? 3 : 2),
          }));
        } else {
          accounts = [];
        }
      } catch (err: any) {
        return { success: false, message: 'Error conectando a Supabase.' };
      }
    } else {
      // Autenticación en MongoDB Atlas
      const mongoDb = await this.getMongoDb();
      if (!mongoDb) {
        return { success: false, message: 'No se pudo conectar a MongoDB Atlas. Verifica la cadena MONGODB_URI.' };
      }

      try {
        let doc = await mongoDb.collection('users').findOne({ email });
        
        // Replicación bilateral defensiva: Si no existe en Mongo pero sí en Supabase
        if (!doc) {
          const supaUrl = this.getSupabaseUrl();
          const supaKey = this.getSupabaseKey();
          if (supaUrl && supaKey) {
            try {
              const supaRes = await fetch(`${supaUrl}/f2a_users?email=eq.${encodeURIComponent(email)}&select=*,f2a_broker_accounts(*)`, {
                headers: { 'apikey': supaKey, 'Authorization': `Bearer ${supaKey}` },
              });
              const supaData = await supaRes.json();
              if (Array.isArray(supaData) && supaData[0] && supaData[0].password_hash === passwordHash) {
                const sUser = supaData[0];
                await mongoDb.collection('users').insertOne({
                  globalUserId: sUser.global_user_id,
                  email: sUser.email,
                  displayName: sUser.display_name,
                  passwordHash: sUser.password_hash,
                  role: sUser.role || 'USER',
                  brokerAccounts: [], // P0: solo la identidad; las cuentas de un almacén no se copian al otro
                  createdAt: new Date(),
                  updatedAt: new Date(),
                });
                doc = await mongoDb.collection('users').findOne({ email });
              }
            } catch (syncErr: any) {
              console.warn('Sync bilateral fallback warning:', safeDiagnostic(syncErr));
            }
          }
        }

        if (!doc) {
          return {
            success: false,
            message: 'Usuario no registrado en MongoDB Atlas. Por favor regístrate primero en "Registro Bilateral".',
          };
        }

        if (doc.passwordHash !== passwordHash) {
          return { success: false, message: 'Contraseña incorrecta en MongoDB Atlas.' };
        }

        matched = true;
        globalUserId = (doc.globalUserId as string) || globalUserId;
        localUserId = doc._id?.toString() || localUserId;

        if (Array.isArray(doc.brokerAccounts) && doc.brokerAccounts.length > 0) {
          accounts = doc.brokerAccounts.map((acc: any) => ({
            id: acc.id || acc.accountNumber,
            broker: acc.broker.includes('ALPACA') ? 'ALPACA_PAPER' : acc.broker.includes('WEBULL') ? 'WEBULL_PAPER' : 'IBKR_GATEWAY',
            accountNumber: acc.accountNumber,
            alias: acc.alias || `${acc.broker} Paper`,
            environment: acc.environment || 'PAPER',
            totalCashUSD: acc.totalCashUSD ?? 0,
            optionsLevel: acc.optionsLevel ?? (acc.broker?.includes('ALPACA') ? 3 : 2),
          }));
        } else {
          accounts = [];
        }
      } catch (err: any) {
        return { success: false, message: 'Error conectando a MongoDB Atlas.' };
      }
    }

    if (!matched) {
      return { success: false, message: 'Error de autenticación.' };
    }

    // P0: sin autodetección ni alta de broker en el inicio de sesión: la configuración general de mercado no es una
    // credencial personal; vincular una cuenta es una acción explícita del usuario (Conexiones).

    accounts = accounts.map(tagDemo);
    const token = crypto.randomBytes(24).toString('hex');
    const user: RegisteredUser = {
      id: localUserId,
      globalUserId,
      email,
      displayName: email.split('@')[0] || 'Trader',
      role: 'USER',
      accounts, // P0: inventario vacío ⇒ []; sin cuentas por defecto ni del otro almacén
    };

    return {
      success: true,
      message: `Sesión iniciada con éxito en ${chosenDatastore === 'POSTGRES_SUPABASE' ? 'PostgreSQL (Supabase)' : 'MongoDB Atlas'}.`,
      user,
      token,
    };
  }

  /**
   * Catálogo de Proveedores de Datos de Mercado (D05).
   */
  public async getMarketDataProviders(datastore: 'POSTGRES_SUPABASE' | 'MONGODB'): Promise<MarketDataProviderItem[]> {
    if (datastore === 'POSTGRES_SUPABASE') {
      const url = this.getSupabaseUrl();
      const key = this.getSupabaseKey();
      if (url && key) {
        try {
          const response = await fetch(`${url}/f2a_market_data_providers?select=id,code,display_name,enabled,adapter_key,capabilities&order=code.asc`, {
            headers: { apikey: key, Authorization: `Bearer ${key}` },
          });
          if (!response.ok) throw new Error('PROVIDER_READ_FAILED');
          const rows: unknown = await response.json();
          if (!Array.isArray(rows)) throw new Error('INVALID_PROVIDER_RESPONSE');
          return rows.map((d: any) => ({
            id: String(d.id),
            code: String(d.code),
            displayName: String(d.display_name),
            enabled: d.enabled === true,
            adapterKey: String(d.adapter_key ?? ''),
            capabilities: Array.isArray(d.capabilities) ? d.capabilities.filter((v: unknown): v is string => typeof v === 'string') : [],
          }));
        } catch (err: unknown) {
          console.warn('Error leyendo proveedores de Supabase:', safeDiagnostic(err));
          throw new Error(PUBLIC_PERSISTENCE_ERROR);
        }
      }

      const pool = this.getPgPool();
      if (pool) {
        try {
          const res = await pool.query(
            'SELECT id, code, display_name, enabled, adapter_key, capabilities FROM public.f2a_market_data_providers ORDER BY code ASC'
          );
          return res.rows.map((d: any) => ({
            id: String(d.id),
            code: String(d.code),
            displayName: String(d.display_name),
            enabled: d.enabled === true,
            adapterKey: String(d.adapter_key ?? ''),
            capabilities: Array.isArray(d.capabilities) ? d.capabilities.filter((v: unknown): v is string => typeof v === 'string') : [],
          }));
        } catch (err: unknown) {
          console.warn('Error leyendo proveedores de PostgreSQL Pool:', safeDiagnostic(err));
          throw new Error(PUBLIC_PERSISTENCE_ERROR);
        }
      }

      throw new Error(PUBLIC_PERSISTENCE_ERROR);
    }
    if (datastore === 'MONGODB') {
      const db = await this.getMongoDb();
      if (!db) throw new Error(PUBLIC_PERSISTENCE_ERROR);
      try {
        const rows = await db.collection('marketDataProviders').find({}).sort({ code: 1 }).toArray();
        // Solo el DTO público: nunca devolver connectionConfig ni secretos.
        return rows.map((d: any) => ({
          id: String(d.id ?? d._id),
          code: String(d.code),
          displayName: String(d.displayName ?? d.code),
          enabled: d.enabled === true,
          adapterKey: String(d.adapterKey ?? ''),
          capabilities: Array.isArray(d.capabilities) ? d.capabilities.filter((v: unknown): v is string => typeof v === 'string') : [],
        }));
      } catch (err: unknown) {
        console.warn('Error leyendo proveedores de MongoDB:', safeDiagnostic(err));
        throw new Error(PUBLIC_PERSISTENCE_ERROR);
      }
    }
    throw new Error(PUBLIC_PERSISTENCE_ERROR);
  }

    /**
   * Obtiene la matriz de capacidades de mercado y el proveedor activo para cada una (D05).
   */
  public async getMarketCapabilities(
    datastore: 'POSTGRES_SUPABASE' | 'MONGODB'
  ): Promise<CapabilityConfigItem[]> {
    const categoryLabels = CAPABILITY_LABELS;
    const providers = await this.getMarketDataProviders(datastore);
    let defaults: { capability: string; activeProviderCode: string }[] = [];

    if (datastore === 'POSTGRES_SUPABASE') {
      const url = this.getSupabaseUrl();
      const key = this.getSupabaseKey();
      if (url && key) {
        try {
          const response = await fetch(`${url}/f2a_market_data_defaults?select=capability,provider_id&order=capability.asc`, {
            headers: { apikey: key, Authorization: `Bearer ${key}` },
          });
          if (!response.ok) throw new Error('DEFAULTS_READ_FAILED');
          const rows: unknown = await response.json();
          if (!Array.isArray(rows)) throw new Error('INVALID_DEFAULTS_RESPONSE');
          defaults = rows.map((d: any) => ({
            capability: String(d.capability),
            activeProviderCode: providers.find(p => p.id === String(d.provider_id))?.code ?? '',
          }));
        } catch (err: unknown) {
          console.warn('Error leyendo preferencias de Supabase:', safeDiagnostic(err));
          throw new Error(PUBLIC_PERSISTENCE_ERROR);
        }
      } else {
        const pool = this.getPgPool();
        if (pool) {
          try {
            const res = await pool.query(
              'SELECT capability, provider_id FROM public.f2a_market_data_defaults ORDER BY capability ASC'
            );
            defaults = res.rows.map((d: any) => ({
              capability: String(d.capability),
              activeProviderCode: providers.find(p => p.id === String(d.provider_id))?.code ?? '',
            }));
          } catch (err: unknown) {
            console.warn('Error leyendo preferencias de PostgreSQL Pool:', safeDiagnostic(err));
            throw new Error(PUBLIC_PERSISTENCE_ERROR);
          }
        } else {
          throw new Error(PUBLIC_PERSISTENCE_ERROR);
        }
      }
    } else if (datastore === 'MONGODB') {
      const db = await this.getMongoDb();
      if (!db) throw new Error(PUBLIC_PERSISTENCE_ERROR);
      try {
        const rows = await db.collection('marketDataDefaults').find({}).toArray();
        defaults = rows.map((d: any) => ({
          capability: String(d.capability),
          activeProviderCode: String(d.activeProviderCode ?? ''),
        }));
      } catch (err: unknown) {
        console.warn('Error leyendo preferencias de MongoDB:', safeDiagnostic(err));
        throw new Error(PUBLIC_PERSISTENCE_ERROR);
      }
    } else {
      throw new Error(PUBLIC_PERSISTENCE_ERROR);
    }

    // Las capacidades conocidas se conservan aunque falte su preferencia («No configurado»); no se inventa proveedor.
    const known = new Set(Object.keys(categoryLabels));
    for (const d of defaults) known.add(d.capability);
    const byCapability = new Map(defaults.map(d => [d.capability, d.activeProviderCode]));
    return [...known].map((capability) => {
      const activeProviderCode = byCapability.get(capability) ?? '';
      const active = providers.find(p => p.code === activeProviderCode);
      return {
        capability,
        categoryName: categoryLabels[capability] ?? capability,
        activeProviderCode,
        activeProviderName: active?.displayName ?? (activeProviderCode || 'No configurado'),
        supportedProviders: providers
          .filter(p => p.enabled && p.capabilities.includes(capability))
          .map(p => ({ code: p.code, displayName: p.displayName })),
      };
    });
  }

    /**
   * Cambia el proveedor activo para una categoría específica en la BD activa (D05).
   */
  public async setActiveMarketProvider(
    capability: string,
    providerCode: string,
    datastore: 'POSTGRES_SUPABASE' | 'MONGODB'
  ): Promise<{ success: boolean; message: string }> {
    try {
      const providers = await this.getMarketDataProviders(datastore);
      const selected = providers.find(p =>
        p.code === providerCode && p.enabled && p.capabilities.includes(capability)
      );
      if (!selected) return { success: false, message: 'Proveedor no habilitado para esta capacidad.' };
      if (!(capability in CAPABILITY_LABELS)) {
        return { success: false, message: 'Capacidad desconocida.' };
      }

      if (datastore === 'POSTGRES_SUPABASE') {
        const url = this.getSupabaseUrl();
        const key = this.getSupabaseKey();
        if (url && key) {
          // Upsert por clave primaria (capability): crea la preferencia si aún no existe fila.
          const response = await fetch(`${url}/f2a_market_data_defaults?on_conflict=capability`, {
            method: 'POST',
            headers: {
              apikey: key,
              Authorization: `Bearer ${key}`,
              'Content-Type': 'application/json',
              Prefer: 'resolution=merge-duplicates,return=minimal',
            },
            body: JSON.stringify({ capability, provider_id: selected.id }),
          });
          return { success: response.ok, message: response.ok ? 'Preferencia actualizada en Supabase.' : 'Error actualizando preferencia.' };
        }

        const pool = this.getPgPool();
        if (pool) {
          try {
            await pool.query(
              `INSERT INTO public.f2a_market_data_defaults (capability, provider_id)
               VALUES ($1, $2)
               ON CONFLICT (capability) DO UPDATE SET provider_id = EXCLUDED.provider_id`,
              [capability, selected.id]
            );
            return { success: true, message: 'Preferencia actualizada en PostgreSQL.' };
          } catch (err: unknown) {
            console.warn('Error actualizando preferencia en PostgreSQL Pool:', safeDiagnostic(err));
            return { success: false, message: PUBLIC_PERSISTENCE_ERROR };
          }
        }

        return { success: false, message: 'Almacén no disponible.' };
      }

      if (datastore === 'MONGODB') {
        const db = await this.getMongoDb();
        if (!db) return { success: false, message: 'Almacén no disponible.' };
        const result = await db.collection('marketDataDefaults').updateOne(
          { capability }, { $set: { activeProviderCode: providerCode, updatedAt: new Date() } }, { upsert: true }
        );
        const ok = result.matchedCount === 1 || result.upsertedCount === 1;
        return { success: ok, message: ok ? 'Preferencia guardada en MongoDB.' : 'No se pudo guardar la preferencia.' };
      }
    } catch (err: unknown) {
      console.warn('Error al guardar preferencia de mercado:', safeDiagnostic(err));
      return { success: false, message: PUBLIC_PERSISTENCE_ERROR };
    }
    return { success: false, message: 'Almacén no disponible.' };
  }

    /**
   * Obtiene las credenciales generales de mercado almacenadas en la base de datos (D05).
   */
  public async getGeneralMarketCredentials(
    providerCode: string,
    datastore: 'POSTGRES_SUPABASE' | 'MONGODB'
  ): Promise<{ apiKey?: string | undefined; secretKey?: string | undefined; baseUrl?: string | undefined; authType?: string | undefined }> {
    // Los proveedores son generales. Las credenciales de cuentas de usuario NO son fallback.
    if (datastore === 'MONGODB') {
      const db = await this.getMongoDb();
      if (db) {
        try {
          const doc = await db.collection('marketDataProviders').findOne({ code: providerCode, enabled: true });
          const config = doc?.connectionConfig;
          if (config?.apiKey || config?.appKey) {
            return {
              apiKey: config.apiKey || config.appKey,
              secretKey: config.secretKey || config.appSecret,
              baseUrl: config.baseUrl,
              authType: doc?.authType,
            };
          }
        } catch (err: unknown) {
          console.warn('Error leyendo credencial general MongoDB:', safeDiagnostic(err));
        }
      }
    }

    // Supabase no tiene credenciales generales en f2a_market_data_providers;
    // la configuración privada del servidor es el origen alternativo explícito.
    if (providerCode === 'ALPACA') {
      return {
        apiKey: this.runtimeSettings.get('ALPACA_API_KEY_ID'),
        secretKey: this.runtimeSettings.get('ALPACA_API_SECRET_KEY'),
        baseUrl: 'https://data.alpaca.markets',
        authType: 'API_KEY',
      };
    }
    if (providerCode === 'WEBULL') {
      return {
        apiKey: this.runtimeSettings.get('WEBULL_APP_KEY'),
        secretKey: this.runtimeSettings.get('WEBULL_APP_SECRET'),
        baseUrl: 'https://openapi-paper.webull.com',
        authType: 'AK_SK',
      };
    }
    return {
      baseUrl: 'https://query2.finance.yahoo.com',
      authType: 'PUBLIC_NO_AUTH',
    };
  }

    /**
   * Obtiene las cuentas de broker registradas por el usuario en la BD activa (D02).
   */
  public async getUserBrokerAccounts(
    email: string,
    datastore: 'POSTGRES_SUPABASE' | 'MONGODB'
  ): Promise<BrokerAccountItem[]> {
    if (!isStore(datastore)) return [];
    if (datastore === 'POSTGRES_SUPABASE') {
      const supaUrl = this.getSupabaseUrl();
      const supaKey = this.getSupabaseKey();
      if (supaUrl && supaKey) {
        try {
          const res = await fetch(`${supaUrl}/f2a_users?email=eq.${encodeURIComponent(email)}&select=id,f2a_broker_accounts(*)`, {
            headers: { 'apikey': supaKey, 'Authorization': `Bearer ${supaKey}` },
          });
          if (res.ok) {
            const data = await res.json();
            if (data?.[0]?.f2a_broker_accounts) {
              return data[0].f2a_broker_accounts.map((acc: any) => tagDemo({
                id: acc.id,
                broker: acc.broker === 'ALPACA' ? 'ALPACA_PAPER' : acc.broker === 'WEBULL' ? 'WEBULL_PAPER' : 'IBKR_GATEWAY',
                accountNumber: acc.account_number,
                alias: acc.alias || `${acc.broker} Paper`,
                environment: acc.environment || 'PAPER',
                totalCashUSD: Number(acc.total_cash_cents || 0) / 100,
                optionsLevel: acc.options_level ?? 2,
                cashSource: (acc.cash_source === 'BROKER' || acc.verified_at) ? 'BROKER' : 'DEFAULT',
              }));
            }
          }
        } catch (err: any) {
          console.warn('Error obteniendo cuentas de Supabase:', safeDiagnostic(err));
        }
      }
    } else {
      const mongoDb = await this.getMongoDb();
      if (mongoDb) {
        try {
          const doc = await mongoDb.collection('users').findOne({ email });
          if (doc?.brokerAccounts && Array.isArray(doc.brokerAccounts)) {
            return doc.brokerAccounts.map((acc: any) => tagDemo({
              id: acc.id || acc.accountNumber,
              broker: acc.broker.includes('ALPACA') ? 'ALPACA_PAPER' : acc.broker.includes('WEBULL') ? 'WEBULL_PAPER' : 'IBKR_GATEWAY',
              accountNumber: acc.accountNumber,
              alias: acc.alias || `${acc.broker} Paper`,
              environment: acc.environment || 'PAPER',
              totalCashUSD: acc.totalCashUSD ?? 0,
              optionsLevel: acc.optionsLevel ?? 2,
              cashSource: (acc.cashSource === 'BROKER' || acc.verifiedAt) ? 'BROKER' : 'DEFAULT',
            }));
          }
        } catch (err: any) {
          console.warn('Error obteniendo cuentas de MongoDB:', safeDiagnostic(err));
        }
      }
    }
    return [];
  }

  /**
   * Busca una cuenta de broker por su UUID o número de cuenta en el almacén especificado (o ambos si no se indica).
   */
  public async getBrokerAccountById(
    accountId: string,
    datastore?: 'POSTGRES_SUPABASE' | 'MONGODB',
    ownerId?: string
  ): Promise<BrokerAccountItem | null> {
    const supaUrl = this.getSupabaseUrl();
    const supaKey = this.getSupabaseKey();

    const querySupabase = async (): Promise<BrokerAccountItem | null> => {
      if (!supaUrl || !supaKey) return null;
      try {
        let ownerQuery = '';
        let resolvedOwnerEmail: string | undefined = undefined;
        if (ownerId) {
          if (ownerId.includes('@')) {
            resolvedOwnerEmail = ownerId;
            const uRes = await fetch(`${supaUrl}/f2a_users?email=eq.${encodeURIComponent(ownerId)}&select=id`, {
              headers: { 'apikey': supaKey, 'Authorization': `Bearer ${supaKey}` },
              signal: AbortSignal.timeout(800),
            });
            if (uRes.ok) {
              const uList = await uRes.json();
              if (uList?.[0]?.id) {
                ownerQuery = `&user_id=eq.${encodeURIComponent(uList[0].id)}`;
              } else {
                return null;
              }
            } else {
              return null;
            }
          } else {
            ownerQuery = `&user_id=eq.${encodeURIComponent(ownerId)}`;
          }
        }
        const res = await fetch(
          `${supaUrl}/f2a_broker_accounts?or=(id.eq.${encodeURIComponent(accountId)},account_number.eq.${encodeURIComponent(accountId)})${ownerQuery}&select=*`,
          {
            headers: { 'apikey': supaKey, 'Authorization': `Bearer ${supaKey}` },
            signal: AbortSignal.timeout(800),
          }
        );
        if (res.ok) {
          const list = await res.json();
          if (Array.isArray(list) && list.length > 0 && list[0]) {
            const acc = list[0];
            if (ownerId && !ownerId.includes('@') && acc.user_id && acc.user_id !== ownerId) return null;
            const isAlpaca = acc.broker === 'ALPACA';
            const isWebull = acc.broker === 'WEBULL';
            const isIbkr = acc.broker === 'IBKR';
            const cashFromDb = Number(acc.total_cash_cents || 0) / 100;
            let finalCash = cashFromDb; // sin mínimos sintéticos: el saldo es el almacenado
            let isVerified = acc.cash_source === 'BROKER' || !!acc.verified_at;
            if (!isVerified) {
              try {
                const vRes = await fetch(`${supaUrl}/f2a_broker_account_verifications?broker_account_id=eq.${encodeURIComponent(acc.id)}&select=record&limit=1`, {
                  headers: { 'apikey': supaKey, 'Authorization': `Bearer ${supaKey}` },
                  signal: AbortSignal.timeout(600),
                });
                if (vRes.ok) {
                  const vList = await vRes.json();
                  if (vList?.[0]?.record?.status === 'VERIFIED') {
                    isVerified = true;
                    if (vList[0].record.balances?.cashCents != null) {
                      finalCash = Number(vList[0].record.balances.cashCents) / 100;
                    }
                  }
                }
              } catch {}
            }
            return tagDemo({
              id: acc.id,
              broker: isAlpaca ? 'ALPACA_PAPER' : isWebull ? 'WEBULL_PAPER' : 'IBKR_GATEWAY',
              accountNumber: acc.account_number,
              alias: acc.alias || `${acc.broker} Paper`,
              environment: acc.environment || 'PAPER',
              totalCashUSD: finalCash,
              optionsLevel: acc.options_level ?? (isAlpaca ? 3 : isIbkr ? 4 : 2),
              cashSource: isVerified ? 'BROKER' : 'DEFAULT',
              userId: acc.user_id,
              ownerEmail: resolvedOwnerEmail,
              isActive: acc.is_active ?? true,
              reservedCollateralUSD: Number(acc.reserved_collateral_cents || 0) / 100,
            });
          }
        }
      } catch {
        // Fallback
      }
      return null;
    };

    const queryMongo = async (): Promise<BrokerAccountItem | null> => {
      try {
        const mongoDb = await this.getMongoDb();
        if (mongoDb) {
          const mongoQuery: any = {
            $or: [
              { 'brokerAccounts.id': accountId },
              { 'brokerAccounts.accountNumber': accountId },
            ],
          };
          if (ownerId) {
            mongoQuery.$and = [
              { $or: [{ _id: ownerId }, { id: ownerId }, { email: ownerId }] },
            ];
          }
          const userDoc = await mongoDb.collection('users').findOne(
            mongoQuery,
            { maxTimeMS: 800 }
          );
          if (userDoc && Array.isArray(userDoc.brokerAccounts)) {
            const docUserId = userDoc?._id?.toString() || userDoc?.id || userDoc?.email;
            if (ownerId && docUserId && docUserId !== ownerId && userDoc?.email !== ownerId) {
              return null;
            }
            const acc = userDoc.brokerAccounts.find(
              (a: any) => a.id === accountId || a.accountNumber === accountId
            );
            if (acc) {
              const isAlpaca = acc.broker?.includes('ALPACA');
              const isWebull = acc.broker?.includes('WEBULL');
              const isIbkr = acc.broker?.includes('IBKR');
              let finalCash = acc.totalCashUSD || 0;
              let isVerified = acc.cashSource === 'BROKER' || !!acc.verifiedAt;
              if (!isVerified) {
                try {
                  const vDoc = await mongoDb.collection('brokerVerifications').findOne(
                    { accountId: String(acc.id ?? acc.accountNumber) },
                    { maxTimeMS: 600 }
                  );
                  if (vDoc?.record?.status === 'VERIFIED') {
                    isVerified = true;
                    if (vDoc.record.balances?.cashCents != null) {
                      finalCash = Number(vDoc.record.balances.cashCents) / 100;
                    }
                  }
                } catch {}
              }
              return tagDemo({
                id: acc.id || acc.accountNumber,
                broker: isAlpaca ? 'ALPACA_PAPER' : isWebull ? 'WEBULL_PAPER' : 'IBKR_GATEWAY',
                accountNumber: acc.accountNumber,
                alias: acc.alias || `${acc.broker} Paper`,
                environment: acc.environment || 'PAPER',
                totalCashUSD: finalCash,
                optionsLevel: acc.optionsLevel ?? (isAlpaca ? 3 : isIbkr ? 4 : 2),
                cashSource: isVerified ? 'BROKER' : 'DEFAULT',
                userId: docUserId,
                ownerEmail: userDoc.email,
                isActive: acc.isActive ?? true,
                reservedCollateralUSD: Number(acc.reservedCollateralUSD ?? (acc.reservedCollateralCents ? acc.reservedCollateralCents / 100 : 0)),
              });
            }
          }
        }
      } catch {
        // Fallback
      }
      return null;
    };

    if (datastore === 'POSTGRES_SUPABASE') return await querySupabase();
    if (datastore === 'MONGODB') return await queryMongo();
    const [supaRes, mongoRes] = await Promise.all([querySupabase(), queryMongo()]);
    return supaRes || mongoRes || null;
  }

  /**
   * Persiste una intención de orden en Supabase y MongoDB Atlas.
   */
  public async saveOrderIntent(intent: any): Promise<{ durable: boolean; stores: Array<'POSTGRES_SUPABASE' | 'MONGODB'> }> {
    const stores: Array<'POSTGRES_SUPABASE' | 'MONGODB'> = [];
    const supaUrl = this.getSupabaseUrl();
    const supaKey = this.getSupabaseKey();

    if (supaUrl && supaKey) {
      try {
        const supaRes = await fetch(`${supaUrl}/f2a_order_intents`, {
          method: 'POST',
          headers: {
            'apikey': supaKey,
            'Authorization': `Bearer ${supaKey}`,
            'Content-Type': 'application/json',
            'Prefer': 'resolution=merge-duplicates',
          },
          body: JSON.stringify({
            id: intent.id,
            client_order_id: intent.clientOrderId,
            account_id: intent.accountId,
            owner_ref: intent.ownerRef || 'user-db',
            broker: intent.broker,
            strategy_type: intent.strategyType,
            symbol: intent.symbol,
            option_symbol: intent.optionSymbol,
            order_action: intent.orderAction,
            contracts_count: intent.contractsCount,
            strike_cents: intent.strikeCents,
            limit_price_cents: intent.limitPriceCents,
            order_type: intent.orderType || 'LIMIT',
            required_collateral_cents: intent.requiredCollateralCents || 0,
            required_shares: intent.requiredShares || 0,
            status: toSupabaseIntentStatus(intent.status),
            broker_order_id: intent.brokerOrderId || null,
            filled_quantity: intent.filledQuantity || 0,
            filled_avg_price_cents: intent.filledAvgPriceCents || null,
            last_error_message: intent.lastErrorMessage || null,
          }),
          signal: AbortSignal.timeout(1500),
        });
        // Solo una respuesta correcta del almacén cuenta como registro durable.
        if (supaRes.ok) stores.push('POSTGRES_SUPABASE');
      } catch {
        // Sin escritura confirmada en este almacén; el llamador decide con `durable`.
      }
    }

    try {
      const mongoDb = await this.getMongoDb();
      if (mongoDb) {
        const r = await mongoDb.collection('orderIntents').updateOne(
          { clientOrderId: intent.clientOrderId },
          { $set: { ...intent, updatedAt: new Date().toISOString() } },
          { upsert: true }
        );
        if (r.acknowledged) stores.push('MONGODB');
      }
    } catch {
      // Sin escritura confirmada en este almacén.
    }
    return { durable: stores.length > 0, stores };
  }

  /**
   * Lista intenciones de orden persistidas desde MongoDB Atlas o Supabase.
   */
  public async listOrderIntents(accountId?: string, scope?: { ownerRef: string; datastore: 'POSTGRES_SUPABASE' | 'MONGODB' }): Promise<any[]> {
    const list: any[] = [];
    // Con `scope` (sesión verificada) se lee SOLO del almacén seleccionado y SOLO las órdenes de ese dueño; sin respaldo en el otro almacén.
    const useMongo = !scope || scope.datastore === 'MONGODB';
    const useSupabase = !scope || scope.datastore === 'POSTGRES_SUPABASE';

    // Intenta leer de MongoDB Atlas
    try {
      const mongoDb = useMongo ? await this.getMongoDb() : null;
      if (mongoDb) {
        const base = accountId ? { $or: [{ accountId }, { accountReference: accountId }] } : {};
        const query = scope ? { $and: [base, { ownerRef: scope.ownerRef }] } : base;
        const docs = await mongoDb.collection('orderIntents').find(query).sort({ createdAt: -1 }).limit(100).toArray();
        if (Array.isArray(docs) && (docs.length > 0 || scope)) {
          return docs.map((d) => ({
            id: d.id || d._id?.toString(),
            clientOrderId: d.clientOrderId || d.clientIntentId,
            accountId: d.accountId,
            ownerRef: d.ownerRef,
            broker: d.broker,
            strategyType: d.strategyType,
            symbol: d.symbol || d.underlyingSymbol,
            underlyingSymbol: d.symbol || d.underlyingSymbol,
            optionSymbol: d.optionSymbol || d.occSymbol,
            occSymbol: d.optionSymbol || d.occSymbol,
            orderAction: d.orderAction || d.side,
            contractsCount: d.contractsCount || d.quantity,
            strikeCents: d.strikeCents,
            limitPriceCents: d.limitPriceCents,
            orderType: d.orderType || 'LIMIT',
            requiredCollateralCents: d.requiredCollateralCents,
            status: d.status,
            brokerOrderId: d.brokerOrderId,
            filledQuantity: d.filledQuantity || 0,
            filledAvgPriceCents: d.filledAvgPriceCents,
            lastErrorMessage: d.lastErrorMessage,
            createdAt: d.createdAt,
            updatedAt: d.updatedAt,
          }));
        }
      }
    } catch (e) { if (scope) throw e; }
    // Con alcance (sesión verificada) un almacén no configurado o que falla se señala con un error: no se devuelve una lista vacía en silencio.
    if (scope && useMongo) throw new Error('ORDER_STORE_UNAVAILABLE');

    // Fallback Supabase
    const supaUrl = this.getSupabaseUrl();
    const supaKey = this.getSupabaseKey();
    if (useSupabase && supaUrl && supaKey) {
      try {
        const ownerFilter = scope ? `&owner_ref=eq.${encodeURIComponent(scope.ownerRef)}` : '';
        const filter = (accountId ? `?account_id=eq.${encodeURIComponent(accountId)}&order=created_at.desc&limit=100` : `?order=created_at.desc&limit=100`) + ownerFilter;
        const res = await fetch(`${supaUrl}/f2a_order_intents${filter}`, {
          headers: { 'apikey': supaKey, 'Authorization': `Bearer ${supaKey}` },
          signal: AbortSignal.timeout(1200),
        });
        if (res.ok) {
          const rows = await res.json();
          if (Array.isArray(rows)) {
            return rows.map((r: any) => ({
              id: r.id,
              clientOrderId: r.client_order_id,
              accountId: r.account_id,
              ownerRef: r.owner_ref,
              broker: r.broker,
              strategyType: r.strategy_type,
              symbol: r.symbol,
              underlyingSymbol: r.symbol,
              optionSymbol: r.option_symbol,
              occSymbol: r.option_symbol,
              orderAction: r.order_action,
              contractsCount: r.contracts_count,
              strikeCents: Number(r.strike_cents),
              limitPriceCents: r.limit_price_cents != null ? Number(r.limit_price_cents) : null,
              orderType: r.order_type,
              requiredCollateralCents: Number(r.required_collateral_cents || 0),
              status: r.status,
              brokerOrderId: r.broker_order_id,
              filledQuantity: r.filled_quantity || 0,
              filledAvgPriceCents: r.filled_avg_price_cents,
              lastErrorMessage: r.last_error_message,
              createdAt: r.created_at,
              updatedAt: r.updated_at,
            }));
          }
        }
      } catch (e) { if (scope) throw e; }
    }
    if (scope) throw new Error('ORDER_STORE_UNAVAILABLE');

    return list;
  }

  /**
   * Agrega una nueva cuenta de broker a la identidad del usuario en la BD activa (D02).
   */
  public async addBrokerAccount(params: {
    email: string;
    datastore: 'POSTGRES_SUPABASE' | 'MONGODB';
    broker: 'ALPACA' | 'WEBULL' | 'IBKR';
    accountNumber: string;
    alias: string;
    environment?: string;
    totalCashUSD?: number;
    apiKey?: string;
    secretKey?: string;
  }): Promise<{ success: boolean; account?: BrokerAccountItem; message: string }> {
    if (isReservedAccountNumber(params.accountNumber)) {
      return { success: false, message: `El prefijo ${DEMO_ACCOUNT_PREFIX} está reservado para cuentas demo: indica el número real de tu cuenta de broker.` };
    }
    if (!isStore(params.datastore)) return { success: false, message: 'Almacén no válido.' };
    const environment = params.environment || 'PAPER';
    if (environment !== 'PAPER') return { success: false, message: 'Solo se permiten cuentas PAPER.' };
    const brokerCode: 'ALPACA' | 'WEBULL' | 'IBKR' = params.broker.includes('ALPACA')
      ? 'ALPACA'
      : params.broker.includes('WEBULL')
      ? 'WEBULL'
      : 'IBKR';
    const brokerFormatted: 'ALPACA_PAPER' | 'WEBULL_PAPER' | 'IBKR_GATEWAY' =
      brokerCode === 'ALPACA' ? 'ALPACA_PAPER' : brokerCode === 'WEBULL' ? 'WEBULL_PAPER' : 'IBKR_GATEWAY';

    let finalCashUSD = params.totalCashUSD ?? 0; // sin saldo por defecto inventado
    let finalAccountNumber = params.accountNumber;
    let detectedOptionsLevel = 0; // desconocido hasta que lo informe el broker

    // Autoconsulta del saldo real y número de cuenta oficial si es Alpaca y trae credenciales
    if (brokerCode === 'ALPACA' && params.apiKey && params.secretKey) {
      try {
        const alpRes = await fetch('https://paper-api.alpaca.markets/v2/account', {
          headers: {
            'APCA-API-KEY-ID': params.apiKey.trim(),
            'APCA-API-SECRET-KEY': params.secretKey.trim(),
          },
        });
        if (alpRes.ok) {
          const alpData = (await alpRes.json()) as any;
          if (alpData.cash) finalCashUSD = parseFloat(alpData.cash);
          if (alpData.account_number) finalAccountNumber = alpData.account_number;
          if (alpData.options_approved_level || alpData.options_trading_level) {
            detectedOptionsLevel = parseInt(alpData.options_approved_level ?? alpData.options_trading_level, 10);
          }
        }
      } catch (err: any) {
        console.warn('Alpaca balance auto-query fallback:', safeDiagnostic(err));
      }
    }

    // Autoconsulta si es Webull Sandbox
    if (brokerCode === 'WEBULL' && params.apiKey && params.secretKey) {
      try {
        const { WebullSandboxService } = await import('../adapters/brokers/webull/webullSandboxService.js');
        const webullRes = await WebullSandboxService.getInstance().detectAccount(params.apiKey, params.secretKey);
        if (webullRes.verified) {
          finalCashUSD = webullRes.totalCashUSD;
          if (!finalAccountNumber || finalAccountNumber.includes('ACC-')) {
            finalAccountNumber = webullRes.accountNumber;
          }
        }
      } catch (err: any) {
        console.warn('Webull sandbox auto-query fallback:', safeDiagnostic(err));
      }
    }

    const totalCashUSD = finalCashUSD;
    const totalCashCents = Math.round(totalCashUSD * 100);
    const newId = crypto.randomUUID();

    if (params.datastore === 'POSTGRES_SUPABASE') {
      const supaUrl = this.getSupabaseUrl();
      const supaKey = this.getSupabaseKey();
      if (!supaUrl || !supaKey) {
        return { success: false, message: 'Supabase no configurado en servidor.' };
      }

      try {
        if (params.apiKey && this.vault().keyId === 'none') {
          return { success: false, message: 'Custodia de credenciales no configurada en el servidor: la cuenta no se guardó.' };
        }
        const userRes = await fetch(`${supaUrl}/f2a_users?email=eq.${encodeURIComponent(params.email)}&select=id,global_user_id`, {
          headers: { 'apikey': supaKey, 'Authorization': `Bearer ${supaKey}` },
        });
        const users = await userRes.json();
        if (!users?.[0]) {
          return { success: false, message: 'Usuario no encontrado en PostgreSQL / Supabase.' };
        }
        const userId = users[0].id;
        const globalUserId = users[0].global_user_id;

        const accPayload: Record<string, unknown> = {
          id: newId,
          user_id: userId,
          global_user_id: globalUserId,
          broker: brokerCode,
          account_number: finalAccountNumber,
          alias: params.alias,
          environment,
          total_cash_cents: totalCashCents,
        };
        let accRes = await fetch(`${supaUrl}/f2a_broker_accounts`, {
          method: 'POST',
          headers: {
            'apikey': supaKey,
            'Authorization': `Bearer ${supaKey}`,
            'Content-Type': 'application/json',
            'Prefer': 'return=representation',
          },
          body: JSON.stringify({ ...accPayload, options_level: detectedOptionsLevel }),
        });

        if (!accRes.ok && accRes.status === 400) {
          accRes = await fetch(`${supaUrl}/f2a_broker_accounts`, {
            method: 'POST',
            headers: {
              'apikey': supaKey,
              'Authorization': `Bearer ${supaKey}`,
              'Content-Type': 'application/json',
              'Prefer': 'return=representation',
            },
            body: JSON.stringify(accPayload),
          });
        }

        if (!accRes.ok) {
          return { success: false, message: 'Error guardando cuenta en Supabase.' };
        }

        if (params.apiKey) {
          const cipherPayload = this.vault().seal({ apiKey: params.apiKey, secretKey: params.secretKey || '' }, newId);

          await fetch(`${supaUrl}/f2a_broker_credentials`, {
            method: 'POST',
            headers: {
              'apikey': supaKey,
              'Authorization': `Bearer ${supaKey}`,
              'Content-Type': 'application/json',
            },
            body: JSON.stringify({
              broker_account_id: newId,
              encrypted_payload: cipherPayload,
              key_id: this.vault().keyId,
              status: 'ACTIVE',
            }),
          });
        }

        const account: BrokerAccountItem = {
          id: newId,
          broker: brokerFormatted,
          accountNumber: finalAccountNumber,
          alias: params.alias,
          environment,
          totalCashUSD,
          optionsLevel: detectedOptionsLevel,
        };

        return { success: true, account, message: 'Cuenta de broker asociada exitosamente en PostgreSQL / Supabase.' };
      } catch (err: any) {
        return { success: false, message: PUBLIC_PERSISTENCE_ERROR };
      }
    } else {
      const mongoDb = await this.getMongoDb();
      if (!mongoDb) {
        return { success: false, message: 'MongoDB Atlas no disponible.' };
      }
      if (params.apiKey && this.vault().keyId === 'none') {
        return { success: false, message: 'Custodia de credenciales no configurada en el servidor: la cuenta no se guardó.' };
      }

      try {
        const newAcc: BrokerAccountItem = {
          id: newId,
          broker: brokerFormatted,
          accountNumber: finalAccountNumber,
          alias: params.alias,
          environment,
          totalCashUSD,
          optionsLevel: detectedOptionsLevel,
        };

        await mongoDb.collection('users').updateOne(
          { email: params.email },
          {
            $push: {
              brokerAccounts: {
                ...newAcc,
                hasCredentials: !!params.apiKey,
                createdAt: new Date(),
              } as any,
            },
          }
        );

        if (params.apiKey) {
          await mongoDb.collection('brokerCredentials').updateOne(
            { accountId: newId },
            { $set: { accountId: newId, payload: this.vault().seal({ apiKey: params.apiKey, secretKey: params.secretKey || '' }, newId), keyId: this.vault().keyId, status: 'ACTIVE', updatedAt: new Date() } },
            { upsert: true }
          );
        }

        return { success: true, account: newAcc, message: 'Cuenta de broker asociada exitosamente en MongoDB Atlas.' };
      } catch (err: any) {
        return { success: false, message: PUBLIC_PERSISTENCE_ERROR };
      }
    }
  }

  /**
   * Elimina una cuenta de broker de la identidad del usuario (D02).
   */
  public async deleteBrokerAccount(params: {
    email: string;
    accountId: string;
    datastore: 'POSTGRES_SUPABASE' | 'MONGODB';
  }): Promise<{ success: boolean; message: string }> {
    if (!isStore(params.datastore)) return { success: false, message: 'Almacén no válido.' };
    if (params.datastore === 'POSTGRES_SUPABASE') {
      const supaUrl = this.getSupabaseUrl();
      const supaKey = this.getSupabaseKey();
      if (supaUrl && supaKey) {
        try {
          // Solo cuentas del usuario autenticado: nunca se borra por id/número a ciegas.
          const owned = await this.findOwnedSupabaseAccount(params.email, params.accountId);
          if (!owned) return { success: false, message: 'Cuenta no encontrada para este usuario.' };
          const res = await fetch(
            `${supaUrl}/f2a_broker_accounts?id=eq.${encodeURIComponent(owned.id)}&user_id=eq.${encodeURIComponent(owned.userId)}`,
            {
              method: 'DELETE',
              headers: { 'apikey': supaKey, 'Authorization': `Bearer ${supaKey}` },
            }
          );
          return { success: res.ok, message: res.ok ? 'Cuenta eliminada en PostgreSQL.' : 'No se pudo eliminar la cuenta.' };
        } catch (err: any) {
          return { success: false, message: PUBLIC_PERSISTENCE_ERROR };
        }
      }
    } else {
      const mongoDb = await this.getMongoDb();
      if (mongoDb) {
        try {
          await mongoDb.collection('users').updateOne(
            { email: params.email },
            {
              $pull: {
                brokerAccounts: {
                  $or: [
                    { id: params.accountId },
                    { accountNumber: params.accountId },
                  ],
                },
              } as any,
            }
          );
          await mongoDb.collection('brokerCredentials').deleteMany({ accountId: params.accountId });
          return { success: true, message: 'Cuenta eliminada en MongoDB Atlas.' };
        } catch (err: any) {
          return { success: false, message: PUBLIC_PERSISTENCE_ERROR };
        }
      }
    }
    return { success: false, message: 'Almacén no disponible.' };
  }

  private vault() {
    return createCredentialVault(this.runtimeSettings.get('CREDENTIAL_ENCRYPTION_KEY'));
  }

  /** Cuenta de Supabase que pertenece al usuario (por id o número de cuenta); null si no es suya. */
  private async findOwnedSupabaseAccount(email: string, accountId: string, exactId = false): Promise<{ id: string; userId: string; broker: string; accountNumber: string } | null> {
    const supaUrl = this.getSupabaseUrl();
    const supaKey = this.getSupabaseKey();
    if (!supaUrl || !supaKey) return null;
    const res = await fetch(`${supaUrl}/f2a_users?email=eq.${encodeURIComponent(email)}&select=id,f2a_broker_accounts(id,broker,account_number)`, {
      headers: { 'apikey': supaKey, 'Authorization': `Bearer ${supaKey}` },
    });
    if (!res.ok) return null;
    const rows: any = await res.json();
    const user = rows?.[0];
    const acc = user?.f2a_broker_accounts?.find((a: any) => a.id === accountId || (!exactId && a.account_number === accountId));
    return acc ? { id: String(acc.id), userId: String(user.id), broker: String(acc.broker), accountNumber: String(acc.account_number) } : null;
  }

  /**
   * Lectura de UNA cuenta propia por titular y almacén (solo lectura, un solo almacén, sin respaldo en el otro).
   * `ownerRef` = principal.email verificado (igualdad exacta); la cuenta se localiza SOLO por `id` exacto, nunca por número.
   * No lee ni devuelve credenciales: estas siguen saliendo de `resolveAccountCredentials` con el mismo titular, almacén e id.
   * Una caída del almacén es STORE_UNAVAILABLE, nunca «no es tuya».
   */
  public async getOwnedAccount(params: { ownerRef: string; datastore: OwnedAccountDatastore; accountId: string }): Promise<OwnedAccountResult> {
    try {
      const { ownerRef, datastore, accountId } = (params ?? {}) as Partial<typeof params>;
      if (!isStore(datastore)) return ownedReject('STORE_UNAVAILABLE');
      if (!ownedInput(ownerRef, 320) || !ownedInput(accountId, 128)) return ownedReject('ACCOUNT_NOT_OWNED');
      if (datastore === 'POSTGRES_SUPABASE') {
        const supaUrl = this.getSupabaseUrl();
        const supaKey = this.getSupabaseKey();
        if (!supaUrl || !supaKey) return ownedReject('STORE_UNAVAILABLE');
        // getSupabaseUrl() already returns the PostgREST base (`<origin>/rest/v1` on Supabase, the origin on local PostgREST).
        const res = await fetch(`${supaUrl}/f2a_users?email=eq.${encodeURIComponent(ownerRef)}&select=id,email,f2a_broker_accounts(id,broker,account_number,environment,is_active)`, {
          headers: { 'apikey': supaKey, 'Authorization': `Bearer ${supaKey}` },
          signal: AbortSignal.timeout(3000),
        });
        if (!res.ok) return ownedReject('STORE_UNAVAILABLE');
        const rows: unknown = await res.json();
        if (!Array.isArray(rows)) return ownedReject('STORE_UNAVAILABLE');
        if (rows.length !== 1 || rows[0]?.email !== ownerRef) return ownedReject('ACCOUNT_NOT_OWNED');
        return this.toOwnedAccount(rows[0].f2a_broker_accounts, accountId, datastore, (a) => ({
          broker: a.broker, accountNumber: a.account_number, environment: a.environment, active: a.is_active === true,
        }));
      }
      const mongoDb = await this.getMongoDb();
      if (!mongoDb) return ownedReject('STORE_UNAVAILABLE');
      const user = await mongoDb.collection('users').findOne({ email: ownerRef });
      if (!user || user.email !== ownerRef) return ownedReject('ACCOUNT_NOT_OWNED');
      // El modelo Mongo de la aplicación no guarda `isActive` (el borrado es físico): ausente = activa; false o no booleano = no elegible.
      return this.toOwnedAccount(user.brokerAccounts, accountId, datastore, (a) => ({
        broker: a.broker, accountNumber: a.accountNumber, environment: a.environment, active: a.isActive === undefined ? true : a.isActive === true,
      }));
    } catch (err: unknown) {
      console.warn('No se pudo leer la cuenta propia:', safeDiagnostic(err));
      return ownedReject('STORE_UNAVAILABLE');
    }
  }

  /** Búsqueda por id exacto y elegibilidad estricta; el resultado se construye campo a campo (sin spread del registro). */
  private toOwnedAccount(
    accounts: unknown, accountId: string, datastore: OwnedAccountDatastore,
    pick: (a: any) => { broker: unknown; accountNumber: unknown; environment: unknown; active: boolean },
  ): OwnedAccountResult {
    const list = Array.isArray(accounts) ? accounts : [];
    const hits = list.filter((a: any) => a && typeof a.id === 'string' && a.id.length > 0 && a.id === accountId);
    if (hits.length === 0) return ownedReject('ACCOUNT_NOT_OWNED');
    if (hits.length > 1) return ownedReject('ACCOUNT_NOT_ELIGIBLE');
    const f = pick(hits[0]);
    const broker = typeof f.broker === 'string' && Object.hasOwn(OWNED_BROKERS, f.broker) ? OWNED_BROKERS[f.broker] : undefined;
    if (!broker || f.environment !== 'PAPER' || !f.active || !ownedInput(f.accountNumber, 100) || isDemoAccountNumber(f.accountNumber) || isReservedAccountNumber(f.accountNumber)) return ownedReject('ACCOUNT_NOT_ELIGIBLE');
    return { ok: true, account: Object.freeze({ id: accountId, broker, accountNumber: f.accountNumber, environment: 'PAPER' as const, isActive: true as const, datastore }) } as OwnedAccountResult;
  }

  /**
   * Credenciales de una cuenta de OPERACIÓN: primero titularidad Y elegibilidad (`getOwnedAccount`: PAPER, activa, no demo, id exacto)
   * y solo entonces `resolveAccountCredentials` con el id de esa cuenta. Es la ÚNICA vía que deben usar los consumidores de operación
   * (órdenes, verificación, modo aislado): `resolveAccountCredentials` valida titularidad pero no elegibilidad (OAR-08: no cambia).
   * Hacia afuera, una cuenta no elegible es indistinguible de una ajena (`ACCOUNT_NOT_OWNED`), sin oráculo de existencia.
   */
  public async resolveEligibleAccountCredentials(params: { email: string; accountId: string; datastore: OwnedAccountDatastore }): ReturnType<DualDatabaseManager['resolveAccountCredentials']> {
    const owned = await this.getOwnedAccount({ ownerRef: params?.email, datastore: params?.datastore, accountId: params?.accountId });
    if (!owned.ok) return { ok: false, reason: owned.reason === 'STORE_UNAVAILABLE' ? 'STORE_UNAVAILABLE' : 'ACCOUNT_NOT_OWNED' };
    return this.resolveAccountCredentials({ email: params.email, accountId: owned.account.id, datastore: params.datastore }, true);
  }

  /**
   * Resuelve las credenciales de UNA cuenta, solo si pertenece al usuario autenticado. Nunca cae a las
   * credenciales de otra cuenta ni a las generales de mercado. Devuelve motivo explícito si no puede.
   */
  public async resolveAccountCredentials(params: {
    email: string;
    accountId: string;
    datastore: 'POSTGRES_SUPABASE' | 'MONGODB';
  }, exactId = false): Promise<
    | { ok: true; accountId: string; accountNumber: string; broker: string; credentials: BrokerSecret }
    | { ok: false; reason: 'ACCOUNT_NOT_OWNED' | 'CREDENTIALS_NOT_STORED' | 'VAULT_UNAVAILABLE' | 'STORE_UNAVAILABLE' }
  > {
    if (!isStore(params.datastore)) return { ok: false, reason: 'STORE_UNAVAILABLE' };
    try {
      const vault = this.vault();
      if (params.datastore === 'POSTGRES_SUPABASE') {
        const supaUrl = this.getSupabaseUrl();
        const supaKey = this.getSupabaseKey();
        if (!supaUrl || !supaKey) return { ok: false, reason: 'STORE_UNAVAILABLE' };
        const owned = await this.findOwnedSupabaseAccount(params.email, params.accountId, exactId);
        if (!owned) return { ok: false, reason: 'ACCOUNT_NOT_OWNED' };
        const res = await fetch(`${supaUrl}/f2a_broker_credentials?broker_account_id=eq.${encodeURIComponent(owned.id)}&status=eq.ACTIVE&select=encrypted_payload&limit=1`, {
          headers: { 'apikey': supaKey, 'Authorization': `Bearer ${supaKey}` },
        });
        if (!res.ok) return { ok: false, reason: 'STORE_UNAVAILABLE' };
        const row: any = ((await res.json()) as any[])?.[0];
        if (!row?.encrypted_payload) return { ok: false, reason: 'CREDENTIALS_NOT_STORED' };
        const opened = vault.open(String(row.encrypted_payload), owned.id);
        // Migración perezosa: un base64 heredado se vuelve a guardar cifrado (si hay clave).
        if (opened.legacy && vault.keyId !== 'none') {
          await fetch(`${supaUrl}/f2a_broker_credentials?broker_account_id=eq.${encodeURIComponent(owned.id)}`, {
            method: 'PATCH',
            headers: { 'apikey': supaKey, 'Authorization': `Bearer ${supaKey}`, 'Content-Type': 'application/json' },
            body: JSON.stringify({ encrypted_payload: vault.seal(opened.secret, owned.id), key_id: vault.keyId }),
          }).catch(() => undefined);
        }
        return { ok: true, accountId: owned.id, accountNumber: owned.accountNumber, broker: owned.broker, credentials: opened.secret };
      }
      const mongoDb = await this.getMongoDb();
      if (!mongoDb) return { ok: false, reason: 'STORE_UNAVAILABLE' };
      const user = await mongoDb.collection('users').findOne({ email: params.email });
      const acc = (user?.brokerAccounts as any[] | undefined)?.find((a) => a.id === params.accountId || (!exactId && a.accountNumber === params.accountId));
      if (!acc) return { ok: false, reason: 'ACCOUNT_NOT_OWNED' };
      const id = String(acc.id ?? acc.accountNumber);
      const doc = await mongoDb.collection('brokerCredentials').findOne({ accountId: id, status: 'ACTIVE' });
      if (!doc?.payload) return { ok: false, reason: 'CREDENTIALS_NOT_STORED' };
      return { ok: true, accountId: id, accountNumber: String(acc.accountNumber), broker: String(acc.broker), credentials: vault.open(String(doc.payload), id).secret };
    } catch (err: unknown) {
      return { ok: false, reason: err instanceof VaultError ? 'VAULT_UNAVAILABLE' : 'STORE_UNAVAILABLE' };
    }
  }

  /** Última verificación de la cuenta (registro separado de identidad, canal y credenciales). */
  public async saveAccountVerification(params: { accountId: string; datastore: 'POSTGRES_SUPABASE' | 'MONGODB'; record: object }): Promise<boolean> {
    if (!isStore(params.datastore)) return false;
    try {
      if (params.datastore === 'POSTGRES_SUPABASE') {
        const supaUrl = this.getSupabaseUrl();
        const supaKey = this.getSupabaseKey();
        if (!supaUrl || !supaKey) return false;
        const res = await fetch(`${supaUrl}/f2a_broker_account_verifications?on_conflict=broker_account_id`, {
          method: 'POST',
          headers: { 'apikey': supaKey, 'Authorization': `Bearer ${supaKey}`, 'Content-Type': 'application/json', 'Prefer': 'resolution=merge-duplicates' },
          body: JSON.stringify({ broker_account_id: params.accountId, record: params.record, verified_at: (params.record as { verifiedAt?: string }).verifiedAt }),
        });
        if (res.ok && (params.record as any)?.status === 'VERIFIED') {
          const verifiedAt = (params.record as any).verifiedAt || new Date().toISOString();
          const cashCents = (params.record as any).balances?.cashCents ?? 0;
          void fetch(`${supaUrl}/f2a_broker_accounts?id=eq.${encodeURIComponent(params.accountId)}`, {
            method: 'PATCH',
            headers: { 'apikey': supaKey, 'Authorization': `Bearer ${supaKey}`, 'Content-Type': 'application/json' },
            body: JSON.stringify({ total_cash_cents: cashCents, verified_at: verifiedAt, cash_source: 'BROKER' }),
          }).catch(() => {});
        }
        return res.ok;
      }
      const db = await this.getMongoDb();
      if (!db) return false;
      await db.collection('brokerVerifications').updateOne({ accountId: params.accountId }, { $set: { accountId: params.accountId, record: params.record } }, { upsert: true });
      if ((params.record as any)?.status === 'VERIFIED') {
        const verifiedAt = (params.record as any).verifiedAt || new Date().toISOString();
        const cashUSD = ((params.record as any).balances?.cashCents ?? 0) / 100;
        const updateDoc = {
          $set: {
            'brokerAccounts.$.totalCashUSD': cashUSD,
            'brokerAccounts.$.cashSource': 'BROKER',
            'brokerAccounts.$.verifiedAt': verifiedAt,
            'brokerAccounts.$.hasCredentials': true,
          }
        };
        const resById = await db.collection('users').updateOne({ 'brokerAccounts.id': params.accountId }, updateDoc).catch(() => null);
        if (!resById || resById.matchedCount === 0) {
          await db.collection('users').updateOne({ 'brokerAccounts.accountNumber': params.accountId }, updateDoc).catch(() => null);
        }
      }
      return true;
    } catch { return false; }
  }

  public async getAccountVerification(params: { email: string; accountId: string; datastore: 'POSTGRES_SUPABASE' | 'MONGODB' }): Promise<any | null> {
    if (!isStore(params.datastore)) return null;
    try {
      if (params.datastore === 'POSTGRES_SUPABASE') {
        const supaUrl = this.getSupabaseUrl();
        const supaKey = this.getSupabaseKey();
        const owned = supaUrl && supaKey ? await this.findOwnedSupabaseAccount(params.email, params.accountId) : null;
        if (!supaUrl || !supaKey || !owned) return null;
        const res = await fetch(`${supaUrl}/f2a_broker_account_verifications?broker_account_id=eq.${encodeURIComponent(owned.id)}&select=record&limit=1`, {
          headers: { 'apikey': supaKey, 'Authorization': `Bearer ${supaKey}` },
        });
        return res.ok ? (((await res.json()) as any[])?.[0]?.record ?? null) : null;
      }
      const db = await this.getMongoDb();
      if (!db) return null;
      const user = await db.collection('users').findOne({ email: params.email });
      const acc = (user?.brokerAccounts as any[] | undefined)?.find((a) => a.id === params.accountId || a.accountNumber === params.accountId);
      if (!acc) return null;
      return (await db.collection('brokerVerifications').findOne({ accountId: String(acc.id ?? acc.accountNumber) }))?.record ?? null;
    } catch { return null; }
  }

  /**
   * Limpia las cuentas demo de un usuario FALLANDO CERRADO. Solo borra una cuenta si (a) su número es EXACTAMENTE uno de los
   * tres que la siembra explícita genera para ese correo y (b) no tiene credenciales guardadas (PostgreSQL:
   * `f2a_broker_credentials`; MongoDB: colección `brokerCredentials`, que es la fuente real, además del indicador
   * `hasCredentials`). Todo lo demás (otras `ACC-*`, históricas, ambiguas) se conserva y se informa. Si no se puede leer el
   * estado no se borra nada; un almacén no válido no cae en el otro. Devuelve los números realmente eliminados.
   */
  public async clearDefaultBrokerAccounts(params: {
    email: string;
    datastore: 'POSTGRES_SUPABASE' | 'MONGODB';
  }): Promise<{ success: boolean; message: string; removed?: string[] }> {
    const mine = new Set([demoAccountNumbersFor(params.email).ALP, demoAccountNumbersFor(params.email).WEB, demoAccountNumbersFor(params.email).IBKR]);
    const outcome = (store: string, removed: string[], kept: number) => ({
      success: true,
      removed,
      message: `Cuentas demo eliminadas de ${store}: ${removed.length}.` + (kept > 0 ? ` Se conservaron ${kept} cuenta(s) ACC-* que no son demos cargadas por ti o tienen credenciales.` : ''),
    });
    if (params.datastore === 'POSTGRES_SUPABASE') {
      const supaUrl = this.getSupabaseUrl();
      const supaKey = this.getSupabaseKey();
      if (supaUrl && supaKey) {
        try {
          const headers = { 'apikey': supaKey, 'Authorization': `Bearer ${supaKey}` };
          const userRes = await fetch(`${supaUrl}/f2a_users?email=eq.${encodeURIComponent(params.email)}&select=id`, { headers });
          if (!userRes.ok) return { success: false, message: PUBLIC_PERSISTENCE_ERROR };
          const users = await userRes.json();
          if (!users?.[0]?.id) return { success: false, message: 'Usuario no registrado en este almacén.' };
          const userId = users[0].id;
          const accRes = await fetch(`${supaUrl}/f2a_broker_accounts?user_id=eq.${encodeURIComponent(userId)}&account_number=like.ACC-*&select=id,account_number`, { headers });
          const accs = await accRes.json();
          if (!accRes.ok || !Array.isArray(accs)) return { success: false, message: PUBLIC_PERSISTENCE_ERROR };
          if (accs.length === 0) return outcome('PostgreSQL', [], 0);
          const ids = accs.map((x: any) => String(x.id));
          const credRes = await fetch(`${supaUrl}/f2a_broker_credentials?broker_account_id=in.(${ids.map(encodeURIComponent).join(',')})&select=broker_account_id`, { headers });
          const creds = await credRes.json();
          if (!credRes.ok || !Array.isArray(creds)) return { success: false, message: PUBLIC_PERSISTENCE_ERROR }; // no se sabe: no se borra
          const withCreds = new Set(creds.map((c: any) => String(c.broker_account_id)));
          const removable = accs.filter((x: any) => mine.has(String(x.account_number)) && !withCreds.has(String(x.id)));
          if (removable.length > 0) {
            const del = await fetch(`${supaUrl}/f2a_broker_accounts?user_id=eq.${encodeURIComponent(userId)}&id=in.(${removable.map((x: any) => encodeURIComponent(String(x.id))).join(',')})`, { method: 'DELETE', headers });
            if (!del.ok) return { success: false, message: PUBLIC_PERSISTENCE_ERROR };
          }
          return outcome('PostgreSQL', removable.map((x: any) => String(x.account_number)), accs.length - removable.length);
        } catch (err: any) {
          return { success: false, message: PUBLIC_PERSISTENCE_ERROR };
        }
      }
    } else if (params.datastore === 'MONGODB') {
      const mongoDb = await this.getMongoDb();
      if (mongoDb) {
        try {
          const users = mongoDb.collection('users');
          const doc: any = await users.findOne({ email: params.email });
          if (!doc) return { success: false, message: 'Usuario no registrado en este almacén.' };
          const reserved = (doc.brokerAccounts ?? []).filter((a: any) => String(a.accountNumber ?? '').startsWith(DEMO_ACCOUNT_PREFIX));
          const candidates = reserved.filter((a: any) => mine.has(String(a.accountNumber)) && a.hasCredentials !== true && a.id);
          // Fuente real de credenciales: colección brokerCredentials (cualquier estado). Un error aquí aborta sin borrar.
          const credDocs: any[] = candidates.length > 0
            ? await mongoDb.collection('brokerCredentials').find({ accountId: { $in: candidates.map((a: any) => a.id) } }).toArray()
            : [];
          const withCreds = new Set(credDocs.map((c: any) => String(c.accountId)));
          const removable = candidates.filter((a: any) => !withCreds.has(String(a.id)));
          if (removable.length > 0) {
            await users.updateOne(
              { email: params.email },
              { $pull: { brokerAccounts: { id: { $in: removable.map((a: any) => a.id) }, accountNumber: { $in: removable.map((a: any) => a.accountNumber) } } } as any }
            );
          }
          return outcome('MongoDB Atlas', removable.map((a: any) => String(a.accountNumber)), reserved.length - removable.length);
        } catch (err: any) {
          return { success: false, message: PUBLIC_PERSISTENCE_ERROR };
        }
      }
    } else {
      return { success: false, message: 'Almacén no válido.' };
    }
    return { success: false, message: 'Almacén no disponible.' };
  }

  /**
   * Siembra cuentas de DEMOSTRACIÓN EDUCATIVA solo si el usuario lo solicita explícitamente (opt-in), únicamente en el
   * almacén indicado y sin tocar el otro. Es idempotente por número de cuenta y NUNCA sobrescribe ni elimina cuentas ya
   * vinculadas; devuelve el inventario completo de ese almacén (cuentas existentes + demos).
   */
  public async seedDemoBrokerAccounts(params: {
    email: string;
    datastore: 'POSTGRES_SUPABASE' | 'MONGODB';
  }): Promise<{ success: boolean; accounts: BrokerAccountItem[]; message: string }> {
    if (!isStore(params.datastore)) return { success: false, accounts: [], message: 'Almacén no válido.' };
    // Los números de cuenta son únicos por (broker, número): un sufijo derivado del correo evita colisiones entre usuarios.
    const nums = demoAccountNumbersFor(params.email);
    const userSuffix = nums.suffix;
    const demoAccounts: BrokerAccountItem[] = [
      { id: `act-alpaca-${userSuffix}`, broker: 'ALPACA_PAPER', accountNumber: nums.ALP, alias: 'Alpaca Paper (Demo)', environment: 'PAPER', totalCashUSD: 100000, cashSource: 'DEFAULT', provenance: DEMO_PROVENANCE },
      { id: `act-webull-${userSuffix}`, broker: 'WEBULL_PAPER', accountNumber: nums.WEB, alias: 'Webull Paper (Demo)', environment: 'PAPER', totalCashUSD: 100000, cashSource: 'DEFAULT', provenance: DEMO_PROVENANCE },
      { id: `act-ibkr-${userSuffix}`, broker: 'IBKR_GATEWAY', accountNumber: nums.IBKR, alias: 'IBKR Gateway (Demo)', environment: 'PAPER', totalCashUSD: 1000000, cashSource: 'DEFAULT', provenance: DEMO_PROVENANCE },
    ];

    if (params.datastore === 'POSTGRES_SUPABASE') {
      const supaUrl = this.getSupabaseUrl();
      const supaKey = this.getSupabaseKey();
      if (supaUrl && supaKey) {
        try {
          const headers = { 'apikey': supaKey, 'Authorization': `Bearer ${supaKey}` };
          const userRes = await fetch(`${supaUrl}/f2a_users?email=eq.${encodeURIComponent(params.email)}&select=id,global_user_id`, { headers });
          const users = await userRes.json();
          if (userRes.ok && users?.[0]?.id) {
            const userId = users[0].id;
            for (const acc of demoAccounts) {
              const ins = await fetch(`${supaUrl}/f2a_broker_accounts?on_conflict=broker,account_number`, {
                method: 'POST',
                headers: { ...headers, 'Content-Type': 'application/json', 'Prefer': 'return=minimal,resolution=ignore-duplicates' },
                body: JSON.stringify({
                  user_id: userId,
                  global_user_id: users[0].global_user_id,
                  broker: acc.broker.replace('_PAPER', '').replace('_GATEWAY', ''),
                  account_number: acc.accountNumber,
                  alias: acc.alias,
                  environment: 'PAPER',
                  total_cash_cents: acc.totalCashUSD * 100,
                  reserved_collateral_cents: 0,
                  is_active: true,
                }),
              });
              if (!ins.ok) return { success: false, accounts: [], message: PUBLIC_PERSISTENCE_ERROR };
            }
            // Inventario real del almacén (ids de la base; las cuentas ya vinculadas se conservan intactas).
            const accounts = await this.getUserBrokerAccounts(params.email, 'POSTGRES_SUPABASE');
            return { success: true, accounts, message: 'Cuentas demo educativas cargadas en PostgreSQL.' };
          }
          if (userRes.ok) return { success: false, accounts: [], message: 'Usuario no registrado en este almacén.' };
        } catch (err: any) {
          return { success: false, accounts: [], message: PUBLIC_PERSISTENCE_ERROR };
        }
      }
    } else {
      const mongoDb = await this.getMongoDb();
      if (mongoDb) {
        try {
          const users = mongoDb.collection('users');
          if (!(await users.findOne({ email: params.email }))) return { success: false, accounts: [], message: 'Usuario no registrado en este almacén.' };
          for (const acc of demoAccounts) {
            // Agrega solo si esa cuenta no existe: no reemplaza el arreglo ni toca las cuentas vinculadas.
            await users.updateOne(
              { email: params.email, 'brokerAccounts.accountNumber': { $ne: acc.accountNumber } },
              { $push: { brokerAccounts: acc } as any }
            );
          }
          const accounts = await this.getUserBrokerAccounts(params.email, 'MONGODB');
          return { success: true, accounts, message: 'Cuentas demo educativas cargadas en MongoDB.' };
        } catch (err: any) {
          return { success: false, accounts: [], message: PUBLIC_PERSISTENCE_ERROR };
        }
      }
    }
    return { success: false, accounts: [], message: 'Almacén no disponible.' };
  }

  /**
   * Consulta un catálogo horizontal de la colección/tabla 'catalogs'.
   */
  private async loadSupabaseCatalogs(key?: string): Promise<any[]> {
    const url = this.getSupabaseUrl();
    const secret = this.getSupabaseKey();
    if (!url || !secret) throw new Error(PUBLIC_PERSISTENCE_ERROR);
    const headers = { apikey: secret, Authorization: `Bearer ${secret}` };
    try {
      const filter = key === undefined
        ? '&active=eq.true'
        : `&key=eq.${encodeURIComponent(key)}`;
      const response = await fetch(
        `${url}/catalogs?select=*&deleted_at=is.null${filter}&order=sequence.asc`,
        { headers }
      );
      if (!response.ok) throw new Error('CATALOG_READ_FAILED');
      const catalogs: unknown = await response.json();
      if (!Array.isArray(catalogs)) throw new Error('INVALID_CATALOG_RESPONSE');
      if (catalogs.length === 0) return [];

      const ids = catalogs.map((c: any) => String(c.id));
      const valuesResponse = await fetch(
        `${url}/catalog_values?select=*&deleted_at=is.null&catalog_id=in.(${ids.map(encodeURIComponent).join(',')})&order=sequence.asc`,
        { headers }
      );
      if (!valuesResponse.ok) throw new Error('CATALOG_VALUES_READ_FAILED');
      const values: unknown = await valuesResponse.json();
      if (!Array.isArray(values)) throw new Error('INVALID_CATALOG_VALUES_RESPONSE');
      return catalogs.map((catalog: any) => ({
        id: catalog.id,
        key: catalog.key,
        label: catalog.label,
        description: catalog.description,
        collection: catalog.collection,
        section: catalog.section,
        sequence: catalog.sequence,
        imageUrl: catalog.image_url,
        route: catalog.route,
        active: catalog.active,
        createdAt: catalog.created_at == null ? catalog.created_at : new Date(catalog.created_at).toISOString(),
        updatedAt: catalog.updated_at == null ? catalog.updated_at : new Date(catalog.updated_at).toISOString(),
        values: values
          .filter((v: any) => v.catalog_id === catalog.id)
          .map((v: any) => ({
            id: v.id,
            parentId: v.parent_id,
            code: v.code,
            value: v.value,
            alias: v.alias,
            sequence: v.sequence,
            imageUrl: v.image_url,
            description: v.description,
            active: v.active,
          })),
      }));
    } catch (err: unknown) {
      console.warn('Error leyendo catálogos Supabase:', safeDiagnostic(err));
      throw new Error(PUBLIC_PERSISTENCE_ERROR);
    }
  }

  public async getCatalogByKey(key: string, datastore: 'POSTGRES_SUPABASE' | 'MONGODB'): Promise<any> {
    if (datastore === 'POSTGRES_SUPABASE') {
      return (await this.loadSupabaseCatalogs(key))[0] ?? null;
    }
    if (datastore === 'MONGODB') {
      const db = await this.getMongoDb();
      if (!db) throw new Error(PUBLIC_PERSISTENCE_ERROR);
      try {
        const doc = await db.collection('catalogs').findOne({ key, deletedAt: null });
        if (!doc) return null;
        const { _id, deletedAt, ...rest } = doc;
        return { ...rest, id: String(doc.id ?? _id),
          createdAt: doc.createdAt == null ? doc.createdAt : new Date(doc.createdAt).toISOString(), updatedAt: doc.updatedAt == null ? doc.updatedAt : new Date(doc.updatedAt).toISOString(),
          values: (doc.values ?? []).filter((v: any) => v.deletedAt == null).map(({ deletedAt: removed, ...value }: any) => value).sort((a: any,b: any)=>a.sequence-b.sequence) };
      } catch (err: unknown) {
        console.warn('Error leyendo catálogo MongoDB:', safeDiagnostic(err));
        throw new Error(PUBLIC_PERSISTENCE_ERROR);
      }
    }
    throw new Error(PUBLIC_PERSISTENCE_ERROR);
  }

  public async getAllCatalogs(datastore: 'POSTGRES_SUPABASE' | 'MONGODB'): Promise<any[]> {
    if (datastore === 'POSTGRES_SUPABASE') return this.loadSupabaseCatalogs();
    if (datastore === 'MONGODB') {
      const db = await this.getMongoDb();
      if (!db) throw new Error(PUBLIC_PERSISTENCE_ERROR);
      try {
        const docs = await db.collection('catalogs').find({ active: true, deletedAt: null }).sort({sequence:1}).toArray();
        return docs.map(doc => {
          const { _id, deletedAt, ...rest } = doc;
          return { ...rest, id: String(doc.id ?? _id),
            createdAt: doc.createdAt == null ? doc.createdAt : new Date(doc.createdAt).toISOString(), updatedAt: doc.updatedAt == null ? doc.updatedAt : new Date(doc.updatedAt).toISOString(),
            values: (doc.values ?? []).filter((v: any) => v.deletedAt == null).map(({ deletedAt: removed, ...value }: any) => value).sort((a: any,b: any)=>a.sequence-b.sequence) };
        });
      } catch (err: unknown) {
        console.warn('Error listando catálogos MongoDB:', safeDiagnostic(err));
        throw new Error(PUBLIC_PERSISTENCE_ERROR);
      }
    }
    throw new Error(PUBLIC_PERSISTENCE_ERROR);
  }
}

// SEC-1: toda excepción que escape de un método de instancia se vuelve constante.
sanitizeThrownErrors(DualDatabaseManager.prototype, ['hashPassword']);
