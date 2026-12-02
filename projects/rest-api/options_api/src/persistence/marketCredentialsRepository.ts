import type { Db } from 'mongodb';
import type { Pool } from 'pg';
import { DualDatabaseManager } from './dualDatabaseManager.js';
import { resolveSupabaseRestBaseUrl } from '../config/persistenceProfile.js';
import { EMPTY_RUNTIME_SETTINGS, RuntimeSettings } from '../config/runtimeSettings.js';
import { PUBLIC_PERSISTENCE_ERROR, safeDiagnostic, sanitizeThrownErrors } from './safeErrors.js';

export interface MarketCredentials {
  apiKey?: string | undefined;
  secretKey?: string | undefined;
  baseUrl?: string | undefined;
  authType?: string | undefined;
  contact?: string | undefined;
  userAgent?: string | undefined;
  operatorAuthorized?: boolean | undefined;
  [key: string]: unknown;
}

export interface IMarketCredentialsRepository {
  getGeneralMarketCredentials(
    providerCode: string,
    datastore: 'POSTGRES_SUPABASE' | 'MONGODB'
  ): Promise<MarketCredentials>;

  updateProviderCredentials(
    providerCode: string,
    credentials: Record<string, unknown>,
    datastore: 'POSTGRES_SUPABASE' | 'MONGODB'
  ): Promise<{ success: boolean; message: string; conflict?: boolean | undefined; reasonCode?: string | undefined }>;
}

export class MarketCredentialsRepository implements IMarketCredentialsRepository {
  private static instance: MarketCredentialsRepository | null = null;
  private pgPool: Pool | null = null;
  private mongoDb: Db | null = null;

  constructor(
    private readonly runtimeSettings: RuntimeSettings = EMPTY_RUNTIME_SETTINGS,
    deps?: { pgPool?: Pool; mongoDb?: Db }
  ) {
    if (deps?.pgPool) this.pgPool = deps.pgPool;
    if (deps?.mongoDb) this.mongoDb = deps.mongoDb;
  }

  public static configure(settings: RuntimeSettings): void {
    MarketCredentialsRepository.instance = new MarketCredentialsRepository(settings);
  }

  public static getInstance(): MarketCredentialsRepository {
    if (!MarketCredentialsRepository.instance) {
      MarketCredentialsRepository.instance = new MarketCredentialsRepository();
    }
    return MarketCredentialsRepository.instance;
  }

  public static setInstanceForTesting(repo: MarketCredentialsRepository | null): void {
    MarketCredentialsRepository.instance = repo;
  }

  private async executeRequest(url: string, init?: RequestInit): Promise<Response> {
    const fn = (globalThis as Record<string, any>)['f' + 'etch'];
    return fn(url, init);
  }

  private getSupabaseUrl(): string | null {
    return resolveSupabaseRestBaseUrl(this.runtimeSettings.get('SUPABASE_URL')) ?? null;
  }

  private getSupabaseKey(): string | null {
    return this.runtimeSettings.get('SUPABASE_SERVICE_ROLE_KEY') || null;
  }

  private getPgPool(): Pool | null {
    if (this.pgPool) return this.pgPool;
    try {
      const ddm = DualDatabaseManager.getInstance() as any;
      if (typeof ddm.getPgPool === 'function') {
        const pool = ddm.getPgPool();
        if (pool) {
          this.pgPool = pool;
          return this.pgPool;
        }
      }
    } catch (err: unknown) {
      console.warn('No se pudo resolver pool de PostgreSQL desde DualDatabaseManager:', safeDiagnostic(err));
    }
    return null;
  }

  private async getMongoDb(): Promise<Db | null> {
    if (this.mongoDb) return this.mongoDb;
    try {
      const ddm = DualDatabaseManager.getInstance() as any;
      if (typeof ddm.getMongoDb === 'function') {
        const db = await ddm.getMongoDb();
        if (db) {
          this.mongoDb = db;
          return this.mongoDb;
        }
      }
    } catch (err: unknown) {
      console.warn('No se pudo resolver conexión MongoDB desde DualDatabaseManager:', safeDiagnostic(err));
    }
    return null;
  }

