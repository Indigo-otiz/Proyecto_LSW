import React, { useEffect, useId, useRef, useState } from 'react';
import { useApp } from '../context/AppContext';
import {
  IconChart, IconChevronsLeft, IconChevronsRight, IconClose, IconInfo, IconList, IconMenu, IconPlug, IconReceipt, IconTable, IconUser, IconWallet,
} from './icons';

// v2-bui-navegacion-clara (NAV-01…05, NAV-07, NAV-08). Navegación manual: en escritorio, expandida o rail de iconos solo
// por su botón (sin hover, foco, borde ni temporizador); en móvil, drawer modal. El estado lo guarda App en memoria;
// aquí no se persiste nada ni se llama a APIs. Los IDs de destino no cambian.

export const NAV_ITEMS = [
  { id: 'access', label: 'Mi cuenta', Icon: IconUser },
  { id: 'watchlist', label: 'Mis listas', Icon: IconList },
  { id: 'chain', label: 'Cadena de Opciones', Icon: IconTable },
  { id: 'analysis', label: 'Estrategias', Icon: IconChart },
  { id: 'orders', label: 'Mis órdenes', Icon: IconReceipt },
  { id: 'portfolio', label: 'Mi cartera', Icon: IconWallet },
  { id: 'connections', label: 'Conexiones', Icon: IconPlug },
] as const;

/** Breakpoint de escritorio del menú: el `md` de Tailwind (768 px). */
export const DESKTOP_QUERY = '(min-width: 768px)';

export function useIsDesktop(): boolean {
  const read = () => (typeof window !== 'undefined' && typeof window.matchMedia === 'function' ? window.matchMedia(DESKTOP_QUERY).matches : true);
  const [matches, setMatches] = useState(read);
  useEffect(() => {
    if (typeof window === 'undefined' || typeof window.matchMedia !== 'function') return undefined;
    const list = window.matchMedia(DESKTOP_QUERY);
    const update = () => setMatches(list.matches);
    update();
    list.addEventListener?.('change', update);
    return () => list.removeEventListener?.('change', update);
  }, []);
  return matches;
}

export interface NavbarProps {
  currentView: string;
  onNavigate: (view: string) => void;
  /** Menú de escritorio expandido (true) o rail de iconos (false). Lo decide la persona con el botón. */
  expanded?: boolean;
  onToggleExpanded?: () => void;
  /** Drawer móvil abierto. */
  drawerOpen?: boolean;
  onDrawerOpenChange?: (open: boolean) => void;
  isDesktop?: boolean;
}

const FOCUSABLE = 'a[href], button:not([disabled]), input:not([disabled]), select:not([disabled]), textarea:not([disabled]), [tabindex]:not([tabindex="-1"])';

/** Detalle técnico normal (almacén, broker y bloqueo por UNKNOWN). Solo presenta lo que el cliente ya sabe: no verifica nada. */
const SessionInfo: React.FC<{ id: string }> = ({ id }) => {
  const { datastore, broker, isLockedByUnknown } = useApp();
  return (
    <dl id={id} data-testid="session-info" className="space-y-1.5 rounded-md border border-ss-border bg-ss-bg p-3 text-xs text-ss-muted">
      <div className="flex justify-between gap-3"><dt>Almacén</dt><dd className="font-semibold text-ss-text">{datastore === 'POSTGRES_SUPABASE' ? 'PostgreSQL' : 'MongoDB'}</dd></div>
      <div className="flex justify-between gap-3"><dt>Broker PAPER</dt><dd className="font-semibold text-ss-text">{String(broker).replace('_PAPER', '')}</dd></div>
      <div className="flex justify-between gap-3">
        <dt>Bloqueo por UNKNOWN</dt>
        <dd className={`font-semibold ${isLockedByUnknown ? 'text-ss-error' : 'text-ss-text'}`}>{isLockedByUnknown ? 'Activo' : 'Sin bloqueo'}</dd>
      </div>
      <p className="pt-1 text-[11px] leading-snug">La transmisión de órdenes la controla el servidor; este panel no la comprueba ni la habilita.</p>
    </dl>
  );
};

