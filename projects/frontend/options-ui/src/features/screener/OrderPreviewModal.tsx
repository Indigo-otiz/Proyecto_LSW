import React from 'react';
import { Badge } from '../../components/Badge';
import { Button } from '../../components/Button';

/**
 * Previsualización de parámetros de SOLO LECTURA (C08).
 * Aislamiento deliberado: este módulo no importa el cliente de API, el contexto de la aplicación ni
 * el modal de preflight existente. La verificación preflight con el broker y la transmisión son de C09b.
 */
export interface OrderPreviewParams {
  strategyType: 'COVERED_CALL' | 'CASH_SECURED_PUT';
  underlyingSymbol: string;
  /** Símbolo OCC normalizado del contrato. */
  optionSymbol: string;
  strikePriceUSD: number;
  /** YYYY-MM-DD */
  expirationDate: string;
  daysToExpiration?: number;
  limitPriceUSD: number;
  contractsCount: number;
  /** Colateral estimado: 100 x strike x contratos (CSP) o 100 acciones por contrato (CC). */
  estimatedCollateralUSD: number;
}

/**
 * Procedencia del efectivo mostrado. No existe un nivel "verificado por el broker": el backend actual no
 * informa la procedencia, así que ninguna cifra se presenta como validación de fondos del broker.
 */
export type FundsBasis = 'BROKER' | 'PLATFORM_LEDGER' | 'USER_INPUT' | 'UNVERIFIED';

export interface OrderPreviewModalProps {
  isOpen: boolean;
  onClose: () => void;
  params: OrderPreviewParams;
  /** Poder de compra libre conocido; `null` si la cartera no está disponible. */
  freeBuyingPowerUSD: number | null;
  /** Procedencia del efectivo; por omisión `UNVERIFIED` (la opción segura). */
  fundsBasis?: FundsBasis;
  /**
   * Salida OPCIONAL hacia el flujo de preflight y confirmación del usuario. Este módulo sigue sin importar el cliente de API ni
   * el contexto: solo entrega los parámetros a quien lo monta. Sin esta propiedad la previsualización es de solo lectura.
   */
  onContinue?: (params: OrderPreviewParams) => void;
}

const usd = (n: number) => `$${n.toFixed(2)}`;

export const OrderPreviewModal: React.FC<OrderPreviewModalProps> = ({ isOpen, onClose, params, freeBuyingPowerUSD, fundsBasis = 'UNVERIFIED', onContinue }) => {
  if (!isOpen) return null;
  const isCc = params.strategyType === 'COVERED_CALL';
  // En CC el colateral son acciones, no efectivo: la comparación en dólares solo aplica al CSP.
  const comparable = !isCc && freeBuyingPowerUSD !== null;
  const coversCollateral = comparable && (freeBuyingPowerUSD as number) >= params.estimatedCollateralUSD;
  const basisText = fundsBasis === 'BROKER'
    ? 'saldo consultado al broker en una verificación de solo lectura'
    : fundsBasis === 'PLATFORM_LEDGER'
    ? 'libro interno PAPER de la plataforma (puede incluir saldos sintéticos o por defecto)'
    : fundsBasis === 'USER_INPUT'
      ? 'efectivo introducido manualmente en la simulación'
      : 'efectivo sin procedencia verificada';

  const rows: [string, string][] = [
    ['Estrategia', isCc ? 'Covered Call' : 'Cash-Secured Put'],
    ['Subyacente', params.underlyingSymbol],
    ['Contrato (OCC)', params.optionSymbol],
    ['Strike', usd(params.strikePriceUSD)],
    ['Vencimiento', params.daysToExpiration !== undefined ? `${params.expirationDate} (${params.daysToExpiration} DTE)` : params.expirationDate],
    ['Precio límite (prima)', usd(params.limitPriceUSD)],
    ['Contratos', String(params.contractsCount)],
    [isCc ? 'Cobertura estimada' : 'Colateral estimado', isCc ? `${params.contractsCount * 100} acciones` : usd(params.estimatedCollateralUSD)],
  ];

  return (
    <div role="dialog" aria-modal="true" aria-label="Previsualización de orden" className="fixed inset-0 z-50 flex items-center justify-center bg-black/60 p-4" data-testid="order-preview-modal">
      <div className="w-full max-w-lg rounded-lg border border-ss-border bg-ss-panel p-5 space-y-4">
        <header className="flex items-start justify-between gap-3">
          <div>
            <h2 className="text-lg font-bold text-ss-text">Previsualización de orden</h2>
            <p className="text-xs text-ss-muted">Solo lectura. No se envía ninguna orden desde esta pantalla.</p>
          </div>
          <Badge variant="warning">SOLO LECTURA</Badge>
        </header>

        <dl className="grid grid-cols-2 gap-x-4 gap-y-2 text-sm">
          {rows.map(([label, value]) => (
            <React.Fragment key={label}>
              <dt className="text-ss-muted">{label}</dt>
              <dd className="tabular-nums text-ss-text text-right" data-testid={`preview-${label}`}>{value}</dd>
            </React.Fragment>
          ))}
        </dl>

        <div className="rounded border border-ss-border bg-ss-bg p-3 text-xs" data-testid="preview-sufficiency">
          {isCc && <span>Covered Call: la cobertura son acciones en cartera; verifica tenencia en tu broker.</span>}
          {!isCc && !comparable && <span>Poder de compra libre no disponible (PORTFOLIO_UNAVAILABLE): no se puede estimar el colateral.</span>}
          {comparable && (
            <div className="space-y-1 text-ss-warning" data-testid="preview-estimate">
              <p className="font-semibold">ESTIMACIÓN EDUCATIVA · fondos NO verificados con el broker</p>
              <p>
                Según el {basisText}: libre {usd(freeBuyingPowerUSD as number)} frente a {usd(params.estimatedCollateralUSD)} de colateral estimado
                {coversCollateral ? '.' : `; faltarían ${usd(params.estimatedCollateralUSD - (freeBuyingPowerUSD as number))}.`}
              </p>
              <p className="text-ss-muted">Esta cifra no valida que el broker disponga del colateral. La verificación real ocurre en el preflight (C09b).</p>
            </div>
          )}
        </div>

        <p className="text-[11px] text-ss-subtle">
          La verificación preflight con el broker y la transmisión de órdenes se realizan en un flujo posterior (C09b), no aquí.
        </p>

        <footer className="flex justify-end gap-2">
          <Button variant="secondary" onClick={onClose}>Volver al análisis</Button>
          <Button variant="secondary" onClick={onClose}>Cerrar</Button>
          {onContinue && <Button variant="primary" onClick={() => onContinue(params)}>Continuar a preflight y confirmación</Button>}
        </footer>
      </div>
    </div>
  );
};

/** Símbolo OCC: RAÍZ + AAMMDD + C|P + strike x1000 con 8 dígitos. */
export function buildOccSymbol(root: string, expirationDate: string, optionType: 'CALL' | 'PUT', strike: number): string {
  const [yyyy, mm, dd] = expirationDate.split('-');
  const yy = (yyyy ?? '').slice(2);
  const strikeInt = String(Math.round(strike * 1000)).padStart(8, '0');
  return `${root.toUpperCase()}${yy}${mm}${dd}${optionType === 'CALL' ? 'C' : 'P'}${strikeInt}`;
}
