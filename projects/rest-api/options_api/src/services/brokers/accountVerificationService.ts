import type { BrokerAdapterPort, BrokerCredentials } from '@sixseven/contracts';

// Verificación de una cuenta de broker con una operación de SOLO LECTURA (getAccount): comprueba la conexión,
// confirma que la identidad devuelta por el broker es la cuenta guardada y trae saldo y poder de compra.
// Guardar una cuenta NO implica conexión activa: solo un registro VERIFIED la acredita. No transmite órdenes.

export type VerificationReason =
  | 'ACCOUNT_NOT_OWNED' | 'CREDENTIALS_NOT_STORED' | 'VAULT_UNAVAILABLE' | 'STORE_UNAVAILABLE'
  | 'IBKR_CHANNEL_REQUIRED' | 'BROKER_NOT_SUPPORTED'
  | 'AUTH_REJECTED' | 'UNREACHABLE' | 'INVALID_RESPONSE' | 'IDENTITY_MISMATCH' | 'VERIFICATION_FAILED';

export interface VerificationRecord {
  accountId: string;
  broker: 'ALPACA' | 'WEBULL' | 'IBKR';
  channel: 'TWS' | 'GATEWAY' | null;
  status: 'VERIFIED' | 'FAILED';
  reasonCode?: VerificationReason;
  identityConfirmed: boolean;
  brokerAccountNumber?: string;
  balances?: { currency: string; cashCents: number; buyingPowerCents: number };
  verifiedAt: string;
  /** Qué operación acredita el registro; `doubles` solo en pruebas locales. */
  proof: { source: 'BROKER_READ_ONLY' | 'TEST_DOUBLE'; operation: 'getAccount' };
}

export interface AccountVerificationPersistence {
  resolveAccountCredentials(p: { email: string; accountId: string; datastore: 'POSTGRES_SUPABASE' | 'MONGODB' }): Promise<
    | { ok: true; accountId: string; accountNumber: string; broker: string; credentials: { apiKey: string; secretKey: string } }
    | { ok: false; reason: 'ACCOUNT_NOT_OWNED' | 'CREDENTIALS_NOT_STORED' | 'VAULT_UNAVAILABLE' | 'STORE_UNAVAILABLE' }
  >;
  saveAccountVerification(p: { accountId: string; datastore: 'POSTGRES_SUPABASE' | 'MONGODB'; record: VerificationRecord }): Promise<boolean>;
  getAccountVerification(p: { email: string; accountId: string; datastore: 'POSTGRES_SUPABASE' | 'MONGODB' }): Promise<VerificationRecord | null>;
}

export interface AccountVerificationOptions {
  persistence: AccountVerificationPersistence;
  adapters: Readonly<Record<'ALPACA' | 'WEBULL' | 'IBKR', BrokerAdapterPort>>;
  now?: () => Date;
  proofSource?: 'BROKER_READ_ONLY' | 'TEST_DOUBLE';
  /** Se invoca tras una verificación VERIFIED (p. ej. para promover el saldo a BROKER en el libro de efectivo). */
  onVerified?: (record: VerificationRecord) => Promise<void>;
}

function normalizeBroker(raw: string): 'ALPACA' | 'WEBULL' | 'IBKR' | null {
  const u = raw.toUpperCase();
  return u.includes('ALPACA') ? 'ALPACA' : u.includes('WEBULL') ? 'WEBULL' : u.includes('IBKR') ? 'IBKR' : null;
}

/** Clasifica sin copiar el texto del error (podría contener datos del broker o secretos). */
export function classifyVerificationError(err: unknown): VerificationReason {
  const code = (err as { code?: unknown })?.code;
  if (code === 'IBKR_CHANNEL_REQUIRED') return 'IBKR_CHANNEL_REQUIRED';
  const m = String((err as Error)?.message ?? err);
  if (/\((401|403)\)/.test(m)) return 'AUTH_REJECTED';
  if (/respuesta incompleta/i.test(m)) return 'INVALID_RESPONSE';
  if (/ECONNREFUSED|ENOTFOUND|EAI_AGAIN|ETIMEDOUT|fetch failed|timeout|aborted|CONFIGURATION_INCOMPLETE|NOT_SENT/i.test(m)) return 'UNREACHABLE';
  return 'VERIFICATION_FAILED';
}

export class AccountVerificationService {
  constructor(private readonly o: AccountVerificationOptions) {}

  async verify(p: { email: string; accountId: string; datastore: 'POSTGRES_SUPABASE' | 'MONGODB'; channel?: 'TWS' | 'GATEWAY' }): Promise<VerificationRecord | { status: 'FAILED'; reasonCode: VerificationReason }> {
    const resolved = await this.o.persistence.resolveAccountCredentials({ email: p.email, accountId: p.accountId, datastore: p.datastore });
    if (!resolved.ok) return { status: 'FAILED', reasonCode: resolved.reason };
    const broker = normalizeBroker(resolved.broker);
    if (!broker) return { status: 'FAILED', reasonCode: 'BROKER_NOT_SUPPORTED' };
    // El canal IBKR lo elige el usuario en cada verificación; no se infiere.
    if (broker === 'IBKR' && !p.channel) return { status: 'FAILED', reasonCode: 'IBKR_CHANNEL_REQUIRED' };

    const base = {
      accountId: resolved.accountId, broker, channel: broker === 'IBKR' ? (p.channel ?? null) : null,
      verifiedAt: (this.o.now?.() ?? new Date()).toISOString(),
      proof: { source: this.o.proofSource ?? 'BROKER_READ_ONLY', operation: 'getAccount' as const },
    };
    const credentials: BrokerCredentials = {
      apiKey: resolved.credentials.apiKey, secretKey: resolved.credentials.secretKey, paper: true,
      ...(broker === 'IBKR' && p.channel ? { ibkrChannel: p.channel } : {}),
      // La cuenta guardada identifica a quién se lee (en TWS, `apiKey` es el host de la pantalla, no la cuenta).
      ...(broker === 'IBKR' || broker === 'WEBULL' ? { accountNumber: resolved.accountNumber } : {}),
    } as BrokerCredentials;

    let record: VerificationRecord;
    try {
      const snap = await this.o.adapters[broker].getAccount(credentials);
      const confirmed = snap.accountNumber.trim().toUpperCase() === resolved.accountNumber.trim().toUpperCase();
      record = confirmed
        ? { ...base, status: 'VERIFIED', identityConfirmed: true, brokerAccountNumber: snap.accountNumber,
            balances: { currency: snap.currency, cashCents: snap.cashCents, buyingPowerCents: snap.buyingPowerCents } }
        : { ...base, status: 'FAILED', reasonCode: 'IDENTITY_MISMATCH', identityConfirmed: false };
    } catch (err) {
      record = { ...base, status: 'FAILED', reasonCode: classifyVerificationError(err), identityConfirmed: false };
    }
    // Se guarda también el fallo: una verificación anterior exitosa no debe seguir mostrándose como vigente.
    await this.o.persistence.saveAccountVerification({ accountId: resolved.accountId, datastore: p.datastore, record }).catch(() => false);
    if (record.status === 'VERIFIED') await this.o.onVerified?.(record).catch(() => undefined);
    return record;
  }

  async last(p: { email: string; accountId: string; datastore: 'POSTGRES_SUPABASE' | 'MONGODB' }): Promise<VerificationRecord | null> {
    return this.o.persistence.getAccountVerification(p);
  }
}
