import type { Opportunity } from '../screener/screenerTypes';
import type { OrderPreviewParams } from '../screener/OrderPreviewModal';

/**
 * [ORD-UI-01] (v2-ordenes-paper-desde-modos, D1). Parámetros de la Mesa de Órdenes a partir de una oportunidad VIGENTE
 * de Modo 1: mismo objeto que construyen los Modos 2 y 3, hacia el mismo flujo compartido. Sin contrato OCC, strike,
 * vencimiento o prima de la cadena, o con el contrato vencido respecto de la sesión de Nueva York, no hay orden
 * (devuelve null): nunca se completan datos ni se reutiliza una prima histórica como cotización actual.
 */
export function orderParamsFromOpportunity(o: Opportunity, contractsCount: number, nowIso: string): OrderPreviewParams | null {
  const occ = o.optionSymbol ?? o.contract?.symbol ?? null;
  const strike = o.strike ?? o.contract?.strike ?? null;
  const expiration = o.expirationDate ?? o.contract?.expirationDate ?? null;
  const premium = o.premium;
  if (!occ || !strike || strike <= 0 || !expiration || !premium || premium <= 0) return null;
  if (!Number.isSafeInteger(contractsCount) || contractsCount < 1) return null;
  if (expiration < sessionDateNewYork(nowIso)) return null;
  return {
    strategyType: o.strategy === 'COVERED_CALL' ? 'COVERED_CALL' : 'CASH_SECURED_PUT',
    underlyingSymbol: o.symbol,
    optionSymbol: occ,
    strikePriceUSD: strike,
    expirationDate: expiration,
    ...(o.dte !== null ? { daysToExpiration: o.dte } : {}),
    limitPriceUSD: premium,
    contractsCount,
    estimatedCollateralUSD: o.strategy === 'CASH_SECURED_PUT' ? 100 * strike * contractsCount : 100 * o.spot * contractsCount,
  };
}

function sessionDateNewYork(iso: string): string {
  const parts = new Intl.DateTimeFormat('en-CA', { timeZone: 'America/New_York', year: 'numeric', month: '2-digit', day: '2-digit' }).formatToParts(new Date(iso));
  const get = (t: string) => parts.find((p) => p.type === t)?.value ?? '';
  return `${get('year')}-${get('month')}-${get('day')}`;
}
