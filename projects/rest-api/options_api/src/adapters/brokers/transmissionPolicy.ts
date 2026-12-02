import type { BrokerOrderSubmissionResult } from '@sixseven/contracts';

/**
 * Hosts PAPER/sandbox permitidos (H-11). Ningún host vivo; el destino nunca viene de la petición.
 * El bucle local solo se admite si el llamador lo habilita expresamente (pruebas).
 */
export const PAPER_HOSTS: Readonly<Record<'ALPACA' | 'WEBULL' | 'IBKR', readonly string[]>> = {
  ALPACA: ['paper-api.alpaca.markets'],
  WEBULL: ['us-openapi-alb.uat.webullbroker.com', 'api.sandbox.webull.com'],
  IBKR: [],
};

export class BlockedDestinationError extends Error {
  readonly code = 'BLOCKED_ENVIRONMENT';
  constructor(host: string) {
    super(`Destino no permitido (solo PAPER/sandbox): ${host}`);
  }
}

export interface DestinationOptions {
  /** Hosts adicionales aprobados por configuración (p. ej. gateway IBKR propio). */
  extraHosts?: readonly string[];
  allowLoopback?: boolean;
}

export function assertPaperDestination(
  broker: keyof typeof PAPER_HOSTS,
  url: string,
  opts: DestinationOptions = {}
): void {
  let host: string;
  try {
    const u = new URL(url);
    host = u.hostname.toLowerCase();
    if (u.protocol !== 'https:' && !(opts.allowLoopback && u.protocol === 'http:')) {
      throw new BlockedDestinationError(host);
    }
  } catch (e) {
    if (e instanceof BlockedDestinationError) throw e;
    throw new BlockedDestinationError('URL inválida');
  }
  const loop = opts.allowLoopback && (host === 'localhost' || host === '127.0.0.1');
  const allowed = [...PAPER_HOSTS[broker], ...(opts.extraHosts ?? [])].map((h) => h.toLowerCase());
  if (!loop && !allowed.includes(host)) throw new BlockedDestinationError(host);
}

const NOT_SENT_CODES = new Set(['ECONNREFUSED', 'ENOTFOUND', 'EAI_AGAIN', 'ECONNRESET_BEFORE_WRITE']);

/** Categoría 1 solo si hay prueba de que no se escribieron bytes (conexión rechazada / DNS). */
export function isProvablyNotSent(err: unknown): boolean {
  const e = err as { code?: string; cause?: { code?: string } } | undefined;
  const code = e?.cause?.code ?? e?.code;
  return typeof code === 'string' && NOT_SENT_CODES.has(code);
}

/**
 * Clasificación D2 del resultado de una transmisión (función pura).
 * 1 NOT_SENT_* (REJECTED + reasonCode) · 2 BROKER_REJECTED_* (REJECTED + reasonCode con carga del broker)
 * 3 UNKNOWN (ante la duda; jamás se reenvía). ACCEPTED solo con 2xx e identificador del broker.
 */
export function classifySubmission(input: {
  clientOrderId: string;
  httpStatus?: number;
  body?: unknown;
  error?: unknown;
}): BrokerOrderSubmissionResult {
  const { clientOrderId, httpStatus, body, error } = input;
  // provenance BROKER_RESPONSE solo cuando existe una respuesta HTTP; un fallo local/sin respuesta no la lleva.
  const base = { clientOrderId };
  const fromBroker = { ...base, provenance: 'BROKER_RESPONSE' as const };
  const b = (Array.isArray(body) ? body[0] : (body && typeof body === 'object' ? body : {})) as Record<string, unknown>;

  if (error !== undefined) {
    if (isProvablyNotSent(error)) {
      return { ...base, provenance: 'LOCAL' as const, status: 'REJECTED', reasonCode: 'NOT_SENT_UNREACHABLE', errorMessage: 'Broker inalcanzable; la orden no se envió' };
    }
    return { ...base, status: 'UNKNOWN', errorMessage: (error as Error)?.message ?? 'Resultado incierto tras iniciar la transmisión' };
  }
  if (httpStatus !== undefined && httpStatus >= 200 && httpStatus < 300) {
    const id = b.id ?? b.orderId ?? b.order_id;
    if (id !== undefined && id !== null && String(id) !== '') {
      return { ...fromBroker, status: 'ACCEPTED', brokerOrderId: String(id), rawStatus: typeof b.status === 'string' ? b.status : undefined };
    }
    return { ...fromBroker, status: 'UNKNOWN', errorMessage: '2xx sin identificador de orden del broker', rawStatus: String(httpStatus) };
  }
  const msg = typeof b.message === 'string' ? b.message : typeof b.error === 'string' ? b.error : undefined;
  if (httpStatus !== undefined && httpStatus >= 400 && httpStatus < 500 && msg) {
    const auth = httpStatus === 401 || httpStatus === 403;
    return {
      ...fromBroker,
      status: 'REJECTED',
      reasonCode: auth ? 'BROKER_REJECTED_AUTH' : 'BROKER_REJECTED',
      errorMessage: msg,
      rawStatus: String(httpStatus),
    };
  }
  return { ...fromBroker, status: 'UNKNOWN', errorMessage: `Respuesta no interpretable del broker (HTTP ${httpStatus ?? 'n/d'})`, rawStatus: httpStatus === undefined ? undefined : String(httpStatus) };
}

/** Lee el cuerpo JSON sin lanzar: un cuerpo ausente o no interpretable es `undefined`. */
export async function readJson(res: { json?: () => Promise<unknown> }): Promise<unknown> {
  try {
    return await res.json?.();
  } catch {
    return undefined;
  }
}
