import { MongoClient } from 'mongodb';
import type { LifecycleResource } from '../config/lifecycle.js';
import { resolveSupabaseRestUrl } from '../config/persistenceProfile.js';
import type { RuntimeSettingKey } from '../config/runtimeSettings.js';
import { MongoOrderJournal, PostgresOrderJournal, parseJournalMode } from '../journal/index.js';
import type { Datastore, OrderJournalPort } from '../journal/index.js';

// ISO-12: puertos durables REALES del journal por almacén, solo en modo aislado.
// Vive FUERA del grafo aislado (OJP-13): lo invoca bootstrapV2.ts. No ejecuta DDL: el esquema lo comprueba `ready()` de cada puerto.

type MongoDbLike = ConstructorParameters<typeof MongoOrderJournal>[0]['db'];
/** Superficie mínima del cliente que usa la composición (doble en pruebas). */
export interface MongoClientLike { db(name: string): MongoDbLike & object; close(): Promise<void> }

export interface ComposeJournalPortsInput {
  mode: string | undefined;
  settings: { get(key: RuntimeSettingKey): string | undefined };
  /** Almacenes que ya traen puerto inyectado (pruebas): no se construye el real. */
  skip?: ReadonlySet<Datastore>;
  deps?: {
    createMongoClient?: (uri: string) => MongoClientLike;
    fetchFn?: typeof fetch;
  };
}
export interface ComposedJournalPorts { ports: Partial<Record<Datastore, OrderJournalPort>>; resources: LifecycleResource[] }

const DEFAULT_MONGO_DATABASE = 'Inversions';

const defaultMongoClient = (uri: string): MongoClientLike =>
  new MongoClient(uri, { serverSelectionTimeoutMS: 2000, connectTimeoutMS: 2000, socketTimeoutMS: 5000, maxPoolSize: 5, appName: 'sixseven-journal' }) as unknown as MongoClientLike;

export function composeJournalPorts(input: ComposeJournalPortsInput): ComposedJournalPorts {
  const ports: Partial<Record<Datastore, OrderJournalPort>> = {};
  const resources: LifecycleResource[] = [];
  if (parseJournalMode(input.mode) !== 'isolated') return { ports, resources };

  if (!input.skip?.has('POSTGRES_SUPABASE')) {
    const restBase = resolveSupabaseRestUrl(input.settings.get('SUPABASE_URL'));
    const apiKey = input.settings.get('SUPABASE_SERVICE_ROLE_KEY');
    // Sin URL válida o sin clave no hay puerto: el almacén responde 503 (sin respaldo en memoria ni en el otro almacén).
    if (restBase && apiKey) {
      try {
        ports.POSTGRES_SUPABASE = new PostgresOrderJournal({ restBaseUrl: `${restBase}/rest/v1`, apiKey, ...(input.deps?.fetchFn ? { http: input.deps.fetchFn } : {}) });
      } catch { /* almacén no disponible: sin puerto → 503; el mensaje no se propaga (podría contener la URL o la clave) */ }
    }
  }

  if (!input.skip?.has('MONGODB')) {
    const uri = input.settings.get('MONGODB_URI');
    if (uri) {
      // W-1: un fallo de composición de Mongo (URI inválida, driver) deja SOLO a Mongo sin puerto (503); no aborta el arranque ni afecta a PostgreSQL.
      let client: MongoClientLike | undefined;
      try {
        // Cliente PROPIO de la composición (nunca el del gestor). El driver conecta de forma perezosa: nada de red aquí.
        client = (input.deps?.createMongoClient ?? defaultMongoClient)(uri);
        const db = client.db(input.settings.get('MONGODB_DATABASE') || DEFAULT_MONGO_DATABASE);
        // Al journal solo llega la superficie que ya exige su tipo, nunca el Db ni el cliente.
        const surface = { collection: db.collection.bind(db), listCollections: db.listCollections.bind(db) } as unknown as MongoDbLike;
        const port = new MongoOrderJournal({ db: surface });
        const owned = client;
        let closed = false;
        ports.MONGODB = port;
        resources.push({
          get isOpen() { return !closed; },
          async close() {
            if (closed) return;
            closed = true;
            try { await owned.close(); } catch { /* sin registrar: el error podría contener la URI */ }
          },
        });
      } catch {
        // El mensaje del driver puede contener la URI: se descarta. Si el cliente llegó a crearse, se libera sin propagar.
        delete ports.MONGODB;
        void Promise.resolve().then(() => client?.close()).catch(() => undefined);
      }
    }
  }
  return { ports, resources };
}
