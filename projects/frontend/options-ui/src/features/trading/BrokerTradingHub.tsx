import React, { useState, useEffect, useRef } from 'react';
import { useApp } from '../../context/AppContext';
import { Button } from '../../components/Button';
import { Badge } from '../../components/Badge';
import { Field } from '../../components/Field';
import { IconClose } from '../../components/icons';
import type { OptionQuote } from '../../types';
import type { OrderPreviewParams } from '../screener/OrderPreviewModal';

/** Vista del preflight de solo lectura que devuelve el servidor en `/confirm` (D1: [BRK-07/08/10], [ORD-UI-02]). */
export interface PreflightView {
  passed: boolean;
  code?: string;
  message: string;
  checks?: Array<{ id: string; ok: boolean; detail: string }>;
  capacity?: { kind: 'CASH' | 'SHARES'; required: number; verified: number | null; unit: 'USD_CENTS' | 'SHARES'; source: string; observedAt: string };
  optionsLevel?: { required: number | null; reported: number | null; field: string };
  /** Horario informado por el broker en la confirmación (informativo). */
  market?: { isOpen: boolean; nextOpen: string | null; nextClose: string | null; observedAt: string; source: string };
  observedAt?: string;
}

/** Resultado de la transmisión tal como lo informa el servidor/broker. «NOT_SENT» = la solicitud nunca salió de SIXSEVEN. */
export interface SubmitResultView {
  kind: 'RECEIVED' | 'REJECTED' | 'NOT_SENT' | 'UNCONFIRMED';
  intentId: string;
  occSymbol: string;
  at: string;
  brokerOrderId?: string | undefined;
  rawStatus?: string | undefined;
  reasonCode?: string | undefined;
  detail?: string | undefined;
  market?: PreflightView['market'] | undefined;
}

/** Estados de Alpaca de una orden recibida que aún no se ha ejecutado (en cola o pendiente de apertura). */
const QUEUED_BROKER_STATUSES = new Set(['new', 'accepted', 'pending_new', 'accepted_for_bidding', 'held']);

/** [ORD-UI-05] Texto de la causa informada por el servidor; nunca ofrece habilitar la transmisión. */
export function causeText(code?: string): string {
  switch (code) {
    case 'TRANSMISSION_DISABLED': return 'Transmisión no disponible: la compuerta P-1 del servidor está cerrada. La orden queda preparada y no se envía.';
    case 'BROKER_NOT_ENABLED_FOR_OPTIONS': return 'Transmisión no disponible: solo CC/CSP en Alpaca PAPER están habilitadas en este servidor; este broker no lo está. La orden queda preparada y no se envía.';
    case 'CAPACITY_NOT_VERIFIABLE': return 'Capacidad no verificable con el broker (órdenes abiertas, posiciones no normalizadas o broker sin lectura).';
    case 'INSUFFICIENT_VERIFIED_CASH': return 'Efectivo verificado insuficiente para el colateral de la CSP.';
    case 'SHARES_NOT_VERIFIED': return 'Acciones libres no verificadas por el broker (no se usan las acciones totales).';
    case 'INSUFFICIENT_VERIFIED_SHARES': return 'Acciones libres verificadas insuficientes para el Covered Call.';
    case 'OPTIONS_LEVEL_NOT_VERIFIED': return 'Nivel de opciones de la cuenta no verificado para esta estrategia.';
    case 'CONTRACT_NOT_TRADABLE': return 'El contrato no es operable según el broker.';
    case 'INVALID_OPTION_CONTRACT': return 'Contrato de opción inválido o incoherente con la orden.';
    case 'OPTION_CONTRACT_EXPIRED': return 'El contrato está vencido.';
    case 'LIMIT_PRICE_REQUIRED': return 'Falta un precio límite positivo.';
    case 'CONFIRMATION_REQUIRED': return 'La confirmación caducó o no corresponde a esta orden: vuelva a revisarla.';
    default: return '';
  }
}

const money = (v: number) => (Number.isFinite(v) ? `$${v.toLocaleString('en-US', { minimumFractionDigits: 2 })} USD` : '—');

export interface BrokerTradingHubProps {
  initialOption?: OptionQuote | null;
  initialSpot?: number;
  initialStrategy?: 'CASH_SECURED_PUT' | 'COVERED_CALL';
  orderParams?: OrderPreviewParams | null;
  onOrderSubmitted?: () => void;
  onClearAssistedOrder?: () => void;
}

