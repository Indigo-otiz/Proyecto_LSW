import React, { useEffect, useRef, useState } from 'react';
import { useApp } from '../context/AppContext';
import { Button } from './Button';
import { Badge } from './Badge';
import { IconAlert, IconCheck, IconCircle } from './icons';

export interface PreflightModalProps {
  isOpen: boolean;
  onClose: () => void;
  onOrderSubmitted?: () => void;
  orderParams: {
    strategyType: 'CASH_SECURED_PUT' | 'COVERED_CALL';
    underlyingSymbol: string;
    strikePriceUSD: number;
    contracts: number;
    limitPriceUSD: number;
    daysToExpiration: number;
    expirationDate: string;
    requiredCollateralUSD: number;
  };
}

export const PreflightModal: React.FC<PreflightModalProps> = ({
  isOpen,
  onClose,
  onOrderSubmitted,
  orderParams,
}) => {
  const { broker, balances, isLockedByUnknown, api, refreshState, userProfile } = useApp();
  const [isSubmitting, setIsSubmitting] = useState(false);
  const [submissionError, setSubmissionError] = useState<string | null>(null);
  // Dos pasos (3.5): revisar (crea la intención y pide el resumen/token al servidor) → confirmar (transmite).
  const [step, setStep] = useState<'review' | 'confirm'>('review');
  const [prepared, setPrepared] = useState<{ intentId: string; token: string; forKey: string } | null>(null);
  const [ibkrChannel, setIbkrChannel] = useState<'' | 'TWS' | 'GATEWAY'>('');
  // Con varias cuentas del MISMO broker el usuario elige explícitamente cuál; nunca se toma una por defecto.
  const [accountChoice, setAccountChoice] = useState('');
  // El clientOrderId se genera UNA vez por orden y se reutiliza en cada reintento (3.3, H-21): dos clics sobre la
  // misma orden nunca crean dos intenciones. Cambia solo si cambian los datos de la orden.
  const idRef = useRef<{ key: string; id: string } | null>(null);

  // Huella de la orden que el usuario está viendo (datos + broker + cuenta elegida). El token y la intención
  // preparados solo valen para ESA huella (C-UI-REAPERTURA): al cerrar o cambiar de orden se reinicia todo, y un
  // reintento real de la misma orden conserva el clientOrderId (idRef) y vuelve a pasar por la revisión.
  const viewKey = JSON.stringify([broker, accountChoice, orderParams]);
  useEffect(() => {
    setStep('review');
    setPrepared(null);
    setSubmissionError(null);
    setIbkrChannel('');
  }, [isOpen, viewKey]);
  useEffect(() => { if (!isOpen) setAccountChoice(''); }, [isOpen]);

  if (!isOpen) return null;

  // Generate standard OCC symbol: Root (6) + YYMMDD (6) + Type (1) + Strike*1000 (8)
  const expClean = orderParams.expirationDate.replace(/-/g, '').slice(2); // 261120
  const typeChar = orderParams.strategyType === 'CASH_SECURED_PUT' ? 'P' : 'C';
  const strikePadded = String(Math.round(orderParams.strikePriceUSD * 1000)).padStart(8, '0');
  const occSymbol = `${orderParams.underlyingSymbol.padEnd(6, ' ')}${expClean}${typeChar}${strikePadded}`.replace(/\s+/g, '');

  const hasAdequateFunds = orderParams.strategyType === 'CASH_SECURED_PUT'
    ? !balances.unavailable && balances.freeBuyingPowerUSD >= orderParams.requiredCollateralUSD
    : true; // for CC, checked via stock position

  const cleanBroker = broker.includes('WEBULL') ? 'WEBULL' : broker.includes('IBKR') ? 'IBKR' : 'ALPACA';
  const isUuid = (v?: string) => !!v && /^[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(v);

  // Solo cuentas del broker elegido (coincidencia exacta); la selección entre varias es del usuario.
  const selectableAccounts = (userProfile?.brokerAccounts ?? []).filter((a) => a.broker === broker);

  /** Paso 1: crea la intención y pide al servidor el resumen y el token de confirmación. No transmite. */
  const handleReview = async () => {
    if (isLockedByUnknown) {
      setSubmissionError('No se puede transmitir: Cuenta bloqueada por orden UNKNOWN previa.');
      return;
    }
    // W-PREFLIGHT-CUENTA: la estimación local (saldo global del contexto) es solo informativa y NO bloquea la
    // revisión; el saldo vinculante es el de la cuenta destino y lo valida el servidor al revisar/reservar.
    // Sin cuenta sustituta (H-25): solo una cuenta vinculada del usuario con id válido.
    // Cuenta = broker elegido + selección explícita del usuario. Sin sustitución: una cuenta de otro broker nunca
    // reemplaza a la ausente (C-UI-CUENTA).
    const activeAccount = selectableAccounts.length === 1
      ? selectableAccounts[0]
      : selectableAccounts.find((a) => a.id === accountChoice);
    if (selectableAccounts.length === 0) {
      setSubmissionError(`No hay una cuenta vinculada de ${broker} para esta orden; vincule una cuenta de ese broker o cambie de broker.`);
      return;
    }
    if (!activeAccount) {
      setSubmissionError('Elija la cuenta de broker con la que se creará la orden.');
      return;
    }
    if (!isUuid(activeAccount.id)) {
      setSubmissionError('La cuenta seleccionada no tiene un identificador válido; no se crea la orden.');
      return;
    }

    const key = JSON.stringify([activeAccount.id, broker, orderParams.strategyType, occSymbol, orderParams.contracts, orderParams.limitPriceUSD, orderParams.strikePriceUSD]);
    if (idRef.current?.key !== key) idRef.current = { key, id: `int-${Date.now()}-${Math.random().toString(36).substring(2, 7)}` };

    setIsSubmitting(true);
    setSubmissionError(null);
    const created = await api.createOrderIntent({
      clientOrderId: idRef.current.id,
      accountId: activeAccount.id,
      broker,
      strategyType: orderParams.strategyType,
      symbol: orderParams.underlyingSymbol,
      optionSymbol: occSymbol,
      orderAction: 'SELL_TO_OPEN',
      contractsCount: orderParams.contracts,
      strikeCents: Math.round(orderParams.strikePriceUSD * 100),
      limitPriceCents: Math.round(orderParams.limitPriceUSD * 100),
    });
    if (!created.success || !created.data) {
      setIsSubmitting(false);
      setSubmissionError(created.error || 'No se pudo crear la intención de orden.');
      return;
    }
    const confirmation = await api.confirmOrderIntent(created.data.id);
    setIsSubmitting(false);
    if (!confirmation.success || !confirmation.data?.confirmationToken) {
      setSubmissionError(confirmation.error || 'No se pudo obtener la confirmación del servidor.');
      return;
    }
    setPrepared({ intentId: created.data.id, token: confirmation.data.confirmationToken, forKey: viewKey });
    setStep('confirm');
  };

  /** Paso 2: transmisión explícita con el token. Nada se envía sin esta acción del usuario. */
  const handleTransmit = async () => {
    // Defensa en profundidad: el token jamás se usa para una orden distinta de la que se revisó.
    if (!prepared || prepared.forKey !== viewKey) {
      setStep('review');
      setPrepared(null);
      setSubmissionError('La orden cambió desde la revisión; revísela de nuevo antes de transmitir.');
      return;
    }
    if (cleanBroker === 'IBKR' && !ibkrChannel) {
      setSubmissionError('Elija el canal de IBKR (TWS o Gateway) antes de transmitir.');
      return;
    }
    setIsSubmitting(true);
    setSubmissionError(null);
    const res = await api.transmitOrderIntent(prepared.intentId, prepared.token, ibkrChannel || undefined);
    setIsSubmitting(false);
    if (res.success) {
      await refreshState();
      if (onOrderSubmitted) onOrderSubmitted();
      setStep('review');
      setPrepared(null);
      onClose();
    } else {
      setSubmissionError(
        res.code === 'TRANSMISSION_DISABLED'
          ? 'La transmisión de órdenes está deshabilitada en este entorno; la orden quedó creada y confirmada, pero no se envió.'
          : res.error || 'Error al transmitir orden.'
      );
    }
  };

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/75 backdrop-blur-xs p-4">
      <div className="bg-ss-panel border border-ss-border rounded-lg max-w-lg w-full shadow-2xl overflow-hidden animate-in fade-in zoom-in-95 duration-150">
        {/* Modal Header */}
        <div className="p-5 border-b border-ss-border flex items-center justify-between bg-ss-raised/40">
          <div>
            <span className="text-[10px] tabular-nums text-ss-brand uppercase tracking-wider">Preflight Gate · Verificación de Riesgo</span>
            <h2 className="text-base font-semibold text-ss-text">Revisión Institucional de Orden</h2>
          </div>
          <Badge variant="brand" size="sm">PAPER ENVIRONMENT</Badge>
        </div>

        {/* Modal Body */}
        <div className="p-5 space-y-4 text-xs tabular-nums">
          {submissionError ? (
            <div className="p-3 rounded bg-ss-error/15 border border-ss-error/30 text-ss-error">
              <strong>Error:</strong> {submissionError}
            </div>
          ) : null}

          {/* Details Table */}
          <div className="bg-ss-bg rounded border border-ss-border p-3 space-y-2">
            <div className="flex justify-between py-1 border-b border-ss-border/40">
              <span className="text-ss-subtle">ESTRATEGIA</span>
              <span className="font-semibold text-ss-text">{orderParams.strategyType.replace(/_/g, ' ')}</span>
            </div>
            <div className="flex justify-between py-1 border-b border-ss-border/40">
              <span className="text-ss-subtle">SÍMBOLO OCC</span>
              <span className="font-bold text-ss-brand">{occSymbol}</span>
            </div>
            <div className="flex justify-between py-1 border-b border-ss-border/40">
              <span className="text-ss-subtle">SUBYACENTE & STRIKE</span>
              <span className="text-ss-text">{orderParams.underlyingSymbol} @ ${orderParams.strikePriceUSD.toFixed(2)}</span>
            </div>
            <div className="flex justify-between py-1 border-b border-ss-border/40">
              <span className="text-ss-subtle">LADO & CONTRATOS</span>
              <span className="text-ss-call">SELL TO OPEN (x{orderParams.contracts} = {orderParams.contracts * 100} acciones)</span>
            </div>
            <div className="flex justify-between py-1 border-b border-ss-border/40">
              <span className="text-ss-subtle">PRECIO LÍMITE (PRIMA)</span>
              <span className="font-semibold text-ss-gain">${orderParams.limitPriceUSD.toFixed(2)} / acción (${(orderParams.limitPriceUSD * 100 * orderParams.contracts).toFixed(2)} total)</span>
            </div>
            <div className="flex justify-between py-1">
              <span className="text-ss-subtle">COLATERAL REQUERIDO</span>
              <span className="font-bold text-ss-warning">${orderParams.requiredCollateralUSD.toFixed(2)}</span>
            </div>
          </div>

          {/* Verification gates checklist */}
          <div className="space-y-1.5 p-3 rounded bg-ss-raised/30 border border-ss-border/50 text-[11px]">
            <p className="font-semibold text-ss-text mb-1">Comprobaciones de Preflight:</p>
            <div className="flex items-center gap-2">
              <span className={hasAdequateFunds ? 'text-ss-subtle' : 'text-ss-warning'}>
                {hasAdequateFunds ? <IconCircle className="h-3 w-3" /> : <IconAlert className="h-3 w-3" />}
              </span>
              <span className="text-ss-muted">
                Estimación local NO verificada y no vinculante: poder de compra global del contexto (${balances.freeBuyingPowerUSD.toFixed(2)}) {hasAdequateFunds ? '≥' : '<'} colateral (${orderParams.requiredCollateralUSD.toFixed(2)}). El saldo de la cuenta destino lo valida el servidor; esta estimación no bloquea la revisión.
              </span>
            </div>
            <div className="flex items-center gap-2">
              <span className="text-ss-subtle"><IconCircle className="h-3 w-3" /></span>
              <span className="text-ss-muted">Broker destino: {broker}; Nivel de Opciones &ge; 2 no verificado (lo comprueba el preflight del servidor)</span>
            </div>
            <div className="flex items-center gap-2">
              <span className="text-ss-subtle"><IconCircle className="h-3 w-3" /></span>
              <span className="text-ss-muted">Restricción de pata única: no verificada hasta la respuesta del servidor</span>
            </div>
            <div className="flex items-center gap-2">
              <span className={step === 'confirm' ? 'text-ss-gain' : 'text-ss-subtle'}>{step === 'confirm' ? <IconCheck className="h-3 w-3" /> : <IconCircle className="h-3 w-3" />}</span>
              <span className="text-ss-muted">{step === 'confirm' ? 'Intención creada y confirmada por el servidor (ID de cliente fijado)' : 'Intención pendiente de crear y revisar en el servidor'}</span>
            </div>
          </div>

          {step === 'review' && selectableAccounts.length > 1 ? (
            <label className="block text-[11px] text-ss-text">
              Cuenta de {broker}:{' '}
              <select aria-label="Cuenta de broker" value={accountChoice} onChange={(e) => setAccountChoice(e.target.value)} className="bg-ss-bg border border-ss-border rounded px-1">
                <option value="">Seleccione…</option>
                {selectableAccounts.map((a) => (<option key={a.id} value={a.id}>{a.alias || a.accountNumber} ({a.accountNumber})</option>))}
              </select>
            </label>
          ) : null}
          {step === 'confirm' && prepared?.forKey === viewKey ? (
            <div className="p-3 rounded bg-ss-raised/30 border border-ss-brand/40 text-[11px] text-ss-text">
              Orden creada y revisada por el servidor. Aún <strong>no se ha transmitido</strong>: confirme para enviarla al broker paper.
              {cleanBroker === 'IBKR' ? (
                <label className="block mt-2">
                  Canal IBKR:{' '}
                  <select aria-label="Canal IBKR" value={ibkrChannel} onChange={(e) => setIbkrChannel(e.target.value as '' | 'TWS' | 'GATEWAY')} className="bg-ss-bg border border-ss-border rounded px-1">
                    <option value="">Seleccione…</option>
                    <option value="TWS">TWS</option>
                    <option value="GATEWAY">Client Portal Gateway</option>
                  </select>
                </label>
              ) : null}
            </div>
          ) : null}
          <p className="text-[11px] text-ss-subtle italic">
            * Paso 1: se crea la intención y el servidor la revisa (sin enviar nada). Paso 2: usted confirma y recién entonces se transmite al broker paper. No se ejecutan reintentos ciegos si el broker responde con error de timeout.
          </p>
        </div>

        {/* Modal Footer */}
        <div className="p-4 border-t border-ss-border flex justify-end gap-3 bg-ss-raised/30">
          <Button variant="ghost" onClick={onClose} disabled={isSubmitting}>
            Cancelar
          </Button>
          {step === 'review' || !prepared || prepared.forKey !== viewKey ? (
            <Button
              variant="primary"
              onClick={handleReview}
              isLoading={isSubmitting}
              disabled={isLockedByUnknown}
            >
              Revisar orden
            </Button>
          ) : (
            <Button variant="primary" onClick={handleTransmit} isLoading={isSubmitting}>
              Confirmar y Transmitir PAPER
            </Button>
          )}
        </div>
      </div>
    </div>
  );
};