export const Navbar: React.FC<NavbarProps> = ({
  currentView, onNavigate, expanded = true, onToggleExpanded, drawerOpen = false, onDrawerOpenChange, isDesktop = true,
}) => {
  const { isLockedByUnknown } = useApp();
  const navId = useId();
  const infoId = useId();
  const drawerInfoId = useId();
  const [infoOpen, setInfoOpen] = useState(false);
  const [drawerInfoOpen, setDrawerInfoOpen] = useState(false);
  const triggerRef = useRef<HTMLButtonElement | null>(null);
  const toggleRef = useRef<HTMLButtonElement | null>(null);
  const drawerRef = useRef<HTMLDivElement | null>(null);
  const closeRef = useRef<HTMLButtonElement | null>(null);
  const restoreFocus = useRef(false);

  // NAV-04: foco inicial dentro del drawer, bloqueo de scroll del fondo y limpieza al cerrar o desmontar.
  useEffect(() => {
    if (!drawerOpen) return undefined;
    restoreFocus.current = true;
    closeRef.current?.focus();
    const previous = document.body.style.overflow;
    document.body.style.overflow = 'hidden';
    return () => { document.body.style.overflow = previous; };
  }, [drawerOpen]);
  // Al cerrarse, el foco vuelve al control visible: el disparador en móvil o el botón del menú en escritorio.
  useEffect(() => {
    if (drawerOpen || !restoreFocus.current) return;
    restoreFocus.current = false;
    (isDesktop ? toggleRef.current : triggerRef.current)?.focus();
  }, [drawerOpen, isDesktop]);

  const closeDrawer = () => onDrawerOpenChange?.(false);
  const onDrawerKeyDown = (e: React.KeyboardEvent) => {
    if (e.key === 'Escape') { e.stopPropagation(); closeDrawer(); return; }
    if (e.key !== 'Tab' || !drawerRef.current) return;
    const items = Array.from(drawerRef.current.querySelectorAll<HTMLElement>(FOCUSABLE));
    if (items.length === 0) return;
    const first = items[0]!; const last = items.at(-1)!;
    if (e.shiftKey && document.activeElement === first) { e.preventDefault(); last.focus(); }
    else if (!e.shiftKey && document.activeElement === last) { e.preventDefault(); first.focus(); }
  };

  const itemLabel = (item: typeof NAV_ITEMS[number]) =>
    item.id === 'orders' && isLockedByUnknown ? `${item.label} (bloqueo por orden UNKNOWN)` : item.label;

  const items = (variant: 'expanded' | 'rail' | 'drawer') => NAV_ITEMS.map((item) => {
    const active = currentView === item.id;
    const alert = item.id === 'orders' && isLockedByUnknown;
    return (
      <li key={item.id}>
        <button
          type="button"
          data-nav-id={item.id}
          onClick={() => { onNavigate(item.id); if (variant === 'drawer') closeDrawer(); }}
          aria-current={active ? 'page' : undefined}
          aria-label={variant === 'rail' ? itemLabel(item) : undefined}
          title={variant === 'rail' ? item.label : undefined}
          className={`relative flex w-full items-center gap-3 rounded-md text-sm transition-colors ${variant === 'rail' ? 'justify-center px-0 py-2.5' : 'px-3 py-2.5 text-left'} ${
            active ? 'bg-ss-raised font-semibold text-ss-text shadow-sm' : 'text-ss-muted hover:bg-ss-raised/50 hover:text-ss-text'}`}
        >
          <item.Icon className="h-4 w-4" />
          {variant !== 'rail' && <span className="min-w-0 flex-1">{item.label}</span>}
          {alert && (
            <span className={`h-2 w-2 rounded-full bg-ss-error ${variant === 'rail' ? 'absolute right-2 top-2' : ''}`} aria-hidden="true" />
          )}
          {alert && variant !== 'rail' && <span className="sr-only"> (bloqueo por orden UNKNOWN)</span>}
        </button>
      </li>
    );
  });

  const brand = (compact: boolean) => (
    <div className="flex items-center gap-2.5">
      <div className="flex h-8 w-8 shrink-0 items-center justify-center rounded bg-ss-brand text-base font-bold tabular-nums text-ss-onBrand" aria-hidden={compact ? undefined : 'true'}>67</div>
      {compact ? <span className="sr-only">SIXSEVEN</span> : <p className="text-sm font-bold tracking-tight text-ss-text">SIXSEVEN</p>}
    </div>
  );

  return (
    <>
      {/* Móvil: barra con disparador visible (NAV-04) */}
      {!isDesktop && (
        <div className="flex items-center justify-between border-b border-ss-border bg-ss-nav px-3 py-2">
          {brand(false)}
          <button ref={triggerRef} type="button" onClick={() => onDrawerOpenChange?.(true)} aria-expanded={drawerOpen} aria-haspopup="dialog"
            className="inline-flex items-center gap-2 rounded-md border border-ss-border bg-ss-bg px-3 py-1.5 text-sm text-ss-text">
            <IconMenu /> Menú
          </button>
        </div>
      )}

      {/* Escritorio: expandido o rail, solo por el botón (NAV-02) */}
      {isDesktop && (
        <aside aria-label="Menú lateral" data-testid="nav-desktop" data-expanded={expanded ? 'true' : 'false'}
          className={`ss-navigation sticky top-0 flex h-screen shrink-0 flex-col border-r border-ss-border bg-ss-nav transition-[width] ${expanded ? 'w-64' : 'w-16'}`}>
          <div className={`flex items-center border-b border-ss-border/60 ${expanded ? 'justify-between p-4' : 'flex-col gap-3 px-2 py-4'}`}>
            {brand(!expanded)}
            <button ref={toggleRef} type="button" onClick={onToggleExpanded} aria-expanded={expanded} aria-controls={navId}
              aria-label={expanded ? 'Contraer menú' : 'Expandir menú'}
              className="rounded-md border border-ss-border bg-ss-bg p-1.5 text-ss-muted hover:text-ss-text">
              {expanded ? <IconChevronsLeft /> : <IconChevronsRight />}
            </button>
          </div>
          <nav id={navId} aria-label="Navegación principal" className="flex-1 overflow-y-auto p-2">
            <ul className="space-y-1">{items(expanded ? 'expanded' : 'rail')}</ul>
          </nav>
          <div className="relative border-t border-ss-border/60 p-2">
            <button type="button" onClick={() => setInfoOpen((v) => !v)} aria-expanded={infoOpen} aria-controls={infoId}
              aria-label={expanded ? undefined : 'Información de la sesión'}
              className={`flex w-full items-center gap-2 rounded-md px-3 py-2 text-xs text-ss-muted hover:text-ss-text ${expanded ? '' : 'justify-center px-0'}`}>
              <IconInfo />{expanded && <span>Información de la sesión</span>}
            </button>
            {infoOpen && (
              <div className={expanded ? 'mt-2' : 'absolute bottom-2 left-full z-30 ml-2 w-64 shadow-lg'}>
                <SessionInfo id={infoId} />
              </div>
            )}
          </div>
        </aside>
      )}

      {/* Móvil: drawer modal (NAV-04) */}
      {!isDesktop && drawerOpen && (
        <div className="fixed inset-0 z-50">
          <div className="absolute inset-0 bg-ss-bg/70" aria-hidden="true" onClick={closeDrawer} data-testid="nav-backdrop" />
          <div ref={drawerRef} role="dialog" aria-modal="true" aria-label="Menú" onKeyDown={onDrawerKeyDown}
            className="absolute inset-y-0 left-0 flex w-72 max-w-[85vw] flex-col overflow-y-auto border-r border-ss-border bg-ss-nav shadow-xl">
            <div className="flex items-center justify-between border-b border-ss-border/60 p-4">
              {brand(false)}
              <button ref={closeRef} type="button" onClick={closeDrawer} aria-label="Cerrar menú"
                className="rounded-md border border-ss-border bg-ss-bg p-1.5 text-ss-muted hover:text-ss-text">
                <IconClose />
              </button>
            </div>
            <nav aria-label="Navegación principal" className="p-2"><ul className="space-y-1">{items('drawer')}</ul></nav>
            <div className="mt-auto border-t border-ss-border/60 p-2">
              <button type="button" onClick={() => setDrawerInfoOpen((v) => !v)} aria-expanded={drawerInfoOpen} aria-controls={drawerInfoId}
                className="flex w-full items-center gap-2 rounded-md px-3 py-2 text-xs text-ss-muted hover:text-ss-text">
                <IconInfo /><span>Información de la sesión</span>
              </button>
              {drawerInfoOpen && <div className="mt-2"><SessionInfo id={drawerInfoId} /></div>}
            </div>
          </div>
        </div>
      )}
    </>
  );
};
