import React, { useState, useEffect, useRef } from 'react';
import { useApp } from '../../context/AppContext';
import { Button } from '../../components/Button';
import { Badge } from '../../components/Badge';
import { Field } from '../../components/Field';
import { IconClose } from '../../components/icons';
import type { OptionQuote } from '../../types';
import type { OrderPreviewParams } from '../screener/OrderPreviewModal';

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
  initialSpot = 224.23,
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
  const [spotPrice, setSpotPrice] = useState(initialSpot);
  const [strikePrice, setStrikePrice] = useState(
    orderParams?.strikePriceUSD || initialOption?.strike || 210.0
  );
  const [expirationDate, setExpirationDate] = useState(
    orderParams?.expirationDate || initialOption?.expiration || new Date(Date.now() + 20 * 86_400_000).toISOString().slice(0, 10)
  );
  const [contracts, setContracts] = useState(orderParams?.contractsCount || 1);
  const [limitPrice, setLimitPrice] = useState(
    orderParams?.limitPriceUSD || initialOption?.mid || 3.50
  );

  // Stock fields
  const [stockSymbol, setStockSymbol] = useState(symbol);
  const [stockSide, setStockSide] = useState<'BUY' | 'SELL'>('BUY');
  const [stockQuantity, setStockQuantity] = useState(100);
  const [stockOrderType, setStockOrderType] = useState<'LIMIT' | 'MARKET'>('LIMIT');
  const [stockLimitPrice, setStockLimitPrice] = useState(spotPrice);

  // Two-step execution state
  const [step, setStep] = useState<'review' | 'confirm'>('review');
  const [prepared, setPrepared] = useState<{
    intentId: string;
    token: string;
    clientOrderId: string;
    occSymbol: string;
    collateralUSD: number;
    premiumUSD: number;
  } | null>(null);
  const [isSubmitting, setIsSubmitting] = useState(false);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);
  const [successMsg, setSuccessMsg] = useState<string | null>(null);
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
  const marginOfSafety = spotPrice > 0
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

    if (tradingType === 'STOCK') {
      if (!stockSymbol.trim()) {
        setErrorMsg('Introduzca el símbolo de la acción a operar.');
        return;
      }
      if (stockQuantity <= 0) {
        setErrorMsg('La cantidad de acciones debe ser mayor a 0.');
        return;
      }
      if (stockLimitPrice <= 0) {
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

        if (!confirmation.success || !confirmation.data) {
          setErrorMsg(confirmation.error || 'No se pudo obtener el token de confirmación.');
          return;
        }

        setPrepared({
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

    setIsSubmitting(true);
    setErrorMsg(null);
    setSuccessMsg(null);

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

      if (!confirmation.success || !confirmation.data) {
        setErrorMsg(confirmation.error || 'No se pudo obtener el token de confirmación.');
        return;
      }

      setPrepared({
        intentId: created.data.id,
        token: confirmation.data.confirmationToken,
        clientOrderId,
        occSymbol,
        collateralUSD: requiredCollateral,
        premiumUSD: totalPremium,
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

        if (subStatus === 'ACCEPTED') {
          setSuccessMsg(`¡Orden transmitida y aceptada por el broker ${cleanBroker}! ID: ${brokerOrderId || 'N/A'}`);
          idRef.current = null;
          setPrepared(null);
          setStep('review');
          await refreshState();
          if (onOrderSubmitted) onOrderSubmitted();
        } else if (subStatus === 'REJECTED') {
          setErrorMsg(`Orden rechazada por el broker ${cleanBroker}: ${errorReason || 'Preflight o validación rechazada por el broker'}.`);
          idRef.current = null;
          setPrepared(null);
          setStep('review');
          await refreshState();
        } else if (subStatus === 'UNKNOWN') {
          setErrorMsg(`Estado incierto en el broker ${cleanBroker}: ${errorReason || 'Tiempo de espera agotado o error de comunicación'}. Verifique la orden antes de reintentar.`);
          idRef.current = null;
          setPrepared(null);
          setStep('review');
        } else {
          setErrorMsg(`Respuesta no concluyente del broker (${subStatus || 'desconocido'}): ${errorReason || 'Verifique el estado de la cuenta'}`);
          idRef.current = null;
          setPrepared(null);
          setStep('review');
        }
      } else {
        setErrorMsg(
          res.code === 'TRANSMISSION_DISABLED'
            ? 'La transmisión de órdenes está deshabilitada en este entorno (modo simulación).'
            : res.error || 'Error reportado por el broker al transmitir.'
        );
      }
    } catch (err) {
      setIsSubmitting(false);
      setErrorMsg(err instanceof Error ? err.message : 'Error de comunicación al transmitir orden.');
    }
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
                  value={accountChoice || activeAccount?.id || ''}
                  onChange={(e) => setAccountChoice(e.target.value)}
                  className="bg-ss-bg border border-ss-border text-ss-text rounded px-1.5 py-0.5 text-xs"
                >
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
                  value={spotPrice}
                  onChange={(e) => setSpotPrice(parseFloat(e.target.value) || 0)}
                />
              </div>

              <div className="grid grid-cols-1 sm:grid-cols-3 gap-4">
                <Field
                  label="Precio Strike ($)"
                  type="number"
                  step="0.5"
                  prefix="$"
                  value={strikePrice}
                  onChange={(e) => setStrikePrice(parseFloat(e.target.value) || 0)}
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
                  value={limitPrice}
                  onChange={(e) => setLimitPrice(parseFloat(e.target.value) || 0)}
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
                  value={stockLimitPrice}
                  onChange={(e) => setStockLimitPrice(parseFloat(e.target.value) || 0)}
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
                <Button
                  variant="primary"
                  size="md"
                  onClick={handleTransmitOrder}
                  isLoading={isSubmitting}
                  className="bg-ss-brand hover:bg-ss-brand/90 font-bold"
                >
                  2. Confirmar y Transmitir PAPER al Broker
                </Button>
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
                ${(tradingType === 'OPTIONS' ? requiredCollateral : (stockLimitPrice * stockQuantity)).toLocaleString('en-US', { minimumFractionDigits: 2 })} USD
              </span>
            </div>

            <div className="flex justify-between py-1 border-b border-ss-border/30">
              <span className="text-ss-muted">
                {tradingType === 'OPTIONS' ? 'Prima Bruta a Recibir' : 'Acciones Totales'}
              </span>
              <span className="font-bold text-ss-gain">
                {tradingType === 'OPTIONS' ? `+$${totalPremium.toFixed(2)} USD` : `${stockQuantity} acc`}
              </span>
            </div>

            {tradingType === 'OPTIONS' && (
              <>
                <div className="flex justify-between py-1 border-b border-ss-border/30">
                  <span className="text-ss-muted">Punto de Equilibrio (Break-Even)</span>
                  <span className="text-ss-text">${breakEven.toFixed(2)}</span>
                </div>

                <div className="flex justify-between py-1 border-b border-ss-border/30">
                  <span className="text-ss-muted">Colchón OTM / Margen Seguridad</span>
                  <span className="text-ss-brand font-semibold">{marginOfSafety.toFixed(2)}%</span>
                </div>

                <div className="grid grid-cols-2 gap-3 pt-2">
                  <div className="bg-ss-bg p-2.5 rounded border border-ss-border">
                    <span className="text-[10px] text-ss-subtle block">Retorno Capital (ROC)</span>
                    <span className="text-sm font-bold text-ss-text">{roc.toFixed(2)}%</span>
                    <span className="text-[10px] text-ss-muted block">En {dte} días</span>
                  </div>
                  <div className="bg-ss-bg p-2.5 rounded border border-ss-border">
                    <span className="text-[10px] text-ss-subtle block">Tasa Anualizada (APR)</span>
                    <span className="text-sm font-bold text-ss-brand">{apr.toFixed(2)}%</span>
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