export const BrokerTradingHub: React.FC<BrokerTradingHubProps> = ({
  initialOption,
  initialSpot,
  initialStrategy = 'CASH_SECURED_PUT',
  orderParams,
  onOrderSubmitted,
  onClearAssistedOrder,
}) => {
  const appCtx = useApp() || {};
  const broker = appCtx.broker || 'ALPACA_PAPER';
  const balances = appCtx.balances || { unavailable: true, totalCashUSD: 0, freeBuyingPowerUSD: 0 };
  const isLockedByUnknown = appCtx.isLockedByUnknown || false;
  const api = appCtx.api;
  const refreshState = appCtx.refreshState || (async () => {});
  const userProfile = appCtx.userProfile;
  const selectedSymbol = appCtx.selectedSymbol || 'AAPL';
  const orders = appCtx.orders || [];

  // Mode: Options Strategy vs Direct Stock Order
  const [tradingType, setTradingType] = useState<'OPTIONS' | 'STOCK'>('OPTIONS');

  // Options fields
  const [strategyType, setStrategyType] = useState<'CASH_SECURED_PUT' | 'COVERED_CALL'>(
    orderParams?.strategyType || (initialOption?.optionType === 'CALL' ? 'COVERED_CALL' : initialStrategy)
  );
  const [symbol, setSymbol] = useState(
    orderParams?.underlyingSymbol || initialOption?.underlying || selectedSymbol || 'AAPL'
  );
  // [ORD-UI-04] (v2-ordenes-paper-desde-modos D1): ni spot, ni strike, ni vencimiento, ni precio límite por omisión.
  // Proceden de la oportunidad/contrato elegido en un modo o de una cotización real; si no, quedan vacíos (NaN / '')
  // y la persona debe indicarlos.
  const [spotPrice, setSpotPrice] = useState<number>(typeof initialSpot === 'number' && initialSpot > 0 ? initialSpot : Number.NaN);
  const [strikePrice, setStrikePrice] = useState<number>(orderParams?.strikePriceUSD ?? initialOption?.strike ?? Number.NaN);
  const [expirationDate, setExpirationDate] = useState(orderParams?.expirationDate ?? initialOption?.expiration ?? '');
  const [contracts, setContracts] = useState(orderParams?.contractsCount || 1);
  const [limitPrice, setLimitPrice] = useState<number>(orderParams?.limitPriceUSD ?? initialOption?.mid ?? Number.NaN);

  // Stock fields
  const [stockSymbol, setStockSymbol] = useState(symbol);
  const [stockSide, setStockSide] = useState<'BUY' | 'SELL'>('BUY');
  const [stockQuantity, setStockQuantity] = useState(100);
  const [stockOrderType, setStockOrderType] = useState<'LIMIT' | 'MARKET'>('LIMIT');
  const [stockLimitPrice, setStockLimitPrice] = useState<number>(Number.NaN);

  // Two-step execution state
  const [step, setStep] = useState<'review' | 'confirm'>('review');
  const [prepared, setPrepared] = useState<{
    intentId: string;
    token: string;
    clientOrderId: string;
    occSymbol: string;
    collateralUSD: number;
    premiumUSD: number;
    /** [ORD-UI-02] Caducidad del token de confirmación (epoch ms) y preflight de solo lectura del servidor. */
    expiresAt: number;
    preflight?: PreflightView | null;
    /** [ORD-UI-06] Obligación de asignación de la orden de opción (CSP: comprar; CC: entregar), a aceptar antes de transmitir. */
    assignment?: { strategy: 'CASH_SECURED_PUT' | 'COVERED_CALL'; symbol: string; shares: number; strikeUSD: number; collateralUSD: number } | null;
  } | null>(null);
  // [ORD-UI-06] Aceptación explícita de la obligación, propia de cada intención preparada (nunca se hereda ni se persiste).
  const [assignmentAccepted, setAssignmentAccepted] = useState(false);
  useEffect(() => { setAssignmentAccepted(false); }, [prepared?.intentId]);
  const [preflightFailure, setPreflightFailure] = useState<PreflightView | null>(null);
  const [nowMs, setNowMs] = useState(() => Date.now());
  useEffect(() => {
    if (!prepared) return;
    const timer = setInterval(() => setNowMs(Date.now()), 1000);
    return () => clearInterval(timer);
  }, [prepared]);
  const secondsLeft = prepared ? Math.max(0, Math.ceil((prepared.expiresAt - nowMs) / 1000)) : 0;
  const tokenExpired = Boolean(prepared) && secondsLeft <= 0;
  const [isSubmitting, setIsSubmitting] = useState(false);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);
  const [successMsg, setSuccessMsg] = useState<string | null>(null);
  const [submitResult, setSubmitResult] = useState<SubmitResultView | null>(null);
  const [statusCheck, setStatusCheck] = useState<{ busy: boolean; text: string | null; error: boolean }>({ busy: false, text: null, error: false });
  const [accountChoice, setAccountChoice] = useState('');
  const [ibkrChannel, setIbkrChannel] = useState<'' | 'TWS' | 'GATEWAY'>('');

  const idRef = useRef<{ key: string; id: string } | null>(null);

  // Reset or initialize when orderParams change
  useEffect(() => {
    if (orderParams) {
      setTradingType('OPTIONS');
      setStrategyType(orderParams.strategyType);
      setSymbol(orderParams.underlyingSymbol);
      setStrikePrice(orderParams.strikePriceUSD);
      setExpirationDate(orderParams.expirationDate);
      setContracts(orderParams.contractsCount);
      setLimitPrice(orderParams.limitPriceUSD);
      setStep('review');
      setPrepared(null);
      setErrorMsg(null);
      idRef.current = null;
    }
  }, [orderParams]);

  // Accounts belonging to the currently active broker
  const selectableAccounts = (userProfile?.brokerAccounts ?? []).filter((a) => a.broker === broker);
  const activeAccount = selectableAccounts.length === 1
    ? selectableAccounts[0]
    : selectableAccounts.find((a) => a.id === accountChoice);

  // Effective days to expiration
  const dte = Math.max(0, Math.ceil((Date.parse(`${expirationDate}T00:00:00Z`) - Date.now()) / 86_400_000));

  // OCC symbol formatting
  const expClean = expirationDate.replace(/-/g, '').slice(2);
  const typeChar = strategyType === 'CASH_SECURED_PUT' ? 'P' : 'C';
  const strikePadded = String(Math.round(strikePrice * 1000)).padStart(8, '0');
  const occSymbol = `${symbol.padEnd(6, ' ')}${expClean}${typeChar}${strikePadded}`.replace(/\s+/g, '');

  // Financial calculations
  const requiredCollateral = strategyType === 'CASH_SECURED_PUT'
    ? strikePrice * 100 * contracts
    : spotPrice * 100 * contracts;
  const totalPremium = limitPrice * 100 * contracts;
  const breakEven = strategyType === 'CASH_SECURED_PUT'
    ? strikePrice - limitPrice
    : spotPrice - limitPrice;
  const marginOfSafety = spotPrice > 0 && Number.isFinite(breakEven)
    ? ((spotPrice - breakEven) / spotPrice) * 100
    : 0;
  const roc = requiredCollateral > 0 ? (totalPremium / requiredCollateral) * 100 : 0;
  const apr = dte > 0 ? roc * (365 / dte) : 0;

  const cleanBroker = broker.includes('WEBULL') ? 'WEBULL' : broker.includes('IBKR') ? 'IBKR' : 'ALPACA';

  // Step 1: Review and prepare order
  const handleReviewOrder = async () => {
    if (isLockedByUnknown) {
      setErrorMsg('No se puede transmitir: Cuenta bloqueada por orden UNKNOWN previa.');
      return;
    }

    if (selectableAccounts.length === 0) {
      setErrorMsg(`No hay una cuenta vinculada de ${broker} para esta orden; vincule una cuenta de ese broker o cambie de broker.`);
      return;
    }

    if (!activeAccount) {
      setErrorMsg('Elija la cuenta de broker con la que se creará la orden.');
      return;
    }

    // La verificación de saldo (solo lectura) es de la cuenta de la orden, no de la activa en Cartera: se refresca antes de crear la intención.
    // IBKR exige el canal elegido; sin él no se verifica aquí (la orden de opción ya pide el canal).
    if (typeof api.verifyBrokerAccount === 'function' && (cleanBroker !== 'IBKR' || ibkrChannel)) {
      try { await api.verifyBrokerAccount(activeAccount.id, cleanBroker === 'IBKR' ? (ibkrChannel || undefined) : undefined); } catch { /* el servidor informará la causa al crear la intención */ }
    }

    if (tradingType === 'STOCK') {
      if (!stockSymbol.trim()) {
        setErrorMsg('Introduzca el símbolo de la acción a operar.');
        return;
      }
      if (stockQuantity <= 0) {
        setErrorMsg('La cantidad de acciones debe ser mayor a 0.');
        return;
      }
      if (!(stockLimitPrice > 0)) {
        setErrorMsg('Introduzca un precio límite válido y positivo para la orden de acciones.');
        return;
      }

      setIsSubmitting(true);
      setErrorMsg(null);
      setSuccessMsg(null);

      const key = JSON.stringify([
        activeAccount.id,
        broker,
        'SPOT_STOCK',
        stockSymbol.toUpperCase().trim(),
        stockSide,
        stockQuantity,
        Math.round(stockLimitPrice * 100),
      ]);
      if (idRef.current?.key !== key) {
        idRef.current = {
          key,
          id: `ord-stk-${Date.now()}-${Math.random().toString(36).substring(2, 7)}`,
        };
      }
      const clientOrderId = idRef.current.id;
      const estimatedCost = stockLimitPrice * stockQuantity;

      try {
        const created = await api.createOrderIntent({
          clientOrderId,
          accountId: activeAccount.id,
          broker,
          strategyType: 'SPOT_STOCK',
          symbol: stockSymbol.toUpperCase().trim(),
          optionSymbol: '',
          orderAction: stockSide === 'BUY' ? 'BUY' : 'SELL',
          contractsCount: stockQuantity,
          strikeCents: Math.round(stockLimitPrice * 100),
          limitPriceCents: Math.round(stockLimitPrice * 100),
          orderType: 'LIMIT',
        });

        if (!created.success || !created.data) {
          setIsSubmitting(false);
          setErrorMsg(created.error || 'No se pudo crear la intención de orden para la acción.');
          return;
        }

        const confirmation = await api.confirmOrderIntent(created.data.id);
        setIsSubmitting(false);

        if (!confirmation.success || !confirmation.data?.confirmationToken) {
          setErrorMsg(`${causeText(confirmation.code)} ${confirmation.error ?? ''}`.trim() || 'No se pudo obtener el token de confirmación.');
          return;
        }

        setPrepared({
          expiresAt: Date.now() + (Number(confirmation.data.expiresInSeconds) || 300) * 1000,
          intentId: created.data.id,
          token: confirmation.data.confirmationToken,
          clientOrderId,
          occSymbol: stockSymbol.toUpperCase().trim(),
          collateralUSD: stockSide === 'BUY' ? estimatedCost : 0,
          premiumUSD: stockSide === 'SELL' ? estimatedCost : 0,
        });
        setStep('confirm');
      } catch (err) {
        setIsSubmitting(false);
        setErrorMsg(err instanceof Error ? err.message : 'Error inesperado al preparar orden de acción.');
      }
      return;
    }

    if (!(strikePrice > 0) || !expirationDate) {
      setErrorMsg('Elija el contrato: strike y vencimiento son obligatorios.');
      return;
    }
    if (!(limitPrice > 0)) {
      setErrorMsg('Indique un precio límite de prima positivo: la orden de opción es LIMIT y no se completa con un valor por omisión.');
      return;
    }

    setIsSubmitting(true);
    setErrorMsg(null);
    setSuccessMsg(null);
    setSubmitResult(null);
    setPreflightFailure(null);

    const key = JSON.stringify([
      activeAccount.id,
      broker,
      strategyType,
      symbol,
      occSymbol,
      'SELL_TO_OPEN',
      contracts,
      Math.round(strikePrice * 100),
      Math.round(limitPrice * 100),
    ]);
    if (idRef.current?.key !== key) {
      idRef.current = {
        key,
        id: `ord-${Date.now()}-${Math.random().toString(36).substring(2, 7)}`,
      };
    }
    const clientOrderId = idRef.current.id;

    try {
      const created = await api.createOrderIntent({
        clientOrderId,
        accountId: activeAccount.id,
        broker,
        strategyType,
        symbol,
        optionSymbol: occSymbol,
        orderAction: 'SELL_TO_OPEN',
        contractsCount: contracts,
        strikeCents: Math.round(strikePrice * 100),
        limitPriceCents: Math.round(limitPrice * 100),
      });

      if (!created.success || !created.data) {
        setIsSubmitting(false);
        setErrorMsg(created.error || 'No se pudo crear la intención de orden.');
        return;
      }

      const confirmation = await api.confirmOrderIntent(created.data.id);
      setIsSubmitting(false);

      if (!confirmation.success || !confirmation.data?.confirmationToken) {
        // [BRK-07/08/10] El preflight de solo lectura no aprobó la orden: se muestra la causa concreta, sin token.
        const failed = (confirmation.data as { preflight?: PreflightView } | undefined)?.preflight ?? null;
        setPreflightFailure(failed);
        setErrorMsg(`${causeText(confirmation.code)}${confirmation.error ? ` ${confirmation.error}` : ''}`.trim() || 'No se pudo obtener el token de confirmación.');
        return;
      }

      setPrepared({
        intentId: created.data.id,
        token: confirmation.data.confirmationToken,
        clientOrderId,
        occSymbol,
        collateralUSD: requiredCollateral,
        premiumUSD: totalPremium,
        expiresAt: Date.now() + (Number(confirmation.data.expiresInSeconds) || 300) * 1000,
        preflight: (confirmation.data as { preflight?: PreflightView }).preflight ?? null,
        assignment: {
          strategy: strategyType === 'COVERED_CALL' ? 'COVERED_CALL' : 'CASH_SECURED_PUT',
          symbol: symbol.toUpperCase().trim(), shares: contracts * 100, strikeUSD: strikePrice, collateralUSD: requiredCollateral,
        },
      });
      setStep('confirm');
    } catch (err) {
      setIsSubmitting(false);
      setErrorMsg(err instanceof Error ? err.message : 'Error inesperado al preparar orden.');
    }
  };

  // Step 2: Confirm and transmit
  const handleTransmitOrder = async () => {
    if (!prepared) {
      setErrorMsg('No hay una orden preparada para transmitir.');
      return;
    }

    if (tokenExpired) {
      setErrorMsg('La confirmación caducó: vuelva a revisar la orden para obtener una nueva antes de transmitir.');
      return;
    }

    if (prepared.assignment && !assignmentAccepted) {
      setErrorMsg('Acepte la obligación de asignación de la orden antes de transmitir.');
      return;
    }

    if (cleanBroker === 'IBKR' && !ibkrChannel) {
      setErrorMsg('Elija el canal de IBKR (TWS o Gateway) antes de transmitir.');
      return;
    }

    setIsSubmitting(true);
    setErrorMsg(null);

    try {
      const res = await api.transmitOrderIntent(
        prepared.intentId,
        prepared.token,
        cleanBroker === 'IBKR' ? (ibkrChannel || undefined) : undefined
      );

      setIsSubmitting(false);

      if (res.success && res.data) {
        const data = res.data as any;
        const subStatus = data?.submission?.status || data?.intent?.status;
        const brokerOrderId = data?.submission?.brokerOrderId || data?.intent?.brokerOrderId;
        const errorReason = data?.submission?.errorMessage || data?.submission?.reasonCode || data?.intent?.lastErrorMessage;
        const reasonCode = typeof data?.submission?.reasonCode === 'string' ? data.submission.reasonCode as string : undefined;
        const rawStatus = typeof data?.submission?.rawStatus === 'string' ? data.submission.rawStatus as string : undefined;
        // «No salió»: el resultado es local (sin respuesta del broker) o el código lo declara; nunca se presenta como orden enviada.
        const notSent = data?.submission?.provenance === 'LOCAL' || Boolean(reasonCode?.startsWith('NOT_SENT'));
        const result = (kind: SubmitResultView['kind']): SubmitResultView => ({
          kind, intentId: prepared.intentId, occSymbol: prepared.occSymbol, at: new Date().toISOString(),
          brokerOrderId: brokerOrderId ? String(brokerOrderId) : undefined, rawStatus, reasonCode,
          detail: errorReason ? String(errorReason) : undefined, market: prepared.preflight?.market,
        });
        setStatusCheck({ busy: false, text: null, error: false });

        if (subStatus === 'ACCEPTED') {
          setSuccessMsg(`Orden recibida por el broker ${cleanBroker}. ID: ${brokerOrderId || 'N/A'}${rawStatus ? ` · estado informado por el broker: ${rawStatus}` : ''}`);
          setSubmitResult(result('RECEIVED'));
          idRef.current = null;
          setPrepared(null);
          setStep('review');
          await refreshState();
          if (onOrderSubmitted) onOrderSubmitted();
        } else if (subStatus === 'REJECTED' && notSent) {
          setErrorMsg(`La orden NO salió de SIXSEVEN${reasonCode ? ` [${reasonCode}]` : ''}: ${errorReason || 'envío bloqueado o broker inalcanzable'}. No hay ninguna orden en el broker.`);
          setSubmitResult(result('NOT_SENT'));
          idRef.current = null;
          setPrepared(null);
          setStep('review');
          await refreshState();
        } else if (subStatus === 'REJECTED') {
          setErrorMsg(`Orden rechazada por el broker ${cleanBroker}${reasonCode ? ` [${reasonCode}${rawStatus ? ` · HTTP ${rawStatus}` : ''}]` : ''}: ${errorReason || 'Preflight o validación rechazada por el broker'}.`);
          setSubmitResult(result('REJECTED'));
          idRef.current = null;
          setPrepared(null);
          setStep('review');
          await refreshState();
        } else if (subStatus === 'UNKNOWN') {
          setErrorMsg(`Estado incierto en el broker ${cleanBroker}: ${errorReason || 'Tiempo de espera agotado o error de comunicación'}. Verifique la orden antes de reintentar.`);
          setSubmitResult(result('UNCONFIRMED'));
          idRef.current = null;
          setPrepared(null);
          setStep('review');
        } else {
          setErrorMsg(`Respuesta no concluyente del broker (${subStatus || 'desconocido'}): ${errorReason || 'Verifique el estado de la cuenta'}`);
          setSubmitResult(result('UNCONFIRMED'));
          idRef.current = null;
          setPrepared(null);
          setStep('review');
        }
      } else {
        // [ORD-UI-05] Causa informada por el servidor; la intención queda preparada sin enviar y no hay controles para
        // habilitar la transmisión desde aquí.
        setErrorMsg(`${causeText(res.code)}${res.error ? ` ${res.error}` : ''}`.trim() || 'Error reportado por el broker al transmitir.');
      }
    } catch (err) {
      setIsSubmitting(false);
      setErrorMsg(err instanceof Error ? err.message : 'Error de comunicación al transmitir orden.');
    }
  };

  /** Consulta el estado REAL de la orden en el broker (lectura); no envía ni cancela nada. */
  const handleCheckStatus = async () => {
    if (!submitResult) return;
    setStatusCheck({ busy: true, text: null, error: false });
    const res = await api.reconcileOrderIntent(submitResult.intentId);
    if (!res.success) {
      setStatusCheck({ busy: false, error: true, text: `${causeText(res.code)} ${res.error ?? 'No se pudo consultar el estado en el broker.'}`.trim() });
      return;
    }
    const rec = (res.data as any)?.reconciliation ?? {};
    const parts = [`Estado en ${cleanBroker}: ${rec.rawStatus ?? rec.status ?? 'desconocido'}`];
    if (rec.status && rec.rawStatus && String(rec.status) !== String(rec.rawStatus)) parts.push(`(normalizado: ${rec.status})`);
    if (Number(rec.filledQuantity) > 0) parts.push(`· ejecutadas ${rec.filledQuantity}`);
    if (rec.errorMessage) parts.push(`· ${rec.errorMessage}`);
    setStatusCheck({ busy: false, error: false, text: `${parts.join(' ')} · consultado ${new Date().toISOString()}` });
  };

  const handleCancelPreparation = () => {
    idRef.current = null;
    setStep('review');
    setPrepared(null);
    setErrorMsg(null);
  };

  return (
    <div className="space-y-6">
      {/* View Header */}
      <div className="flex flex-wrap items-center justify-between gap-4">
        <div>
          <span className="text-xs tabular-nums text-ss-brand uppercase tracking-wider">Trading Desk Multibroker</span>
          <h1 className="text-2xl font-bold text-ss-text">Mesa de Órdenes · Análisis de Estrategia</h1>
          <p className="text-sm text-ss-muted mt-0.5">
            Ejecución directa y confirmación asistida de opciones y acciones en broker real (Alpaca, Webull o IBKR).
          </p>
        </div>
      </div>

      {/* Broker Session Status Bar */}
      <div className="bg-ss-panel border border-ss-border rounded-lg p-4 flex flex-wrap items-center justify-between gap-4">
        <div className="flex items-center gap-3">
          <div className="h-9 w-9 rounded-md bg-ss-brand/10 border border-ss-brand/30 flex items-center justify-center font-bold text-ss-brand tabular-nums text-sm">
            {cleanBroker.slice(0, 3)}
          </div>
          <div>
            <div className="flex items-center gap-2">
              <span className="text-sm font-bold text-ss-text">Broker Activo: {cleanBroker}</span>
              <Badge variant="call">PAPER / SANDBOX</Badge>
              {isLockedByUnknown && <Badge variant="error">CIRCUIT BREAKER</Badge>}
            </div>
            <div className="text-xs text-ss-muted mt-0.5 tabular-nums">
              Cuenta:{' '}
              {selectableAccounts.length > 1 ? (
                <select
                  aria-label="Cuenta de la orden"
                  value={accountChoice || activeAccount?.id || ''}
                  onChange={(e) => setAccountChoice(e.target.value)}
                  className="bg-ss-bg border border-ss-border text-ss-text rounded px-1.5 py-0.5 text-xs"
                >
                  {/* [ORD-UI-01-B] Con varias cuentas del broker de la sesión, la cuenta se elige de forma explícita. */}
                  {!activeAccount && <option value="" disabled>Elija una cuenta…</option>}
                  {selectableAccounts.map((a) => (
                    <option key={a.id} value={a.id}>
                      {a.accountNumber} ({a.totalCashUSD ? `$${a.totalCashUSD.toLocaleString('en-US')}` : 'Sin saldo'})
                    </option>
                  ))}
                </select>
              ) : (
                <span className="text-ss-text font-semibold">
                  {activeAccount ? activeAccount.accountNumber : 'Ninguna seleccionada'}
                </span>
              )}
            </div>
          </div>
        </div>

        <div className="flex items-center gap-6 text-xs tabular-nums">
          <div>
            <span className="text-ss-subtle block">EFECTIVO DISPONIBLE</span>
            <span className="text-sm font-bold text-ss-text">
              {balances.unavailable
                ? '—'
                : `$${(balances.totalCashUSD || 0).toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`}
            </span>
          </div>
          <div>
            <span className="text-ss-subtle block">PODER DE COMPRA</span>
            <span className="text-sm font-bold text-ss-brand">
              {balances.unavailable
                ? '—'
                : `$${(balances.freeBuyingPowerUSD || 0).toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`}
            </span>
          </div>
          <Button size="sm" variant="outline" onClick={() => refreshState()}>
            Refrescar
          </Button>
        </div>
      </div>

      {/* Assisted Order Banner if arrived with preloaded params */}
      {orderParams && (
        <div className="p-3 rounded-lg bg-ss-brand/10 border border-ss-brand/30 text-xs tabular-nums flex items-center justify-between text-ss-text">
          <div className="flex items-center gap-2">
            <span className="text-ss-brand font-bold">ORDEN PRECARGADA DESDE EVALUACIÓN:</span>
            <span>
              {orderParams.strategyType} · {orderParams.underlyingSymbol} ${orderParams.strikePriceUSD.toFixed(2)} Exp: {orderParams.expirationDate}
            </span>
          </div>
          {onClearAssistedOrder && (
            <button
              onClick={onClearAssistedOrder}
              className="text-ss-muted hover:text-ss-text text-xs underline"
            >
              Cancelar / Restablecer orden manual
            </button>
          )}
        </div>
      )}

      {/* Order Entry Form */}
      <div className="grid grid-cols-1 lg:grid-cols-3 gap-6">
        {/* Left Column: Form Controls */}
        <div className="lg:col-span-2 bg-ss-panel border border-ss-border rounded-lg p-5 space-y-5">
          {/* Sub-tabs: Options vs Stock */}
          <div className="flex items-center justify-between border-b border-ss-border/60 pb-3">
            <div className="inline-flex rounded border border-ss-border bg-ss-bg p-1 text-xs">
              <button
                type="button"
                onClick={() => setTradingType('OPTIONS')}
                className={`px-3 py-1.5 rounded transition-colors ${
                  tradingType === 'OPTIONS'
                    ? 'bg-ss-raised text-ss-text font-bold shadow-xs'
                    : 'text-ss-muted hover:text-ss-text'
                }`}
              >
                Estrategias de Opciones (CSP / CC)
              </button>
              <button
                type="button"
                onClick={() => setTradingType('STOCK')}
                className={`px-3 py-1.5 rounded transition-colors ${
                  tradingType === 'STOCK'
                    ? 'bg-ss-raised text-ss-text font-bold shadow-xs'
                    : 'text-ss-muted hover:text-ss-text'
                }`}
              >
                Acciones Directas (Spot)
              </button>
            </div>

            {tradingType === 'OPTIONS' ? (
              <Badge variant={strategyType === 'CASH_SECURED_PUT' ? 'put' : 'call'}>
                {strategyType === 'CASH_SECURED_PUT' ? 'Venta Put (CSP)' : 'Venta Call (CC)'}
              </Badge>
            ) : (
              <Badge variant={stockSide === 'BUY' ? 'call' : 'error'}>
                {stockSide === 'BUY' ? 'Compra Acción' : 'Venta Acción'}
              </Badge>
            )}
          </div>

          {tradingType === 'OPTIONS' ? (
            <div className="space-y-4">
              {/* Strategy Switcher */}
              <div className="flex gap-2">
                <Button
                  type="button"
                  variant="outline"
                  size="sm"
                  onClick={() => setStrategyType('CASH_SECURED_PUT')}
                  className={strategyType === 'CASH_SECURED_PUT' ? 'border-ss-put text-ss-put bg-ss-put/10' : ''}
                >
                  Cash-Secured Put (CSP)
                </Button>
                <Button
                  type="button"
                  variant="outline"
                  size="sm"
                  onClick={() => setStrategyType('COVERED_CALL')}
                  className={strategyType === 'COVERED_CALL' ? 'border-ss-call text-ss-call bg-ss-call/10' : ''}
                >
                  Covered Call (CC)
                </Button>
              </div>

              <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
                <Field
                  label="Símbolo Subyacente"
                  value={symbol}
                  onChange={(e) => setSymbol(e.target.value.toUpperCase())}
                />
                <Field
                  label="Precio Spot Actual"
                  type="number"
                  step="0.01"
                  prefix="$"
                  value={Number.isFinite(spotPrice) ? spotPrice : ''}
                  placeholder="Sin cotización"
                  onChange={(e) => setSpotPrice(e.target.value === '' ? Number.NaN : parseFloat(e.target.value))}
                />
              </div>

              <div className="grid grid-cols-1 sm:grid-cols-3 gap-4">
                <Field
                  label="Precio Strike ($)"
                  type="number"
                  step="0.5"
                  prefix="$"
                  value={Number.isFinite(strikePrice) ? strikePrice : ''}
                  onChange={(e) => setStrikePrice(e.target.value === '' ? Number.NaN : parseFloat(e.target.value))}
                />
                <Field
                  label="Vencimiento"
                  type="date"
                  value={expirationDate}
                  onChange={(e) => setExpirationDate(e.target.value)}
                />
                <Field
                  label="Contratos (x100)"
                  type="number"
                  min="1"
                  value={contracts}
                  onChange={(e) => setContracts(parseInt(e.target.value, 10) || 1)}
                  suffix="ctrs"
                />
              </div>

              <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
                <Field
                  label="Precio Límite de Prima (USD / acción)"
                  type="number"
                  step="0.05"
                  prefix="$"
                  value={Number.isFinite(limitPrice) ? limitPrice : ''}
                  placeholder="Indíquelo"
                  onChange={(e) => setLimitPrice(e.target.value === '' ? Number.NaN : parseFloat(e.target.value))}
                />
                <div className="flex flex-col justify-end text-xs tabular-nums text-ss-subtle pb-2">
                  <span>DTE Estimado: <strong className="text-ss-text">{dte} días</strong></span>
                  <span>Símbolo OCC: <strong className="text-ss-brand">{occSymbol}</strong></span>
                </div>
              </div>
            </div>
          ) : (
            <div className="space-y-4">
              <div className="flex gap-2">
                <Button
                  type="button"
                  variant="outline"
                  size="sm"
                  onClick={() => setStockSide('BUY')}
                  className={stockSide === 'BUY' ? 'border-ss-call text-ss-call bg-ss-call/10 font-bold' : ''}
                >
                  Comprar Acciones (BUY)
                </Button>
                <Button
                  type="button"
                  variant="outline"
                  size="sm"
                  onClick={() => setStockSide('SELL')}
                  className={stockSide === 'SELL' ? 'border-ss-loss text-ss-loss bg-ss-loss/10 font-bold' : ''}
                >
                  Vender Acciones (SELL)
                </Button>
              </div>

              <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
                <Field
                  label="Símbolo de la Acción"
                  value={stockSymbol}
                  onChange={(e) => setStockSymbol(e.target.value.toUpperCase())}
                />
                <Field
                  label="Cantidad de Acciones"
                  type="number"
                  min="1"
                  value={stockQuantity}
                  onChange={(e) => setStockQuantity(parseInt(e.target.value, 10) || 1)}
                  suffix="acciones"
                />
              </div>

              <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
                <div className="space-y-1">
                  <label className="block text-xs text-ss-subtle">Tipo de Orden</label>
                  <select
                    value="LIMIT"
                    disabled
                    className="w-full bg-ss-bg/50 border border-ss-border text-ss-muted rounded p-2 text-xs cursor-not-allowed"
                    title="Las órdenes de acciones directas están restringidas temporalmente a tipo LÍMITE para cálculo exacto de colateral."
                  >
                    <option value="LIMIT">Límite (Limit) - Requerido</option>
                  </select>
                  <span className="text-[10px] text-ss-subtle block">Restringido a LÍMITE para cálculo exacto de colateral.</span>
                </div>

                <Field
                  label="Precio Límite por Acción"
                  type="number"
                  step="0.01"
                  prefix="$"
                  value={Number.isFinite(stockLimitPrice) ? stockLimitPrice : ''}
                  placeholder="Indíquelo"
                  onChange={(e) => setStockLimitPrice(e.target.value === '' ? Number.NaN : parseFloat(e.target.value))}
                />
              </div>
            </div>
          )}

          {/* IBKR Channel selector if applicable */}
          {cleanBroker === 'IBKR' && (
            <div className="p-3 bg-ss-bg rounded border border-ss-border text-xs space-y-2">
              <span className="text-ss-subtle block font-semibold">Canal de Enlace Interactive Brokers:</span>
              <div className="flex gap-4">
                <label className="flex items-center gap-1.5 cursor-pointer">
                  <input
                    type="radio"
                    name="ibkrChannel"
                    value="TWS"
                    checked={ibkrChannel === 'TWS'}
                    onChange={() => setIbkrChannel('TWS')}
                  />
                  <span>TWS Desktop Socket (Puerto 7497)</span>
                </label>
                <label className="flex items-center gap-1.5 cursor-pointer">
                  <input
                    type="radio"
                    name="ibkrChannel"
                    value="GATEWAY"
                    checked={ibkrChannel === 'GATEWAY'}
                    onChange={() => setIbkrChannel('GATEWAY')}
                  />
                  <span>Client Portal Gateway (Puerto 5000)</span>
                </label>
              </div>
            </div>
          )}

          {/* Messages */}
          {errorMsg && (
            <div className="p-3 rounded bg-ss-error/15 border border-ss-error/40 text-xs text-ss-error flex items-center justify-between">
              <span>{errorMsg}</span>
              <button type="button" aria-label="Cerrar" onClick={() => setErrorMsg(null)} className="text-ss-muted hover:text-ss-text">
                <IconClose className="h-3.5 w-3.5" />
              </button>
            </div>
          )}

          {successMsg && (
            <div className="p-3 rounded bg-ss-gain/15 border border-ss-gain/40 text-xs text-ss-gain flex items-center justify-between">
              <span>{successMsg}</span>
              <button type="button" aria-label="Cerrar" onClick={() => setSuccessMsg(null)} className="text-ss-muted hover:text-ss-text">
                <IconClose className="h-3.5 w-3.5" />
              </button>
            </div>
          )}

          {submitResult && (
            <div className="p-3 rounded border border-ss-border bg-ss-bg text-xs space-y-1.5" data-testid="order-result">
              <p className="font-semibold text-ss-text">
                {submitResult.kind === 'RECEIVED' ? `Orden recibida por ${cleanBroker}`
                  : submitResult.kind === 'REJECTED' ? `Orden rechazada por ${cleanBroker}`
                    : submitResult.kind === 'NOT_SENT' ? 'Envío bloqueado: la solicitud no salió de SIXSEVEN'
                      : 'Resultado no confirmado por el broker'}
              </p>
              <p>Contrato: <strong>{submitResult.occSymbol}</strong></p>
              {submitResult.brokerOrderId && <p data-testid="order-result-id">ID del broker: <strong className="[overflow-wrap:anywhere]">{submitResult.brokerOrderId}</strong></p>}
              {submitResult.rawStatus && submitResult.kind === 'RECEIVED' && <p>Estado informado por el broker: <strong>{submitResult.rawStatus}</strong></p>}
              {submitResult.reasonCode && <p>Código: <strong>{submitResult.reasonCode}</strong></p>}
              {submitResult.kind === 'RECEIVED' && submitResult.market && !submitResult.market.isOpen
                && QUEUED_BROKER_STATUSES.has(String(submitResult.rawStatus ?? '').toLowerCase()) && (
                <p className="text-ss-warning" data-testid="order-result-pending-schedule">
                  Pendiente por horario: el broker la mantiene sin ejecutar (estado «{submitResult.rawStatus}») y el mercado estaba cerrado
                  {submitResult.market.nextOpen ? `; próxima apertura ${submitResult.market.nextOpen}` : ''} (reloj del broker, {submitResult.market.observedAt}).
                </p>
              )}
              {(submitResult.kind === 'RECEIVED' || submitResult.kind === 'UNCONFIRMED') && (
                <div className="flex flex-wrap items-center gap-2 pt-1">
                  <Button variant="secondary" size="sm" onClick={handleCheckStatus} isLoading={statusCheck.busy}>Consultar estado en {cleanBroker}</Button>
                  {statusCheck.text && <span role="status" data-testid="order-result-status" className={statusCheck.error ? 'text-ss-warning' : 'text-ss-text'}>{statusCheck.text}</span>}
                </div>
              )}
            </div>
          )}

          {/* [ORD-UI-02] Preflight de solo lectura del servidor: capacidad con fuente y fecha, nivel y contrato. */}
          {preflightFailure && !prepared && (
            <div className="p-3 rounded border border-ss-warning/40 bg-ss-warning/10 text-xs space-y-1" data-testid="order-preflight-failure">
              <p className="font-semibold text-ss-text">Preflight no superado: {preflightFailure.message}</p>
              <ul className="space-y-0.5">
                {(preflightFailure.checks ?? []).map((c) => (
                  <li key={c.id} className={c.ok ? 'text-ss-muted' : 'text-ss-warning'}>{c.ok ? 'Cumple:' : 'No cumple:'} {c.detail}</li>
                ))}
              </ul>
            </div>
          )}
          {prepared && step === 'confirm' && (
            <div className="p-3 rounded border border-ss-border bg-ss-bg text-xs space-y-1.5" data-testid="order-confirmation-summary">
              <p className="font-semibold text-ss-text">Resumen para confirmar</p>
              <p>Cuenta: {activeAccount ? `${activeAccount.broker} · PAPER · …${String(activeAccount.accountNumber ?? '').slice(-4)}` : '—'}</p>
              {tradingType === 'STOCK' ? (
                <>
                  <p>Instrumento: <strong>{prepared.occSymbol}</strong> · acción (spot) · {stockQuantity} {stockQuantity === 1 ? 'acción' : 'acciones'}</p>
                  <p>Acción: <strong>{stockSide === 'BUY' ? 'BUY' : 'SELL'}</strong> ({stockSide === 'BUY' ? 'comprar' : 'vender'}) · orden LIMIT</p>
                  <p>Precio límite: {Number.isFinite(stockLimitPrice) ? `$${stockLimitPrice.toFixed(2)}` : '—'} por acción · {stockSide === 'BUY' ? 'costo estimado' : 'importe estimado'} {money(stockSide === 'BUY' ? prepared.collateralUSD : prepared.premiumUSD)}</p>
                </>
              ) : (
                <>
                  <p>Contrato: <strong>{prepared.occSymbol}</strong> · {strategyType === 'CASH_SECURED_PUT' ? 'Cash-Secured Put' : 'Covered Call'} · {contracts} × 100</p>
                  <p>Acción: <strong>SELL_TO_OPEN</strong> (vender para abrir) · orden LIMIT · vigencia del día</p>
                  <p>Precio límite: {Number.isFinite(limitPrice) ? `$${limitPrice.toFixed(2)}` : '—'} por acción · prima estimada {money(prepared.premiumUSD)}</p>
                </>
              )}
              {prepared.preflight?.capacity && (
                <p data-testid="order-preflight-capacity">
                  {prepared.preflight.capacity.kind === 'CASH'
                    ? `Colateral requerido $${(prepared.preflight.capacity.required / 100).toFixed(2)} · efectivo verificado $${((prepared.preflight.capacity.verified ?? 0) / 100).toFixed(2)}`
                    : `Acciones requeridas ${prepared.preflight.capacity.required} · libres verificadas ${prepared.preflight.capacity.verified ?? '—'}`}
                  {` (fuente ${prepared.preflight.capacity.source}, ${prepared.preflight.capacity.observedAt})`}
                </p>
              )}
              {prepared.preflight?.optionsLevel && (
                <p>Nivel de opciones: {prepared.preflight.optionsLevel.reported ?? '—'} (mínimo {prepared.preflight.optionsLevel.required ?? '—'})</p>
              )}
              {prepared.preflight?.market && (
                <p data-testid="order-market-clock" className={prepared.preflight.market.isOpen ? 'text-ss-muted' : 'text-ss-warning'}>
                  {prepared.preflight.market.isOpen ? 'Mercado abierto' : 'Mercado cerrado'} según el broker
                  {!prepared.preflight.market.isOpen && prepared.preflight.market.nextOpen ? ` · próxima apertura ${prepared.preflight.market.nextOpen}` : ''}
                  {` (${prepared.preflight.market.observedAt}). Que el broker reciba la orden no implica que se ejecute.`}
                </p>
              )}
              <p data-testid="order-token-expiry" className={tokenExpired ? 'text-ss-warning' : 'text-ss-muted'}>
                {tokenExpired ? 'La confirmación caducó: vuelva a revisar la orden.' : `Confirmación válida durante ${secondsLeft} s.`}
              </p>
              {prepared.assignment && (
                <label className="flex items-start gap-2 pt-1 text-ss-text" data-testid="order-assignment-acceptance">
                  <input type="checkbox" className="mt-0.5" checked={assignmentAccepted} disabled={tokenExpired}
                    aria-label="Acepto la obligación de asignación" onChange={(e) => setAssignmentAccepted(e.target.checked)} />
                  <span className="[overflow-wrap:anywhere]">
                    {prepared.assignment.strategy === 'CASH_SECURED_PUT'
                      ? `Acepto que, si se asigna el Put, tendré la obligación de comprar ${prepared.assignment.shares} acciones de ${prepared.assignment.symbol} a $${prepared.assignment.strikeUSD.toFixed(2)} (colateral ${money(prepared.assignment.collateralUSD)}).`
                      : `Acepto que, si se asigna la Call, tendré la obligación de entregar ${prepared.assignment.shares} acciones de ${prepared.assignment.symbol} a $${prepared.assignment.strikeUSD.toFixed(2)}.`}
                  </span>
                </label>
              )}
            </div>
          )}

          {/* Two-step Action Buttons */}
          <div className="pt-2 flex items-center justify-end gap-3">
            {step === 'review' ? (
              <Button
                variant="primary"
                size="md"
                onClick={handleReviewOrder}
                isLoading={isSubmitting}
                disabled={isLockedByUnknown}
              >
                1. Revisar orden y crear intención
              </Button>
            ) : (
              <div className="flex items-center gap-3">
                <Button
                  variant="secondary"
                  size="md"
                  onClick={handleCancelPreparation}
                  disabled={isSubmitting}
                >
                  Modificar Parámetros
                </Button>
                {/* [ORD-UI-02] Con la confirmación caducada no se ofrece transmitir: hay que revisar de nuevo. */}
                {!tokenExpired && (
                  <Button
                    variant="primary"
                    size="md"
                    onClick={handleTransmitOrder}
                    isLoading={isSubmitting}
                    disabled={Boolean(prepared?.assignment) && !assignmentAccepted}
                    className="bg-ss-brand hover:bg-ss-brand/90 font-bold"
                  >
                    2. Confirmar y Transmitir PAPER al Broker
                  </Button>
                )}
              </div>
            )}
          </div>
        </div>

        {/* Right Column: Financial Breakdown & Risk Summary */}
        <div className="bg-ss-panel border border-ss-border rounded-lg p-5 space-y-4">
          <h2 className="font-semibold text-ss-text text-sm border-b border-ss-border/60 pb-3">
            Resumen de Liquidación y Riesgo
          </h2>

          <div className="space-y-3 text-xs tabular-nums">
            <div className="flex justify-between py-1 border-b border-ss-border/30">
              <span className="text-ss-muted">Estrategia</span>
              <span className="font-semibold text-ss-text">
                {tradingType === 'OPTIONS' ? (strategyType === 'COVERED_CALL' ? 'COVERED CALL' : strategyType === 'CASH_SECURED_PUT' ? 'CASH SECURED PUT' : strategyType) : `STOCK ${stockSide}`}
              </span>
            </div>

            <div className="flex justify-between py-1 border-b border-ss-border/30">
              <span className="text-ss-muted">
                {tradingType === 'OPTIONS' ? 'Colateral a Bloquear' : 'Costo Estimado'}
              </span>
              <span className="font-bold text-ss-text">
                {money(tradingType === 'OPTIONS' ? requiredCollateral : (stockLimitPrice * stockQuantity))}
              </span>
            </div>

            <div className="flex justify-between py-1 border-b border-ss-border/30">
              <span className="text-ss-muted">
                {tradingType === 'OPTIONS' ? 'Prima Bruta a Recibir' : 'Acciones Totales'}
              </span>
              <span className="font-bold text-ss-gain">
                {tradingType === 'OPTIONS' ? (Number.isFinite(totalPremium) ? `+$${totalPremium.toFixed(2)} USD` : '—') : `${stockQuantity} acc`}
              </span>
            </div>

            {tradingType === 'OPTIONS' && (
              <>
                <div className="flex justify-between py-1 border-b border-ss-border/30">
                  <span className="text-ss-muted">Punto de Equilibrio (Break-Even)</span>
                  <span className="text-ss-text">{Number.isFinite(breakEven) ? `$${breakEven.toFixed(2)}` : '—'}</span>
                </div>

                <div className="flex justify-between py-1 border-b border-ss-border/30">
                  <span className="text-ss-muted">Colchón OTM / Margen Seguridad</span>
                  <span className="text-ss-brand font-semibold">{Number.isFinite(marginOfSafety) ? `${marginOfSafety.toFixed(2)}%` : '—'}</span>
                </div>

                <div className="grid grid-cols-2 gap-3 pt-2">
                  <div className="bg-ss-bg p-2.5 rounded border border-ss-border">
                    <span className="text-[10px] text-ss-subtle block">Retorno Capital (ROC)</span>
                    <span className="text-sm font-bold text-ss-text">{Number.isFinite(roc) ? `${roc.toFixed(2)}%` : '—'}</span>
                    <span className="text-[10px] text-ss-muted block">En {dte} días</span>
                  </div>
                  <div className="bg-ss-bg p-2.5 rounded border border-ss-border">
                    <span className="text-[10px] text-ss-subtle block">Tasa Anualizada (APR)</span>
                    <span className="text-sm font-bold text-ss-brand">{Number.isFinite(apr) ? `${apr.toFixed(2)}%` : '—'}</span>
                    <span className="text-[10px] text-ss-muted block">Base 365 días</span>
                  </div>
                </div>
              </>
            )}

            <div className="p-3 bg-ss-bg rounded text-[11px] text-ss-subtle leading-relaxed mt-4">
              <p>
                <strong>Garantía de Fallo Cerrado (D0-10):</strong> Ninguna orden es transmitida sin su autorización expresa en el paso 2. El broker ({cleanBroker}) validará en vivo el saldo de efectivo o posición de acciones antes del llenado (fill).
              </p>
            </div>
          </div>
        </div>
      </div>

      {/* Recent Orders in Active Warehouse */}
      <div className="bg-ss-panel border border-ss-border rounded-lg overflow-hidden">
        <div className="p-4 border-b border-ss-border flex items-center justify-between">
          <h3 className="font-bold text-sm text-ss-text">Órdenes Recientes del Almacén</h3>
          <span className="text-xs text-ss-muted tabular-nums">{orders.length} órdenes registradas</span>
        </div>

        <div className="overflow-x-auto">
          <table className="w-full text-xs tabular-nums border-collapse">
            <thead>
              <tr className="border-b border-ss-border bg-ss-raised/60 text-ss-subtle text-[11px]">
                <th className="py-2.5 px-3 text-left">INTENT ID</th>
                <th className="py-2.5 px-3 text-left">ESTRATEGIA</th>
                <th className="py-2.5 px-3 text-left">SÍMBOLO</th>
                <th className="py-2.5 px-3 text-center">CTRS</th>
                <th className="py-2.5 px-3 text-right">PRECIO LÍMITE</th>
                <th className="py-2.5 px-3 text-center">ESTADO</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-ss-border/40">
              {orders.length === 0 ? (
                <tr>
                  <td colSpan={6} className="py-6 text-center text-ss-subtle">
                    No hay órdenes en este almacén aún. Prepare y transmita una orden arriba.
                  </td>
                </tr>
              ) : (
                orders.slice(0, 5).map((ord) => (
                  <tr key={ord.id} className="hover:bg-ss-raised/40">
                    <td className="py-2 px-3 text-ss-brand">{ord.id.slice(0, 16)}...</td>
                    <td className="py-2 px-3">{ord.strategyType}</td>
                    <td className="py-2 px-3 font-medium">{ord.occSymbol || ord.underlyingSymbol || '—'}</td>
                    <td className="py-2 px-3 text-center">{ord.quantity}</td>
                    <td className="py-2 px-3 text-right">${ord.limitPriceUSD.toFixed(2)}</td>
                    <td className="py-2 px-3 text-center">
                      <Badge variant={ord.status === 'FILLED' ? 'gain' : ord.status === 'REJECTED' ? 'error' : 'neutral'}>
                        {ord.status}
                      </Badge>
                    </td>
                  </tr>
                ))
              )}
            </tbody>
          </table>
        </div>
      </div>
    </div>
  );
};
