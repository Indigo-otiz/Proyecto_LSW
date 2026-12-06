import React, { useState, useEffect } from 'react';
import { useApp } from '../context/AppContext';
import { Badge } from '../components/Badge';
import { Button } from '../components/Button';
import { IconClose } from '../components/icons';

export const PortfolioView: React.FC = () => {
  const { balances, orders, datastore, broker, userProfile, refreshState, api } = useApp();
  const [isSyncing, setIsSyncing] = useState(false);
  const [syncNotice, setSyncNotice] = useState<string | null>(null);
  const [ledgerEntries, setLedgerEntries] = useState<any[]>([]);

  const activeAccount = userProfile?.brokerAccounts?.find(
    (a) => a.broker === broker || a.accountNumber === (broker as string)
  );

  const noAccount = !activeAccount;
  const unavailable = noAccount || !!balances.unavailable;
  const money = (v: number) => `$${v.toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;
  const isDemo = activeAccount?.provenance === 'EDUCATIONAL_SIMULATION/DEMO';
  const activeOrders = orders.filter((o) => o.status === 'FILLED' || o.status === 'SUBMITTED');
  const lockedCash = balances.reservedCollateralUSD;
  const totalCash = balances.totalCashUSD;
  const utilizationPercent = totalCash > 0 ? (lockedCash / totalCash) * 100 : 0;

  const loadLedger = async () => {
    try {
      // Sin cuenta de respaldo inventada: sin cuenta activa no se consulta el libro.
      const accRef = activeAccount?.id || activeAccount?.accountNumber;
      if (!accRef) { setLedgerEntries([]); return; }
      const entries = await api.getAccountLedger(accRef);
      setLedgerEntries(entries);
    } catch {}
  };

  useEffect(() => {
    loadLedger();
  }, [broker, orders.length]);

  const handleSyncBalance = async () => {
    setIsSyncing(true);
    setSyncNotice(null);
    let verifyFailure: string | null = null;
    try {
      const accId = activeAccount?.id;
      if (accId) {
        // IBKR exige elegir el canal en cada verificación; esta pantalla solo ofrece TWS (el canal Gateway no está soportado).
        const isIbkr = String(activeAccount?.broker ?? '').toUpperCase().startsWith('IBKR');
        const vRes = await (isIbkr ? api.verifyBrokerAccount(accId, 'TWS') : api.verifyBrokerAccount(accId));
        if (!vRes.success) {
          console.warn('Verificación de cuenta con broker:', vRes.message);
          verifyFailure = vRes.message ?? 'No se pudo verificar el saldo con el broker.';
        }
      }
      await refreshState();
      await loadLedger();
      setSyncNotice(
        (verifyFailure ? `No se pudo verificar con el broker: ${verifyFailure} ` : '') + `Consulta enviada a ${activeAccount?.alias || broker}; se muestran los últimos datos recibidos (si falló, conservan el valor anterior). Caja: $${balances.totalCashUSD.toLocaleString('en-US', { minimumFractionDigits: 2 })} USD · Poder de Compra: $${balances.freeBuyingPowerUSD.toLocaleString('en-US', { minimumFractionDigits: 2 })} USD`
      );
      setTimeout(() => setSyncNotice(null), verifyFailure ? 20000 : 5000);
    } catch (err: any) {
      setSyncNotice(`Error al sincronizar: ${err.message || 'Error de red'}`);
    } finally {
      setIsSyncing(false);
    }
  };

  return (
    <div className="space-y-6">
      {/* View Header with Broker Sync Action */}
      <div className="flex flex-col md:flex-row md:items-center justify-between gap-4 border-b border-ss-border pb-4">
        <div>
          <span className="text-xs tabular-nums text-ss-brand uppercase tracking-wider">Contabilidad Estricta</span>
          <h1 className="text-2xl font-bold text-ss-text">Cartera, Caja y Colaterales</h1>
          <p className="text-sm text-ss-muted mt-0.5">
            Desglose de liquidez, colateral retenido para Cash-Secured Puts y registro de doble entrada de caja.
          </p>
        </div>

        <div className="flex items-center gap-3">
          <div className="hidden sm:flex flex-col items-end text-right tabular-nums text-[11px] text-ss-subtle">
            <span className="text-ss-text font-semibold">{activeAccount ? activeAccount.alias : 'Sin cuenta vinculada'}</span>
            <span>{activeAccount ? `Cuenta: ${activeAccount.accountNumber} · ${isDemo ? 'DEMO educativa (simulación)' : 'Modo PAPER'}` : 'Vincule una cuenta PAPER en Conexiones'}</span>
          </div>
          <Button
            type="button"
            variant="primary"
            className="text-xs font-semibold py-2 px-3.5 whitespace-nowrap"
            onClick={handleSyncBalance}
            isLoading={isSyncing}
            disabled={noAccount}
          >
            Sincronizar Saldo en Vivo con Broker
          </Button>
        </div>
      </div>

      {/* Sync feedback notification */}
      {syncNotice && (
        <div className="p-3 rounded-lg border border-ss-brand/40 bg-ss-brand/10 text-xs tabular-nums text-ss-brand flex items-center justify-between animate-in fade-in duration-150">
          <span>{syncNotice}</span>
          <button onClick={() => setSyncNotice(null)} className="text-ss-muted hover:text-ss-text ml-2" aria-label="Cerrar"><IconClose /></button>
        </div>
      )}

      {/* Main KPI Row */}
      <div className="grid grid-cols-1 md:grid-cols-3 gap-5">
        <div className="bg-ss-panel border border-ss-border rounded-lg p-5 shadow-xs">
          <div className="flex justify-between items-center">
            <span className="text-xs tabular-nums text-ss-subtle uppercase">Saldo Total en Efectivo</span>
            {noAccount
              ? <Badge variant="neutral" size="sm">SIN CUENTA</Badge>
              : isDemo
                ? <Badge variant="neutral" size="sm">DEMO · SIMULACIÓN</Badge>
                : <Badge variant="brand" size="sm">PAPER LIVE</Badge>}
          </div>
          <p className="text-3xl font-bold tabular-nums text-ss-text mt-2">
            {unavailable ? 'No disponible' : money(balances.totalCashUSD)}
          </p>
          <p className="text-xs text-ss-subtle mt-1 tabular-nums">
            {noAccount ? 'Sin cuenta vinculada: no hay saldo que mostrar' : `Moneda base: USD · ${activeAccount?.alias}`}
          </p>
        </div>

        <div className="bg-ss-panel border border-ss-border rounded-lg p-5 shadow-xs">
          <div className="flex justify-between items-center">
            <span className="text-xs tabular-nums text-ss-subtle uppercase">Colateral Retenido (CSP)</span>
            <Badge variant="neutral" size="sm">GARANTÍA 100%</Badge>
          </div>
          <p className="text-3xl font-bold tabular-nums text-ss-warning mt-2">
            {unavailable ? 'No disponible' : money(balances.reservedCollateralUSD)}
          </p>
          <p className="text-xs text-ss-subtle mt-1 tabular-nums">Garantía en efectivo para huelga de Puts</p>
        </div>

        <div className="bg-ss-panel border border-ss-border rounded-lg p-5 shadow-xs">
          <div className="flex justify-between items-center">
            <span className="text-xs tabular-nums text-ss-subtle uppercase">Poder de Compra Libre</span>
            <Badge variant={unavailable ? 'neutral' : 'brand'} size="sm">{unavailable ? 'NO DISPONIBLE' : 'DISPONIBLE'}</Badge>
          </div>
          <p className="text-3xl font-bold tabular-nums text-ss-gain mt-2">
            {unavailable ? 'No disponible' : money(balances.freeBuyingPowerUSD)}
          </p>
          <p className="text-xs text-ss-subtle mt-1 tabular-nums">Efectivo no comprometido para nuevas órdenes</p>
        </div>
      </div>

      {/* Capital Utilization Progress */}
      <div className="bg-ss-panel border border-ss-border rounded-lg p-5 space-y-3">
        <div className="flex justify-between items-center text-xs tabular-nums">
          <span className="font-semibold text-ss-text">Utilización de Margen y Colateral</span>
          <span className="text-ss-brand font-bold">{unavailable ? 'No disponible' : `${utilizationPercent.toFixed(1)}% Comprometido`}</span>
        </div>
        <div className="h-3 w-full bg-ss-bg rounded-full overflow-hidden border border-ss-border">
          <div
            className="h-full bg-ss-warning transition-all duration-300"
            style={{ width: `${Math.min(100, utilizationPercent)}%` }}
          />
        </div>
        <div className="flex justify-between text-[11px] tabular-nums text-ss-subtle">
          <span>0% Utilizado</span>
          <span>50%</span>
          <span>100% (Límite Máximo sin Apalancamiento)</span>
        </div>
      </div>

      {/* Active Options Positions Table */}
      <div className="bg-ss-panel border border-ss-border rounded-lg overflow-hidden">
        <div className="p-4 border-b border-ss-border flex items-center justify-between">
          <h2 className="font-semibold text-ss-text text-sm">Posiciones Activas de Opciones</h2>
          <Badge variant="neutral">{activeOrders.length} Posiciones</Badge>
        </div>

        <div className="overflow-x-auto">
          <table className="w-full text-xs tabular-nums border-collapse">
            <thead>
              <tr className="border-b border-ss-border bg-ss-raised/60 text-ss-subtle text-[11px]">
                <th className="py-2.5 px-4 text-left">ESTRATEGIA</th>
                <th className="py-2.5 px-4 text-left">CONTRATO OCC</th>
                <th className="py-2.5 px-center">CONTRATOS</th>
                <th className="py-2.5 px-right">PRIMA CAPTURADA</th>
                <th className="py-2.5 px-right">COLATERAL ASIGNADO</th>
                <th className="py-2.5 px-center">ESTADO RIESGO</th>
              </tr>
            </thead>

            <tbody className="divide-y divide-ss-border/40">
              {activeOrders.length === 0 ? (
                <tr>
                  <td colSpan={6} className="py-8 text-center text-ss-subtle">
                    No hay contratos de opciones abiertos actualmente en este almacén ({datastore === 'POSTGRES_SUPABASE' ? 'PostgreSQL' : 'MongoDB'}).
                  </td>
                </tr>
              ) : (
                activeOrders.map((o) => (
                  <tr key={o.id || o.clientIntentId} className="hover:bg-ss-raised/30">
                    <td className="py-3 px-4">
                      <Badge
                        variant={
                          o.strategyType === 'SPOT_STOCK'
                            ? 'neutral'
                            : o.strategyType === 'CASH_SECURED_PUT'
                            ? 'put'
                            : 'call'
                        }
                      >
                        {o.strategyType === 'SPOT_STOCK'
                          ? 'SPOT'
                          : o.strategyType === 'CASH_SECURED_PUT'
                          ? 'CSP'
                          : 'CC'}
                      </Badge>
                    </td>
                    <td className="py-3 px-4 font-bold text-ss-text">{o.occSymbol || o.underlyingSymbol || '—'}</td>
                    <td className="py-3 px-4 text-center">
                      {o.strategyType === 'SPOT_STOCK' ? `${o.quantity} acc.` : `${o.quantity} (x100)`}
                    </td>
                    <td className="py-3 px-4 text-right text-ss-gain font-semibold">
                      ${(o.strategyType === 'SPOT_STOCK'
                        ? o.limitPriceUSD * o.quantity
                        : o.limitPriceUSD * 100 * o.quantity
                      ).toFixed(2)}
                    </td>
                    <td className="py-3 px-4 text-right text-ss-warning font-semibold">
                      ${o.requiredCollateralUSD.toFixed(2)}
                    </td>
                    <td className="py-3 px-4 text-center">
                      <span className="text-ss-gain font-bold text-[11px]">OTM (Seguro)</span>
                    </td>
                  </tr>
                ))
              )}
            </tbody>
          </table>
        </div>
      </div>

      {/* Double-entry Cash Ledger Audit Log */}
      <div className="bg-ss-panel border border-ss-border rounded-lg overflow-hidden">
        <div className="p-4 border-b border-ss-border flex items-center justify-between">
          <div>
            <h2 className="font-semibold text-ss-text text-sm">Libro Mayor de Caja (Double-Entry Ledger)</h2>
            <p className="text-[11px] text-ss-subtle mt-0.5">
              Auditoría inmutable de reservas y liberaciones de colateral para opciones.
            </p>
          </div>
          <Badge variant="brand" size="sm">{ledgerEntries.length} Movimientos</Badge>
        </div>

        <div className="overflow-x-auto">
          <table className="w-full text-xs tabular-nums border-collapse">
            <thead>
              <tr className="border-b border-ss-border bg-ss-raised/60 text-ss-subtle text-[11px]">
                <th className="py-2 px-4 text-left">FECHA / HORA</th>
                <th className="py-2 px-4 text-left">TIPO MOVIMIENTO</th>
                <th className="py-2 px-4 text-right">MONTO</th>
                <th className="py-2 px-4 text-right">SALDO RESULTANTE</th>
                <th className="py-2 px-4 text-left">DESCRIPCIÓN / REF</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-ss-border/40">
              {ledgerEntries.length === 0 ? (
                <tr>
                  <td colSpan={5} className="py-6 text-center text-ss-subtle">
                    Sin movimientos contables registrados aún en el libro mayor. Al emitir una orden CSP, se registrará aquí la retención de colateral.
                  </td>
                </tr>
              ) : (
                ledgerEntries.map((e, idx) => {
                  const isDebit = e.movementType === 'RESERVE_COLLATERAL' || e.movementType === 'WITHDRAWAL';
                  return (
                    <tr key={e.id || idx} className="hover:bg-ss-raised/30">
                      <td className="py-2.5 px-4 text-ss-subtle">{new Date(e.createdAt || Date.now()).toLocaleTimeString()}</td>
                      <td className="py-2.5 px-4">
                        <Badge variant={isDebit ? 'warning' : 'gain'} size="sm">
                          {e.movementType}
                        </Badge>
                      </td>
                      <td className={`py-2.5 px-4 text-right font-semibold ${isDebit ? 'text-ss-warning' : 'text-ss-gain'}`}>
                        {isDebit ? '-' : '+'}${((e.amountCents || 0) / 100).toFixed(2)} USD
                      </td>
                      <td className="py-2.5 px-4 text-right text-ss-text">
                        ${((e.balanceAfterCents || 0) / 100).toFixed(2)} USD
                      </td>
                      <td className="py-2.5 px-4 text-ss-muted truncate max-w-xs" title={e.description || e.referenceId}>
                        {e.description || e.referenceId || 'Transacción de sistema'}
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
