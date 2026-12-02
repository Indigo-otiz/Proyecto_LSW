import React from 'react';
import { useApp } from '../context/AppContext';
import { Badge } from './Badge';
import { IconAlert, IconLock, IconMoon, IconSun } from './icons';

/**
 * NAV-06: presentación protegida del número de cuenta. Muestra como máximo los últimos cuatro caracteres; si el número
 * tiene cuatro o menos, se oculta entero. Se deriva al renderizar: el perfil, la cuenta seleccionada y lo que se envía
 * a las APIs conservan el valor original.
 */
export function maskAccountNumber(accountNumber: string | null | undefined): string | null {
  const raw = String(accountNumber ?? '').trim();
  if (!raw) return null;
  return raw.length > 4 ? `••••${raw.slice(-4)}` : '••••';
}

/** El alias que repite el número completo tampoco lo revela en la cabecera (el alias original no se modifica). */
export function maskAliasForHeader(alias: string, accountNumber: string | null | undefined): string {
  const raw = String(accountNumber ?? '').trim();
  const masked = maskAccountNumber(raw);
  return raw && masked ? alias.split(raw).join(masked) : alias;
}

export const Header: React.FC<{ onNavigateToOrders?: () => void }> = ({ onNavigateToOrders }) => {
  const {
    datastore,
    broker,
    balances,
    isLockedByUnknown,
    traderName,
    theme,
    toggleTheme,
    logout,
    userProfile,
  } = useApp();

  const activeAccountInfo = userProfile?.brokerAccounts?.find((a) => {
    if (a.broker === broker || a.accountNumber === (broker as string)) return true;
    const cleanA = a.broker.replace('_PAPER', '').replace('_GATEWAY', '');
    const cleanB = String(broker).replace('_PAPER', '').replace('_GATEWAY', '');
    return cleanA === cleanB;
  });

  return (
    <header className="border-b border-ss-border bg-ss-panel/80 backdrop-blur sticky top-0 z-20">
      {/* Circuit breaker alert banner if active */}
      {isLockedByUnknown ? (
        <div role="alert" className="bg-ss-error/20 border-b border-ss-error/40 px-3 sm:px-6 py-2 text-xs tabular-nums text-ss-error flex flex-wrap items-center justify-between gap-2">
          <span className="flex items-center gap-2">
            <span className="h-2 w-2 rounded-full bg-ss-error animate-ping" />
            <strong>CIRCUIT BREAKER ACTIVADO (HTTP 423 ACCOUNT LOCKED):</strong> Se detectó al menos una orden en estado UNKNOWN. No se permiten nuevas transmisiones hacia el broker hasta su conciliación.
          </span>
          <span className="flex shrink-0 items-center gap-2">
            {onNavigateToOrders && (
              <button type="button" onClick={onNavigateToOrders} className="rounded border border-ss-error/50 bg-ss-panel px-2 py-0.5 font-semibold text-ss-text hover:border-ss-error">
                Ver mis órdenes
              </button>
            )}
            <Badge variant="error" size="sm">FALLO CONSERVADOR</Badge>
          </span>
        </div>
      ) : null}

      <div className="px-3 sm:px-6 py-3 flex flex-wrap items-center justify-between gap-3">
        {/* Left: Datastore (Session Locked) & Broker selector */}
        <div className="flex flex-wrap items-center gap-3">
          {/* Datastore: Session Locked badge */}
          <div className="flex items-center gap-1.5 text-xs">
            <span className="text-ss-subtle tabular-nums text-[11px]">BD Sesión:</span>
            <div className="inline-flex items-center gap-1.5 px-2.5 py-1 rounded border border-ss-brand/30 bg-ss-brand/10 text-xs tabular-nums text-ss-brand font-semibold shadow-2xs" title="Almacén de datos fijado para esta sesión contable">
              <IconLock className="h-3.5 w-3.5" />
              <span>{datastore === 'POSTGRES_SUPABASE' ? 'PostgreSQL / Supabase' : 'MongoDB'}</span>
            </div>
          </div>

          <div className="h-4 w-px bg-ss-border/60" />

          {/* Broker Activo (Indicador de solo lectura, editable únicamente en Administración de Conexiones) */}
          <div className="flex items-center gap-1.5 text-xs text-ss-subtle">
            <span className="tabular-nums text-[11px]">Broker Activo:</span>
            {activeAccountInfo ? (
              <div
                className="inline-flex items-center gap-2 px-2.5 py-1 rounded border border-ss-border bg-ss-raised text-xs tabular-nums text-ss-text shadow-2xs"
                title="Broker activo para ejecución contable. Para cambiarlo, dirígete a la pestaña de Conexiones."
              >
                <span className="h-2 w-2 rounded-full bg-ss-gain animate-pulse" />
                <span className="font-semibold text-ss-brand">{maskAliasForHeader(activeAccountInfo.alias, activeAccountInfo.accountNumber)}</span>
                {maskAccountNumber(activeAccountInfo.accountNumber) && (
                  <span className="text-ss-muted" data-testid="header-account-mask">({maskAccountNumber(activeAccountInfo.accountNumber)})</span>
                )}
              </div>
            ) : (
              <div
                className="inline-flex items-center gap-1.5 px-2.5 py-1 rounded border border-ss-border bg-ss-raised text-xs tabular-nums text-ss-muted"
                title="Configura tu cuenta de broker en la pestaña de Conexiones"
              >
                <IconAlert className="h-3.5 w-3.5" />
                <span>Sin Cuenta Vinculada</span>
              </div>
            )}
          </div>
        </div>

        {/* Right: Balances, Trader, Theme and Logout */}
        <div className="flex flex-wrap items-center gap-3">
          {/* Cash ledger snapshot */}
          <div className="flex flex-wrap items-center gap-3 tabular-nums text-xs">
            <div className="flex flex-col items-end">
              <span className="text-[10px] text-ss-subtle uppercase">Caja Total</span>
              <span className="font-semibold text-ss-text">
                {balances.unavailable ? 'No disponible' : `$${balances.totalCashUSD.toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`}
              </span>
            </div>
            <div className="flex flex-col items-end">
              <span className="text-[10px] text-ss-subtle uppercase">Colateral Bloqueado</span>
              <span className="font-semibold text-ss-warning">
                {balances.unavailable ? 'No disponible' : `$${balances.reservedCollateralUSD.toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`}
              </span>
            </div>
            <div className="flex flex-col items-end">
              <span className="text-[10px] text-ss-subtle uppercase">Poder de Compra</span>
              <span className="font-semibold text-ss-gain">
                {balances.unavailable ? 'No disponible' : `$${balances.freeBuyingPowerUSD.toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`}
              </span>
            </div>
          </div>

          <div className="h-6 w-px bg-ss-border/60" />

          {/* Trader badge */}
          <div className="flex items-center gap-2">
            <div className="h-7 w-7 rounded-full bg-ss-raised border border-ss-border flex items-center justify-center text-xs tabular-nums font-bold text-ss-brand">
              T7
            </div>
            <div className="text-left text-xs">
              <p className="font-medium text-ss-text leading-tight">{traderName}</p>
              <p className="text-[10px] text-ss-subtle tabular-nums">{activeAccountInfo ? `Cuenta PAPER · Nivel ${((activeAccountInfo as any).optionsLevel ?? 0) > 0 ? (activeAccountInfo as any).optionsLevel : 'no informado'}` : 'Sin cuenta · nivel no disponible'}</p>
            </div>
          </div>

          {/* Theme button */}
          <button
            onClick={toggleTheme}
            className="p-1.5 rounded border border-ss-border text-ss-muted hover:text-ss-text bg-ss-bg text-xs tabular-nums"
            title="Cambiar Tema"
            aria-label={theme === 'dark' ? 'Cambiar a tema claro' : 'Cambiar a tema oscuro'}
          >
            {theme === 'dark' ? <IconSun /> : <IconMoon />}
          </button>

          {/* Logout button */}
          <button
            onClick={logout}
            className="px-2.5 py-1 rounded border border-ss-border text-xs tabular-nums text-ss-subtle hover:text-ss-error hover:border-ss-error/40 transition-colors"
            title="Cerrar Sesión Contable"
          >
            Salir
          </button>
        </div>
      </div>
    </header>
  );
};
