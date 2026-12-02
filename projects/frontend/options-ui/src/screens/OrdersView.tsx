import React, { useState } from 'react';
import { useApp } from '../context/AppContext';
import { Button } from '../components/Button';
import { Badge } from '../components/Badge';
import { IconCheck, IconClose, IconRefresh } from '../components/icons';

export const OrdersView: React.FC = () => {
  const { orders, isLockedByUnknown, refreshState } = useApp();
  const [isReconciling, setIsReconciling] = useState(false);
  const [reconcileResult, setReconcileResult] = useState<string | null>(null);

  const handleReconcile = async () => {
    setIsReconciling(true);
    // Simulates institutional query to broker status endpoint
    await new Promise((resolve) => setTimeout(resolve, 1200));
    await refreshState();
    setIsReconciling(false);
    setReconcileResult('Conciliación ejecutada: Se consultó el estado definitivo del broker.');
  };

  return (
    <div className="space-y-6">
      {/* View Header */}
      <div className="flex flex-wrap items-center justify-between gap-4">
        <div>
          <span className="text-xs tabular-nums text-ss-brand uppercase tracking-wider">Durable Intent Journal</span>
          <h1 className="text-2xl font-bold text-ss-text">Registro de Órdenes y Ejecuciones</h1>
          <p className="text-sm text-ss-muted mt-0.5">
            Trazabilidad de intenciones idempotentes, reservas de colateral y conciliación de fills con el broker paper.
          </p>
        </div>

        <div className="flex items-center gap-3">
          <Button variant="secondary" size="sm" onClick={() => refreshState()}>
            <IconRefresh className="mr-1 h-3.5 w-3.5" />Refrescar Journal
          </Button>
          {isLockedByUnknown ? (
            <Button
              variant="danger"
              size="sm"
              onClick={handleReconcile}
              isLoading={isReconciling}
            >
              Conciliar Estado con Broker
            </Button>
          ) : null}
        </div>
      </div>

      {reconcileResult ? (
        <div className="p-3 rounded bg-ss-brand/10 border border-ss-brand/30 text-xs tabular-nums text-ss-brand flex items-center justify-between">
          <span>{reconcileResult}</span>
          <button onClick={() => setReconcileResult(null)} className="text-ss-muted hover:text-ss-text" aria-label="Cerrar"><IconClose /></button>
        </div>
      ) : null}

      {/* Circuit Breaker Warning if UNKNOWN order exists */}
      {isLockedByUnknown ? (
        <div className="p-4 rounded-lg bg-ss-error/15 border border-ss-error/40 text-xs tabular-nums space-y-2">
          <div className="flex items-center gap-2 text-ss-error font-bold">
            <span className="h-2.5 w-2.5 rounded-full bg-ss-error animate-ping" />
            <span>ALERTA DE SEGURIDAD CRÍTICA: CIRCUIT BREAKER ACTIVADO (HTTP 423)</span>
          </div>
          <p className="text-ss-text leading-relaxed">
            Se ha registrado una orden en estado <span className="font-bold text-ss-error">UNKNOWN</span> debido a un timeout o respuesta ambigua de red con el broker. Para prevenir ejecuciones duplicadas no intencionadas (doble gasto de colateral), la cuenta se encuentra bloqueada para nuevas operaciones hasta que se concilie explícitamente el estado definitivo del broker.
          </p>
        </div>
      ) : null}

      {/* Orders Journal Table */}
      <div className="bg-ss-panel border border-ss-border rounded-lg overflow-hidden">
        <div className="overflow-x-auto">
          <table className="w-full text-xs tabular-nums border-collapse">
            <thead>
              <tr className="border-b border-ss-border bg-ss-raised/60 text-ss-subtle text-[11px]">
                <th className="py-3 px-4 text-left">FECHA / HORA</th>
                <th className="py-3 px-4 text-left">INTENT ID</th>
                <th className="py-3 px-4 text-left">ESTRATEGIA</th>
                <th className="py-3 px-4 text-left">SÍMBOLO / OCC</th>
                <th className="py-3 px-4 text-left">LADO</th>
                <th className="py-3 px-4 text-center">CTRS</th>
                <th className="py-3 px-4 text-right">PRECIO LÍMITE</th>
                <th className="py-3 px-4 text-right">COLATERAL</th>
                <th className="py-3 px-4 text-center">ESTADO</th>
                <th className="py-3 px-4 text-center">FILL RECONCILIADO</th>
              </tr>
            </thead>

            <tbody className="divide-y divide-ss-border/40">
              {orders.length === 0 ? (
                <tr>
                  <td colSpan={10} className="py-8 text-center text-ss-subtle">
                    No hay órdenes registradas aún en este almacén. Ejecute una simulación y transmita una orden PAPER.
                  </td>
                </tr>
              ) : (
                orders.map((order) => {
                  const isUnknown = order.status === 'UNKNOWN';
                  const isFilled = order.status === 'FILLED';
                  const isRejected = order.status === 'REJECTED';

                  return (
                    <tr
                      key={order.id || order.clientIntentId}
                      className={`hover:bg-ss-raised/30 transition-colors ${
                        isUnknown ? 'bg-ss-error/10' : ''
                      }`}
                    >
                      <td className="py-3 px-4 text-ss-muted">
                        {order.createdAt ? new Date(order.createdAt).toLocaleTimeString() : 'Reciente'}
                      </td>
                      <td className="py-3 px-4 text-ss-subtle tabular-nums text-[11px]" title={order.clientIntentId}>
                        {order.clientIntentId.substring(0, 12)}...
                      </td>
                      <td className="py-3 px-4">
                        <Badge
                          variant={
                            order.strategyType === 'SPOT_STOCK'
                              ? 'neutral'
                              : order.strategyType === 'CASH_SECURED_PUT'
                              ? 'put'
                              : 'call'
                          }
                          size="sm"
                        >
                          {order.strategyType === 'SPOT_STOCK'
                            ? 'SPOT'
                            : order.strategyType === 'CASH_SECURED_PUT'
                            ? 'CSP'
                            : 'CC'}
                        </Badge>
                      </td>
                      <td className="py-3 px-4 font-bold text-ss-text">
                        {order.occSymbol || order.underlyingSymbol || '—'}
                      </td>
                      <td className="py-3 px-4 text-ss-call">
                        {order.side}
                      </td>
                      <td className="py-3 px-4 text-center font-bold">
                        {order.quantity}
                      </td>
                      <td className="py-3 px-4 text-right text-ss-gain">
                        ${order.limitPriceUSD.toFixed(2)}
                      </td>
                      <td className="py-3 px-4 text-right text-ss-warning font-semibold">
                        ${order.requiredCollateralUSD.toFixed(2)}
                      </td>
                      <td className="py-3 px-4 text-center">
                        <Badge
                          variant={
                            isFilled ? 'brand' : isUnknown ? 'error' : isRejected ? 'error' : 'warning'
                          }
                          size="sm"
                        >
                          {order.status}
                        </Badge>
                      </td>
                      <td className="py-3 px-4 text-center">
                        {order.reconciledFill ? (
                          <span className="text-ss-gain font-bold text-xs" title="Único crédito conciliado">
                            <IconCheck className="mr-1 h-3 w-3" />Fill Contabilizado
                          </span>
                        ) : isFilled ? (
                          <span className="text-ss-subtle text-xs">Pendiente de Libro</span>
                        ) : (
                          <span className="text-ss-subtle text-xs">—</span>
                        )}
                      </td>
                    </tr>
                  );
                })
              )}
            </tbody>
          </table>
        </div>
      </div>
    </div>
  );
};
