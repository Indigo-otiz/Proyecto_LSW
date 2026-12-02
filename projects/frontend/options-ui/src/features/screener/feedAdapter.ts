import type { CoreId } from '@sixseven/contracts';
import type { CoreFeedsResponse } from '../../services/api';
import type { FeedDiagnostic } from '../confluence/coreProvider';

/** Pasa payloads OK y conserva el diagnóstico de cada feed recibido, sin reconstruir motivos perdidos. */
export function supplementaryFromFeeds(feeds: CoreFeedsResponse | null, loadError?: unknown): { supplementary: Partial<Record<CoreId, Record<string, unknown>>>; observedAt: string[]; feedDiagnostics: Partial<Record<CoreId, FeedDiagnostic>> } {
  const supplementary: Partial<Record<CoreId, Record<string, unknown>>> = {};
  if (feeds?.FUNDAMENTAL.status === 'OK') supplementary.FUNDAMENTAL = feeds.FUNDAMENTAL.payload;
  if (feeds?.NOTICIAS.status === 'OK') supplementary.NOTICIAS = feeds.NOTICIAS.payload;
  // INSTITUCIONAL: cadena con OI/volumen por strike del contrato seleccionado (sin política aprobada el core queda UNAVAILABLE con evidencia).
  if (feeds?.INSTITUCIONAL.status === 'OK') supplementary.INSTITUCIONAL = feeds.INSTITUCIONAL.payload;
  const observedAt = [feeds?.FUNDAMENTAL, feeds?.NOTICIAS, feeds?.INSTITUCIONAL].flatMap((f) => (f?.status === 'OK' ? [f.observedAt] : []));
  const feedDiagnostics: Partial<Record<CoreId, FeedDiagnostic>> = {};
  for (const id of ['FUNDAMENTAL', 'INSTITUCIONAL', 'NOTICIAS'] as const) {
    const feed = feeds?.[id];
    feedDiagnostics[id] = feed
      ? feed.status === 'OK'
        ? { status: feed.status, source: feed.source, observedAt: feed.observedAt }
        : { status: feed.status, reasonCode: feed.reasonCode, message: feed.message }
      : { status: loadError === undefined ? 'NOT_PROVIDED' : 'LOAD_ERROR', message: loadError === undefined
        ? 'El consumidor recibió null sin detalle; no se conoce el motivo del proveedor.'
        : `Error de transporte/carga: ${loadError instanceof Error ? loadError.message : String(loadError)}` };
  }
  return { supplementary, observedAt, feedDiagnostics };
}
