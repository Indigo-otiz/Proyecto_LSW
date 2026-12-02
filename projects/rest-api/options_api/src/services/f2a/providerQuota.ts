// Bloqueo de cuota por proveedor (P-9 / MDS-13). Un 429 bloquea al proveedor, para la credencial usada, hasta el
// instante que indique; 60 s solo si no indica ninguno válido. En memoria y por proceso: sin temporizadores, colas,
// esperas, reintentos ni persistencia. Ni la credencial ni su huella salen de este módulo en respuestas o registros.
import crypto from 'node:crypto';

export const DEFAULT_QUOTA_BLOCK_MS = 60_000;

export interface QuotaHeaders { get(name: string): string | null }

/** Clave del bloqueo: host + huella no reversible de la credencial. */
export function quotaKey(host: string, credential: string | undefined): string {
  return `${host.toLowerCase()}|${crypto.createHash('sha256').update(credential ?? '').digest('hex').slice(0, 16)}`;
}

export const isAlpacaHost = (host: string): boolean => /(^|\.)alpaca\.markets$/i.test(host);

function retryAfterMs(value: string | null, ahora: number): number | null {
  if (value === null) return null;
  const v = value.trim();
  if (/^\d+$/.test(v)) return ahora + Number(v) * 1000;
  // Fecha HTTP (RFC 9110): «Wed, 21 Oct 2026 07:28:00 GMT». Cualquier otro formato no se interpreta.
  if (/^[A-Za-z]{3}, \d{2} [A-Za-z]{3} \d{4} \d{2}:\d{2}:\d{2} GMT$/.test(v)) { const t = Date.parse(v); return Number.isFinite(t) ? t : null; }
  return null;
}

/** Registro de bloqueos. Las dos operaciones son puras respecto del reloj: reciben `ahora` (ms). */
export class QuotaRegistry {
  private readonly blocks = new Map<string, number>();

  /** Instante (ms) hasta el que la clave está bloqueada, o `null`. Un bloqueo vencido se elimina. */
  bloqueadoHasta(clave: string, ahora: number): number | null {
    const until = this.blocks.get(clave);
    if (until === undefined) return null;
    if (until <= ahora) { this.blocks.delete(clave); return null; }
    return until;
  }

  /**
   * Registra un 429 y devuelve el instante de reanudación (ms). `Retry-After` vale para cualquier proveedor;
   * `X-RateLimit-Reset` solo se interpreta para hosts de Alpaca (época Unix en segundos, según su documentación).
   * Una indicación es válida si da un instante posterior a `ahora`; con dos válidas se usa la más lejana; sin
   * ninguna, 60 s. El instante válido no se recorta. Nunca acorta un bloqueo ya registrado.
   */
  registrar429(clave: string, alpaca: boolean, cabeceras: QuotaHeaders | undefined, ahora: number): number {
    const candidates: number[] = [];
    const retryAfter = retryAfterMs(cabeceras?.get('retry-after') ?? null, ahora);
    if (retryAfter !== null) candidates.push(retryAfter);
    const reset = cabeceras?.get('x-ratelimit-reset')?.trim();
    if (alpaca && reset && /^\d+$/.test(reset)) candidates.push(Number(reset) * 1000);
    const valid = candidates.filter((t) => t > ahora);
    const until = Math.max(valid.length > 0 ? Math.max(...valid) : ahora + DEFAULT_QUOTA_BLOCK_MS, this.bloqueadoHasta(clave, ahora) ?? 0);
    this.blocks.set(clave, until);
    return until;
  }

  limpiar(): void { this.blocks.clear(); }
}

/**
 * Registro del proceso: lo comparten cotización, cadena, feeds y velas cuando usan el `fetch` del proceso, de modo
 * que un 429 en una lectura bloquea las demás al mismo host y credencial. Un transporte inyectado (dobles de prueba
 * u otro cliente HTTP) no es esa red: lleva su propio registro salvo que se le pase este.
 */
export const PROCESS_QUOTA = new QuotaRegistry();

export class ProviderQuotaError extends Error {
  constructor(
    public readonly reasonCode: 'RATE_LIMITED' | 'PROVIDER_QUOTA_EXHAUSTED',
    public readonly provider: string,
    public readonly retryAt: string,
  ) {
    super(reasonCode === 'RATE_LIMITED'
      ? `${provider} respondió con límite de tasa (429); bloqueado hasta ${retryAt}.`
      : `${provider} está bloqueado por cuota hasta ${retryAt}; no se emitió la solicitud.`);
  }
}
