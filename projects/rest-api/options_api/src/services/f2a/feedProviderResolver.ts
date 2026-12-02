import { getMarketCredentialsRepository, type IMarketCredentialsRepository, type MarketCredentials } from '../../persistence/marketCredentialsRepository.js';
import type { FeedCapability, FeedProviderPort, ProviderResolution } from './coreFeeds.js';

// Puente hacia el catálogo GLOBAL de proveedores de mercado: preferencia activa
// por capacidad + credenciales generales exclusivas de la base de datos activa.
export interface CatalogReader {
  getMarketCapabilities(datastore: 'POSTGRES_SUPABASE' | 'MONGODB'): Promise<Array<{ capability: string; activeProviderCode: string; supportedProviders: Array<{ code: string }> }>>;
  getGeneralMarketCredentials?(code: string, datastore: 'POSTGRES_SUPABASE' | 'MONGODB'): Promise<MarketCredentials>;
}

/**
 * Resuelve el proveedor activo y sus credenciales EXCLUSIVAMENTE desde la BD activa.
 * ESTRICTO (D05 / S-94-LEGACY): Sin fallback a SERVER_TOKEN ni variables de entorno.
 */
export function createCatalogFeedResolver(
  db: CatalogReader,
  _settingsOrRepo?: unknown,
  credentialsRepo?: IMarketCredentialsRepository
): FeedProviderPort {
  const repo: IMarketCredentialsRepository =
    credentialsRepo ??
    ((_settingsOrRepo && typeof (_settingsOrRepo as any).getGeneralMarketCredentials === 'function')
      ? (_settingsOrRepo as IMarketCredentialsRepository)
      : getMarketCredentialsRepository());

  return {
    async resolve(capability: FeedCapability, datastore): Promise<ProviderResolution> {
      let code = '';
      try {
        const config = (await db.getMarketCapabilities(datastore)).find((c) => c.capability === capability);
        // Un default obsoleto no habilita proveedores deshabilitados, ausentes o incompatibles.
        code = config?.supportedProviders.some((p) => p.code === config.activeProviderCode) ? config.activeProviderCode : '';
      } catch {
        return { ok: false, reason: 'STORE_UNAVAILABLE' };
      }
      if (!code) return { ok: false, reason: 'NOT_CONFIGURED' };

      try {
        // Consultar credenciales desde el repositorio o el lector de catálogo provisto.
        // ESTRICTO C-94-D05-LEGACY: No invocar getGeneralMarketCredentials en DualDatabaseManager,
        // ya que este último implementa fallbacks heredados a variables de entorno.
        let creds: MarketCredentials = {};
        const isDDM = (db as any)?.constructor?.name === 'DualDatabaseManager' || typeof (db as any)?.loginUser === 'function';
        if (credentialsRepo && typeof credentialsRepo.getGeneralMarketCredentials === 'function') {
          creds = await credentialsRepo.getGeneralMarketCredentials(code, datastore);
        } else if (!isDDM && typeof db.getGeneralMarketCredentials === 'function') {
          creds = await db.getGeneralMarketCredentials(code, datastore);
        } else if (typeof repo?.getGeneralMarketCredentials === 'function') {
          creds = await repo.getGeneralMarketCredentials(code, datastore);
        }

        const credentials: Record<string, unknown> = {
          apiKey: creds.apiKey,
          secretKey: creds.secretKey,
        };
        if (creds.baseUrl !== undefined) credentials.baseUrl = creds.baseUrl;
        if (creds.contact !== undefined) credentials.contact = creds.contact;
        if (creds.userAgent !== undefined) credentials.userAgent = creds.userAgent;
        if (creds.operatorAuthorized !== undefined) credentials.operatorAuthorized = creds.operatorAuthorized === true;

        // Cero fallback a SERVER_TOKEN ni RuntimeSettings
        return {
          ok: true,
          providerCode: code,
          credentials,
        };
      } catch {
        return { ok: false, reason: 'STORE_UNAVAILABLE' };
      }
    },
  };
}