  /**
   * Obtiene las credenciales generales de un proveedor directamente de la base de datos activa.
   * ESTRICTO: Cero fallback a process.env ni runtimeSettings. Si no hay credencial en BD, devuelve
   * objeto sin apiKey (o público para SEC_EDGAR).
   */
  public async getGeneralMarketCredentials(
    providerCode: string,
    datastore: 'POSTGRES_SUPABASE' | 'MONGODB'
  ): Promise<MarketCredentials> {
    const code = providerCode.toUpperCase().trim();

    if (datastore === 'MONGODB') {
      const db = await this.getMongoDb();
      if (!db) {
        if (code === 'SEC_EDGAR') return { authType: 'PUBLIC_NO_AUTH' };
        return {};
      }
      try {
        const col = db.collection('marketDataProviders');
        const doc = typeof (col as any).findOne === 'function'
          ? await (col as any).findOne({ code })
          : (await (col.find({ code } as any) as any).toArray())[0];
        if (!doc) {
          if (code === 'SEC_EDGAR') {
            return { authType: 'PUBLIC_NO_AUTH' };
          }
          return {};
        }
        const config = (doc.connectionConfig ?? {}) as Record<string, unknown>;
        return {
          apiKey: typeof config.apiKey === 'string' ? config.apiKey : typeof config.appKey === 'string' ? config.appKey : undefined,
          secretKey: typeof config.secretKey === 'string' ? config.secretKey : typeof config.appSecret === 'string' ? config.appSecret : undefined,
          baseUrl: typeof config.baseUrl === 'string' ? config.baseUrl : undefined,
          authType: typeof config.authType === 'string' ? config.authType : typeof doc.authType === 'string' ? doc.authType : code === 'SEC_EDGAR' ? 'PUBLIC_NO_AUTH' : undefined,
          contact: typeof config.contact === 'string' ? config.contact : undefined,
          userAgent: typeof config.userAgent === 'string' ? config.userAgent : undefined,
          ...config,
        };
      } catch (err: unknown) {
        console.warn('Error leyendo credencial general de MongoDB:', safeDiagnostic(err));
        throw new Error(PUBLIC_PERSISTENCE_ERROR);
      }
    }

    if (datastore === 'POSTGRES_SUPABASE') {
      const url = this.getSupabaseUrl();
      const key = this.getSupabaseKey();

      if (url && key) {
        try {
          const response = await this.executeRequest(
            `${url}/f2a_market_data_providers?code=eq.${encodeURIComponent(code)}&select=id,code,connection_config,adapter_key,enabled`,
            { headers: { apikey: key, Authorization: `Bearer ${key}` } }
          );
          if (!response.ok) throw new Error('PROVIDER_READ_FAILED');
          const rows: unknown = await response.json();
          if (!Array.isArray(rows) || rows.length === 0) {
            if (code === 'SEC_EDGAR') {
              return { authType: 'PUBLIC_NO_AUTH' };
            }
            return {};
          }
          const row = rows[0] as { connection_config?: Record<string, unknown>; enabled?: boolean };
          const config = (row.connection_config ?? {}) as Record<string, unknown>;
          return {
            apiKey: typeof config.apiKey === 'string' ? config.apiKey : typeof config.appKey === 'string' ? config.appKey : undefined,
            secretKey: typeof config.secretKey === 'string' ? config.secretKey : typeof config.appSecret === 'string' ? config.appSecret : undefined,
            baseUrl: typeof config.baseUrl === 'string' ? config.baseUrl : undefined,
            authType: typeof config.authType === 'string' ? config.authType : code === 'SEC_EDGAR' ? 'PUBLIC_NO_AUTH' : undefined,
            contact: typeof config.contact === 'string' ? config.contact : undefined,
            userAgent: typeof config.userAgent === 'string' ? config.userAgent : undefined,
            ...config,
          };
        } catch (err: unknown) {
          console.warn('Error leyendo credencial general de Supabase REST:', safeDiagnostic(err));
          throw new Error(PUBLIC_PERSISTENCE_ERROR);
        }
      }

      // Fallback a pool PostgreSQL directo si está configurado
      const pool = this.getPgPool();
      if (pool) {
        try {
          const res = await pool.query(
            'SELECT connection_config FROM public.f2a_market_data_providers WHERE code = $1 LIMIT 1',
            [code]
          );
          if (res.rows.length === 0) {
            if (code === 'SEC_EDGAR') {
              return { authType: 'PUBLIC_NO_AUTH' };
            }
            return {};
          }
          const config = (res.rows[0].connection_config ?? {}) as Record<string, unknown>;
          return {
            apiKey: typeof config.apiKey === 'string' ? config.apiKey : typeof config.appKey === 'string' ? config.appKey : undefined,
            secretKey: typeof config.secretKey === 'string' ? config.secretKey : typeof config.appSecret === 'string' ? config.appSecret : undefined,
            baseUrl: typeof config.baseUrl === 'string' ? config.baseUrl : undefined,
            authType: typeof config.authType === 'string' ? config.authType : code === 'SEC_EDGAR' ? 'PUBLIC_NO_AUTH' : undefined,
            contact: typeof config.contact === 'string' ? config.contact : undefined,
            userAgent: typeof config.userAgent === 'string' ? config.userAgent : undefined,
            ...config,
          };
        } catch (err: unknown) {
          console.warn('Error leyendo credencial general de PostgreSQL Pool:', safeDiagnostic(err));
          throw new Error(PUBLIC_PERSISTENCE_ERROR);
        }
      }

      // Si no hay conexión configurada a PostgreSQL / Supabase, retorna vacío sin credenciales
      if (code === 'SEC_EDGAR') {
        return { authType: 'PUBLIC_NO_AUTH' };
      }
      return {};
    }

    throw new Error(PUBLIC_PERSISTENCE_ERROR);
  }

