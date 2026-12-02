import { createHmac, timingSafeEqual } from 'node:crypto';

// Confirmación explícita antes de transmitir: un token firmado, ligado a los datos EXACTOS de la orden que el
// usuario vio en la vista previa. Si cualquier campo cambia (contratos, límite, símbolo, cuenta...) o caduca,
// el token deja de valer y hay que volver a confirmar. No contiene secretos.
export interface ConfirmableIntent {
  id: string;
  accountId: string;
  broker: string;
  optionSymbol: string;
  orderAction: string;
  contractsCount: number;
  limitPriceCents?: number | null | undefined;
}

const fingerprint = (i: ConfirmableIntent) =>
  [i.id, i.accountId, i.broker, i.optionSymbol, i.orderAction, i.contractsCount, i.limitPriceCents ?? 'MKT'].join('|');
const mac = (key: string, body: string) => createHmac('sha256', key).update(`confirm.v1.${body}`).digest();

export function issueConfirmationToken(i: ConfirmableIntent, userEmail: string, key: string, ttlSeconds = 300, nowMs = Date.now()): string {
  const body = Buffer.from(JSON.stringify({ f: fingerprint(i), u: userEmail.toLowerCase(), exp: Math.floor(nowMs / 1000) + ttlSeconds })).toString('base64url');
  return `c1.${body}.${mac(key, body).toString('base64url')}`;
}

export function verifyConfirmationToken(token: unknown, i: ConfirmableIntent, userEmail: string, key: string, nowMs = Date.now()): boolean {
  if (typeof token !== 'string') return false;
  const [v, body, sig] = token.split('.');
  if (v !== 'c1' || !body || !sig) return false;
  const given = Buffer.from(sig, 'base64url');
  const want = mac(key, body);
  if (given.length !== want.length || !timingSafeEqual(given, want)) return false;
  try {
    const p = JSON.parse(Buffer.from(body, 'base64url').toString('utf8')) as { f?: unknown; u?: unknown; exp?: unknown };
    return p.f === fingerprint(i) && p.u === userEmail.toLowerCase() && typeof p.exp === 'number' && p.exp * 1000 > nowMs;
  } catch { return false; }
}
