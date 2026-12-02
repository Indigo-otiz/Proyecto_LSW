import { createCipheriv, createDecipheriv, createHash, randomBytes } from 'node:crypto';

// Custodia mínima de credenciales de broker por cuenta: AES-256-GCM con clave del servidor.
// Formato: `v1.<iv>.<tag>.<cifrado>` (base64url). El base64 anterior solo se LEE (legacy) para
// poder migrarlo; nunca se vuelve a escribir. Sin clave configurada no se guarda nada (falla cerrado).
export interface BrokerSecret { apiKey: string; secretKey: string }
export class VaultError extends Error {
  constructor(readonly code: 'VAULT_KEY_MISSING' | 'VAULT_PAYLOAD_INVALID') { super(code); }
}
export interface CredentialVault {
  readonly keyId: string;
  seal(secret: BrokerSecret, accountId: string): string;
  open(payload: string, accountId: string): { secret: BrokerSecret; legacy: boolean };
}

function derive(material: string): Buffer { return createHash('sha256').update(material, 'utf8').digest(); }
const b64 = (b: Buffer) => b.toString('base64url');

export function createCredentialVault(keyMaterial: string | undefined): CredentialVault {
  const key = keyMaterial && keyMaterial.length >= 16 ? derive(keyMaterial) : undefined;
  const keyId = key ? `v1-${createHash('sha256').update(key).digest('hex').slice(0, 8)}` : 'none';
  return {
    keyId,
    // El id de cuenta va como dato autenticado: un cifrado copiado a otra cuenta no abre.
    seal(secret, accountId) {
      if (!key) throw new VaultError('VAULT_KEY_MISSING');
      const iv = randomBytes(12);
      const c = createCipheriv('aes-256-gcm', key, iv);
      c.setAAD(Buffer.from(accountId, 'utf8'));
      const body = Buffer.concat([c.update(JSON.stringify(secret), 'utf8'), c.final()]);
      return ['v1', b64(iv), b64(c.getAuthTag()), b64(body)].join('.');
    },
    open(payload, accountId) {
      try {
        if (payload.startsWith('v1.')) {
          if (!key) throw new VaultError('VAULT_KEY_MISSING');
          const [, iv, tag, body] = payload.split('.') as [string, string, string, string];
          const d = createDecipheriv('aes-256-gcm', key, Buffer.from(iv, 'base64url'));
          d.setAAD(Buffer.from(accountId, 'utf8'));
          d.setAuthTag(Buffer.from(tag, 'base64url'));
          const plain = Buffer.concat([d.update(Buffer.from(body, 'base64url')), d.final()]).toString('utf8');
          return { secret: parse(plain), legacy: false };
        }
        return { secret: parse(Buffer.from(payload, 'base64').toString('utf8')), legacy: true };
      } catch (e) {
        throw e instanceof VaultError ? e : new VaultError('VAULT_PAYLOAD_INVALID');
      }
    },
  };
}

function parse(json: string): BrokerSecret {
  const o = JSON.parse(json) as Partial<BrokerSecret>;
  if (typeof o.apiKey !== 'string' || o.apiKey === '') throw new VaultError('VAULT_PAYLOAD_INVALID');
  return { apiKey: o.apiKey, secretKey: typeof o.secretKey === 'string' ? o.secretKey : '' };
}