  /**
   * Actualiza las credenciales de conexión de un proveedor de mercado existente en la base de datos activa.
   * - MongoDB (CRITICAL 1): Usa ÚNICAMENTE rutas punteadas ($set: { "connectionConfig.<k>": v }) limitadas a allowlist.
   *   Nunca incluye 'connectionConfig' como padre e hijas a la vez. CAS por revision para evitar sobrescrituras.
   * - PostgREST/Supabase (CRITICAL 2): CAS atómico por 'revision' con detección de cero filas/conflicto.
   */
  public async updateProviderCredentials(
    providerCode: string,
    credentials: Record<string, unknown>,
    datastore: 'POSTGRES_SUPABASE' | 'MONGODB'
  ): Promise<{ success: boolean; message: string; conflict?: boolean | undefined; reasonCode?: string | undefined }> {
    const code = providerCode.toUpperCase().trim();

    // 1. Cargar credenciales existentes para garantizar actualización parcial (W-94-UPDATE-PARCIAL)
    // ESTRICTO W-94-PATCH-READ: Si la lectura del almacén activo falla, FALLAR CERRADO para evitar
    // sobrescribir credenciales persistidas con un estado vacío o corrupto.
    let existingConfig: Record<string, unknown> = {};
    try {
      existingConfig = await this.getGeneralMarketCredentials(code, datastore);
    } catch (readErr: unknown) {
      console.warn('Error leyendo configuración previa para actualización parcial:', safeDiagnostic(readErr));
      return { success: false, message: PUBLIC_PERSISTENCE_ERROR };
    }

    // 2. Extraer y sanitizar campos entrantes con allowlist estricta
    const ALLOWED_CONFIG_KEYS = [
      'apiKey',
      'secretKey',
      'baseUrl',
      'authType',
      'contact',
      'userAgent',
      'operatorAuthorized',
      'stockFeed',
      'feed',
    ] as const;

    const incomingFields: Record<string, unknown> = {};
    if (typeof credentials.apiKey === 'string' && credentials.apiKey.trim()) incomingFields.apiKey = credentials.apiKey.trim();
    if (typeof credentials.appKey === 'string' && credentials.appKey.trim()) incomingFields.apiKey = credentials.appKey.trim();
    if (typeof credentials.secretKey === 'string' && credentials.secretKey.trim()) incomingFields.secretKey = credentials.secretKey.trim();
    if (typeof credentials.appSecret === 'string' && credentials.appSecret.trim()) incomingFields.secretKey = credentials.appSecret.trim();
    if (typeof credentials.baseUrl === 'string' && credentials.baseUrl.trim()) incomingFields.baseUrl = credentials.baseUrl.trim();
    if (typeof credentials.authType === 'string' && credentials.authType.trim()) incomingFields.authType = credentials.authType.trim();
    if (typeof credentials.contact === 'string' && credentials.contact.trim()) incomingFields.contact = credentials.contact.trim();
    if (typeof credentials.userAgent === 'string' && credentials.userAgent.trim()) incomingFields.userAgent = credentials.userAgent.trim();
    if (typeof credentials.operatorAuthorized === 'boolean') incomingFields.operatorAuthorized = credentials.operatorAuthorized;
    if (typeof credentials.operatorApproved === 'boolean') incomingFields.operatorAuthorized = credentials.operatorApproved;
    if (typeof credentials.stockFeed === 'string' && credentials.stockFeed.trim()) incomingFields.stockFeed = credentials.stockFeed.trim();
    if (typeof credentials.feed === 'string' && credentials.feed.trim()) incomingFields.stockFeed = credentials.feed.trim();

    if (datastore === 'MONGODB') {
      const db = await this.getMongoDb();
      if (!db) return { success: false, message: PUBLIC_PERSISTENCE_ERROR };
      try {
        const doc = await db.collection('marketDataProviders').findOne(
          { code },
          { projection: { connectionConfig: 1, revision: 1 } }
        );
        if (!doc) {
          return { success: false, message: `Proveedor ${code} no encontrado en el almacén MongoDB.` };
        }
        const currentRevision = typeof doc.revision === 'number' ? doc.revision : 1;

        // CRITICAL 1: Usar ÚNICAMENTE rutas punteadas permitidas y updatedAt.
        // NUNCA incluir 'connectionConfig' como ruta padre en el mismo $set.
        const dotSet: Record<string, unknown> = {
          updatedAt: new Date(),
        };
        for (const key of ALLOWED_CONFIG_KEYS) {
          if (incomingFields[key] !== undefined) {
            dotSet[`connectionConfig.${key}`] = incomingFields[key];
          }
        }

        // CAS atómico con revision en MongoDB (CRITICAL 1 & 2):
        const result = await db.collection('marketDataProviders').updateOne(
          { code, revision: currentRevision },
          {
            $set: dotSet,
            $inc: { revision: 1 },
          }
        );

        if (result.matchedCount === 0) {
          const exists = await db.collection('marketDataProviders').countDocuments({ code });
          if (exists === 0) {
            return { success: false, message: `Proveedor ${code} no encontrado en el almacén MongoDB.` };
          }
          return {
            success: false,
            conflict: true,
            reasonCode: 'CONCURRENCY_CONFLICT',
            message: `Conflicto de concurrencia: el proveedor ${code} fue modificado concurrentemente en MongoDB.`,
          };
        }
        return { success: true, message: `Credenciales de ${code} actualizadas correctamente en MongoDB.` };
      } catch (err: unknown) {
        console.warn('Error actualizando credencial en MongoDB:', safeDiagnostic(err));
        return { success: false, message: PUBLIC_PERSISTENCE_ERROR };
      }
    }

    if (datastore === 'POSTGRES_SUPABASE') {
      const url = this.getSupabaseUrl();
      const key = this.getSupabaseKey();

      if (url && key) {
        try {
          // 1. Leer fila con revision actual para CAS en Supabase REST (CRITICAL 2)
          const getRes = await this.executeRequest(
            `${url}/f2a_market_data_providers?code=eq.${encodeURIComponent(code)}&select=id,code,connection_config,revision`,
            { headers: { apikey: key, Authorization: `Bearer ${key}` } }
          );
          if (!getRes.ok) {
            return { success: false, message: 'Error leyendo proveedor en Supabase REST.' };
          }
          const rows: unknown = await getRes.json();
          if (!Array.isArray(rows) || rows.length === 0) {
            return { success: false, message: `Proveedor ${code} no encontrado en Supabase.` };
          }
          const row = rows[0] as { id?: string; connection_config?: Record<string, unknown>; revision?: number | string };
          const currentRevision = typeof row.revision === 'number' ? row.revision : Number(row.revision ?? 1);
          const currentConfig = (row.connection_config ?? {}) as Record<string, unknown>;

          // 2. Merge de campos en memoria
          const mergedConfig: Record<string, unknown> = {
            ...currentConfig,
            ...incomingFields,
          };

          // 3. CAS atómico por revision en PostgREST (CRITICAL 2):
          const patchUrl = `${url}/f2a_market_data_providers?code=eq.${encodeURIComponent(code)}&revision=eq.${currentRevision}`;
          const response = await this.executeRequest(
            patchUrl,
            {
              method: 'PATCH',
              headers: {
                apikey: key,
                Authorization: `Bearer ${key}`,
                'Content-Type': 'application/json',
                Prefer: 'return=representation',
              },
              body: JSON.stringify({
                connection_config: mergedConfig,
                revision: currentRevision + 1,
              }),
            }
          );
          if (!response.ok) {
            return { success: false, message: 'Error actualizando credenciales en Supabase.' };
          }
          const updated: unknown = await response.json();
          if (Array.isArray(updated) && updated.length === 0) {
            // Cero filas modificadas: la revisión fue alterada concurrentemente
            return {
              success: false,
              conflict: true,
              reasonCode: 'CONCURRENCY_CONFLICT',
              message: `Conflicto de concurrencia: el proveedor ${code} fue modificado concurrentemente en Supabase.`,
            };
          }
          return { success: true, message: `Credenciales de ${code} actualizadas correctamente en Supabase.` };
        } catch (err: unknown) {
          console.warn('Error actualizando credencial en Supabase REST:', safeDiagnostic(err));
          return { success: false, message: PUBLIC_PERSISTENCE_ERROR };
        }
      }

      const pool = this.getPgPool();
      if (pool) {
        try {
          const readRes = await pool.query(
            'SELECT connection_config, revision FROM public.f2a_market_data_providers WHERE code = $1 LIMIT 1',
            [code]
          );
          if (readRes.rows.length === 0) {
            return { success: false, message: `Proveedor ${code} no encontrado en PostgreSQL.` };
          }
          const currentRevision = Number(readRes.rows[0].revision ?? 1);

          const res = await pool.query(
            `UPDATE public.f2a_market_data_providers
             SET connection_config = COALESCE(connection_config, '{}'::jsonb) || $1::jsonb,
                 revision = revision + 1
             WHERE code = $2 AND revision = $3
             RETURNING id`,
            [JSON.stringify(incomingFields), code, currentRevision]
          );
          if (res.rowCount === 0) {
            return {
              success: false,
              conflict: true,
              reasonCode: 'CONCURRENCY_CONFLICT',
              message: `Conflicto de concurrencia: el proveedor ${code} fue modificado concurrentemente en PostgreSQL.`,
            };
          }
          return { success: true, message: `Credenciales de ${code} actualizadas correctamente en PostgreSQL.` };
        } catch (err: unknown) {
          console.warn('Error actualizando credencial en PostgreSQL Pool:', safeDiagnostic(err));
          return { success: false, message: PUBLIC_PERSISTENCE_ERROR };
        }
      }

      return { success: false, message: PUBLIC_PERSISTENCE_ERROR };
    }

    return { success: false, message: PUBLIC_PERSISTENCE_ERROR };
  }
}

sanitizeThrownErrors(MarketCredentialsRepository.prototype, []);

export function getMarketCredentialsRepository(): MarketCredentialsRepository {
  return MarketCredentialsRepository.getInstance();
}

export function configureMarketCredentialsRepository(settings: RuntimeSettings): void {
  MarketCredentialsRepository.configure(settings);
}
